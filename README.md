# Reliable Shop

A reference project for **reliable business processes on NestJS**. A shop takes orders, reserves stock, charges and refunds payments, runs each order as a saga that lasts for weeks, and sends its events to a separate analytics service. Nothing is lost or done twice, even when a service is down, the network fails, a request is retried or the shop restarts in the middle of an order.

It puts the main reliability patterns together in one small, fully tested codebase:

| Problem | Pattern | Where |
|---|---|---|
| A process takes minutes or weeks, must survive restarts and undo itself on failure | **Durable workflows, sagas with compensations** | `@nestjs/workflows` · order, payment, back-in-stock, monthly report |
| Code must react to "something happened" without knowing who listens | **CQRS domain events** | `@nestjs/cqrs` · `OrderPlaced`, `OrderPaid`, … start and wake workflows |
| A message must leave the service if and only if the transaction commits | **Transactional outbox** | `@nestjs/outbox` · emails, audit, refunds, analytics events |
| A redelivered message must not be processed twice | **Inbox / idempotent consumer** | analytics service |
| A message that can never be processed must not block the rest | **Dead letter queue** | outbox admin API |
| A client retries a request after a timeout | **Idempotency keys** | `@nestjs/idempotency` · orders, payments, restock |
| Two requests race for the last item or the same order | **Row locks, conditional updates** | reservation SQL, `OrderTransitions` |

## How it works

```
            HTTP                        AMQP                       AMQP
client ──────────▶  shop  ──────────▶  RabbitMQ  ──────────▶  analytics
                     │   relay publishes   (durable queue          │  inbox: every event
                     │                      analytics_events)       │  is recorded exactly once
                     ▼                                              ▼
                 shop DB                                       analytics DB
   (orders, products, nest_outbox, nest_workflows)       (order_events, nest_outbox.inbox)
```

1. **Workflows.** A workflow is a plain `async run()` method. Every step (`ctx.step`), wait and timer is recorded in a journal in `nest_workflows`; after a restart the run is replayed from the journal and continues where it stopped. A step that already ran is never run again.
2. **CQRS events → workflows.** Services publish domain events (`OrderPlaced`, `OrderPaid`, `OrderShipped`, …) with `{ transaction: tx }`. `@StartOn` turns an event into a new workflow, `@SignalOn` into a signal for a waiting one — both written **in the same transaction** as the change, so a rolled-back order leaves no saga behind.
3. **Outbox.** The shop never sends an event directly: it writes it to `nest_outbox.messages` in the same transaction as the order. Rolled back — no event; committed — the event will be delivered.
4. **Relay.** A background publisher picks the messages up and delivers them: emails, audit and refunds to local handlers, analytics events to RabbitMQ (a publish counts once the broker confirmed it). Failures are retried with a growing delay.
5. **Inbox.** The receiver remembers the ids of processed messages, so a redelivery never creates a duplicate. Analytics acknowledges a RabbitMQ message only after the event is stored.
6. **Dead letter queue.** Messages the code can never process (a bug, an unknown payload version, a topic typo, a permanent provider error) go to the DLQ, where they can be inspected and requeued through the admin API.

### Placing an order, step by step

![Placing an order: transaction, saga, outbox relay, analytics](docs/order-flow.svg)

### Workflows

| Workflow | Started by | What it does |
|---|---|---|
| `order-fulfilment` | `OrderPlaced` | the order **saga**: waits for payment *or* the reservation TTL, then shipment (point of no return), delivery (21 days), then asks for a review 3 days later. Cancelling it runs its compensation: the order is cancelled, stock released, money refunded |
| `order-payment` | `POST /orders/:id/pay` | the payment **saga**: charge (with a compensation that refunds), then mark the order paid. Cancelled during the charge → the saga fails and the charge is refunded. One payment per order at a time, at most 5 charges per second |
| `back-in-stock` | `ProductWaitlisted` (an order line was out of stock) | waits up to 30 days for a `ProductRestocked` signal that covers the quantity, then emails |
| `monthly-orders-report` | schedule: 1st of the month, 06:00 | sums last month's paid orders, emails the report |

Workflow payloads are encrypted in the database (AES-GCM, `WORKFLOWS_KEYS`).

### Order lifecycle

```
placed ──pay──▶ paid ──ship──▶ shipped ──deliver──▶ delivered
  │               │
  └──cancel───────┴──▶ cancelled   (placed: stock released; paid: stock released + refund)
placed and RESERVATION_TTL_MINUTES passed ──▶ cancelled (expired)   ← timer of the order saga
```

- **Transitions** (`OrderTransitions`) lock the order row (`SELECT … FOR UPDATE`) and decide by its current status, so a workflow step that is retried, or two racing actions (TTL vs payment, cancel vs payment), never break the order.
- **Reservation** — a single SQL statement when the order is placed. Lines that cannot be reserved come back in `unavailable` with a reason (`out_of_stock` / `unknown_product`); if nothing can be reserved — 409.
- **Payment** — the `order-payment` saga, awaited for up to 20 s: `200` paid, `402` declined, `409` cancelled meanwhile (the charge is refunded), `202 { status: "processing" }` if it takes longer (it goes on in the background; a retry with the same key gets the final result).
- **Cancellation** — stops the order saga and cancels the order at once (`200`); a shipped order — `409`.
- **Refund** of a cancelled paid order — through the outbox, with a long retry budget (money matters more than emails).
- **Shipping** writes the units off the stock.
- **Idempotency-Key** on `POST /orders`, `/pay`, `/restock`: a request retried after a timeout never creates a second order or charges twice (`@nestjs/idempotency` with a Postgres store).

## Stack

NestJS 12 · `@nestjs/outbox` · `@nestjs/workflows` · `@nestjs/cqrs` · `@nestjs/idempotency` · Prisma 7 + PostgreSQL 17 · RabbitMQ 4 · Turborepo + npm workspaces · Vitest · Docker · GitHub Actions

## Repository layout

```
apps/
  shop/                 shop REST API (port 3000)
    src/
      orders/           orders: service, transitions, CQRS events, workflows (sagas)
      products/         products and restocking
      inventory/        reserve / release / write off stock (SQL)
      payments/         payment gateway (stub) and the refund handler
      notification/     emails (mailer stub)
      audit/            order event audit
      outbox/           outbox setup: routing, retries, dead letter rules
      workflows/        workflow engine setup: Postgres store, encryption, worker shutdown
      idempotency/      Postgres store for idempotency keys
      admin/            admin API: dead letters, stats, revenue; inbox pruning
      common/           topics, payload types, version checks
    prisma/             schema, migrations (incl. nest_outbox and nest_workflows), seed
    test/               e2e tests
  analytics/            analytics microservice, consumes events from RabbitMQ
    src/                event consumer, inbox, revenue, inbox pruning
    prisma/             schema and migrations of its own database
    test/
packages/
  contracts/            shared shop ↔ analytics contract: topics, patterns, event types
deploy/
  shop/                 docker-compose + .env.example for the shop production host
  analytics/            docker-compose + .env.example for the analytics production host
.github/workflows/      checks, builds and publishes the Docker images
Dockerfile              one Dockerfile for any app (--build-arg APP=shop|analytics)
docker-compose.yml      local run in Docker
turbo.json              Turborepo task graph
```

Each app has its own database, `package.json`, `.env` and tests; the only shared code is `@repo/contracts`.

## Getting started

Requires Node.js 24 (or ≥ 22.18), npm 11 and Docker.

```bash
npm install
```

Create the env files and fill in the passwords, the admin token and the workflow key (`openssl rand -base64 32`):

```bash
cp .env.example .env
cp apps/shop/.env.example apps/shop/.env
cp apps/analytics/.env.example apps/analytics/.env
```

Start the databases and RabbitMQ in Docker (ports from the root `.env`), apply the migrations, seed the demo data:

```bash
docker compose up -d
```

```bash
npm run db:deploy
```

```bash
npm run db:seed -w @repo/shop
```

Run both apps in development mode:

```bash
npm run dev
```

A single app: `npx turbo run dev --filter=@repo/shop` (the shop works without analytics — events wait in the outbox).

> The database URLs in `apps/*/.env` must point to the ports from the root `.env` (`localhost:<SHOP_DB_PORT>` / `localhost:<ANALYTICS_DB_PORT>`).

## Commands

From the root (Turborepo runs them in every package):

| Command | What it does |
|---|---|
| `npm run dev` | both apps in watch mode + `contracts` rebuild |
| `npm run build` | build (Prisma clients, `contracts`, apps) |
| `npm run test:e2e` | e2e tests of both apps on separate test databases |
| `npm run check-types` / `npm run lint` | type check / linter |
| `npm run db:deploy` | apply the migrations of both databases |
| `npm run db:generate` | generate the Prisma clients |

For one app: `npm run <script> -w @repo/shop`, e.g.:

| Script | What it does |
|---|---|
| `db:migrate`, `db:seed` | new Prisma migration / demo data: 18 products (incl. out of stock and a 402 item) and 40 finished orders of the last two months |
| `db:outbox:status`, `db:workflows:status` | is the `nest_outbox` / `nest_workflows` schema up to date |
| `db:outbox:migration`, `db:workflows:migration` | after upgrading `@nestjs/outbox` / `@nestjs/workflows`: write its new SQL as a Prisma migration |

## Shop API

Admin routes need the `x-admin-token` header; routes marked with a key need an `Idempotency-Key` header (unique per attempt).

| Method and path | Key | Description |
|---|---|---|
| `GET /products`, `GET /products/:id` | | products: stock, reserved, available |
| `POST /products/:id/restock` | ✔ admin | add stock `{ "quantity": 10 }` (wakes `back-in-stock` workflows) |
| `POST /orders` | ✔ | place an order `{ "items": [{ "productId": "salmon-kibble-2kg", "quantity": 2 }] }` |
| `GET /orders/:id` | | the order with its lines and saga `progress` |
| `POST /orders/:id/pay` | ✔ | pay (the stub declines amounts over 1000.00 — to try a 402) |
| `POST /orders/:id/cancel` | | cancel (release the stock, refund if paid) |
| `POST /orders/:id/ship`, `/deliver` | admin | ship / deliver (signals for the order saga) |
| `GET /admin/outbox/stats` | admin | outbox backlog and counters |
| `GET /admin/outbox/dead-letters` | admin | dead letters (`?topic=`) |
| `POST /admin/outbox/dead-letters/:id/requeue` | admin | put a message back in the queue |
| `DELETE /admin/outbox/dead-letters/:id` | admin | delete a dead letter |
| `GET /admin/analytics/revenue` | admin | revenue from the analytics service (paid − refunded) |
| `GET /admin/workflows` | admin | workflow instances (`?status=`, `?workflow=`) |
| `GET /admin/workflows/stats` | admin | counters of workflow events since start |
| `GET /admin/workflows/attention` | admin | instances that need a human: failed compensations, non-determinism after a deploy |
| `GET /admin/workflows/:id` | admin | one instance with its journal and children |
| `POST /admin/workflows/:id/retry` | admin | run a failed instance again from where it failed |
| `POST /admin/workflows/:id/cancel`, `/terminate` | admin | stop it with compensations / without them |
| `DELETE /admin/workflows/:id` | admin | delete a finished instance (`?force=true` for a running one) |

Finished workflows older than 30 days are purged every night at 03:30 (one instance does it, under an advisory lock); `compensation_failed` ones are kept for a human.

## Tests

```bash
npm run test:e2e
```

Separate `shop_e2e` and `analytics_e2e` databases are created before the run (dev data is never touched). The outbox relay and the workflow worker are driven manually (`relay.runOnce()`, `WorkflowWorker.drain()`); workflow time runs on a `ManualWorkflowClock`, so a 3-day sleep or the reservation TTL take no real time.

Covered: orders and reservations (including parallel orders), the payment saga (decline, cancel during the charge, slow payment), the order saga (TTL, cancellation, point of no return, review once), back in stock, the monthly report, shipping, idempotency, outbox delivery, dead letter rules, analytics, and the official idempotency and workflow store contracts.

## Docker and deployment

Three files — three stages:

| File | Where | Purpose |
|---|---|---|
| `docker-compose.yml` | your machine | `docker compose up` — databases and RabbitMQ, for development; `docker compose --profile apps up --build` — build the images from source and start everything (RabbitMQ, migrations → analytics and shop) to check the Docker build |
| `.github/workflows/docker.yml` | GitHub Actions | on push to `main`: type check, lint and e2e tests, then builds the image of every **changed** app and publishes it to GitHub Container Registry: `ghcr.io/<owner>/reliable-<app>:<sha>` and `:latest` |
| `deploy/<app>/docker-compose.yml` | production host | pulls the ready image, applies the migrations (`migrate`), starts the app. No source code on the host |

**The Dockerfile** builds one app (`--build-arg APP=shop|analytics`): `turbo prune` keeps only that app and `contracts`; the final image holds production dependencies, compiled code and Prisma (schema + migrations + CLI), so the same image runs both the app and its migrations.

### Deploying one service (e.g. the shop)

1. Push to `main` → GitHub Actions publishes the image.
2. Copy `deploy/shop/` to the production host and create `.env` from `.env.example` (`REGISTRY`, `TAG`, `DATABASE_URL`, `ADMIN_TOKEN`, `RABBITMQ_URL`, `WORKFLOWS_KEYS`, `WORKFLOWS_KEY_CURRENT`).
3. If the image is private, run `docker login ghcr.io` once (a token with `read:packages`).
4. Start and update:

```bash
docker compose pull && docker compose up -d
```

Analytics is deployed the same way from `deploy/analytics/`. Both services only connect out to the same RabbitMQ (`RABBITMQ_URL`) — a managed broker or a self-hosted one; analytics publishes no port.

## Environment variables

| File | Read by | Contents |
|---|---|---|
| `.env` (root) | docker-compose | database users, passwords and ports, RabbitMQ user and password, `ADMIN_TOKEN` and `WORKFLOWS_KEYS` for the shop container |
| `apps/shop/.env` | shop, Prisma CLI | `DATABASE_URL`, `ADMIN_TOKEN`, `OUTBOX_RELAY`, `RESERVATION_TTL_MINUTES`, `RABBITMQ_URL`, `WORKFLOWS_KEYS`, `WORKFLOWS_KEY_CURRENT` |
| `apps/analytics/.env` | analytics, Prisma CLI | `ANALYTICS_DATABASE_URL`, `RABBITMQ_URL` |
| `deploy/<app>/.env` | production host | the same for production + `REGISTRY`, `TAG` |

`WORKFLOWS_KEYS` is a comma-separated list `id:base64key` (32 bytes each); `WORKFLOWS_KEY_CURRENT` encrypts new payloads, the others still decrypt old ones. To rotate: add the new key first (`k2:…,k1:…`), switch `WORKFLOWS_KEY_CURRENT` to `k2`, remove `k1` once no running workflow uses it. Losing a key makes the workflows it encrypted unreadable.
