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
| A dependency is slow or down, or a burst of requests arrives at once | **Timeouts, circuit breakers, bulkhead, fallback, rate limits** | `@nestjs/resilience` · payments, mail, analytics, `POST /orders` |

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
| `order-payment` | `POST /orders/:id/pay` | the payment **saga**: charge (with a compensation that refunds), then mark the order paid. Cancelled during the charge → the saga fails and the charge is refunded. One payment per order at a time, at most 50 charges per second across all instances |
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
- **Reservation** — when the order is placed, the product rows are locked in id order (every stock change takes them in the same order) and reserved in a single SQL statement. Lines that cannot be reserved come back in `unavailable` with a reason (`out_of_stock` / `unknown_product`); if nothing can be reserved — 409.
- **Payment** — the `order-payment` saga, awaited for up to 20 s: `200` paid, `402` declined, `409` cancelled meanwhile (the charge is refunded), `202 { status: "processing" }` if it takes longer (it goes on in the background; a retry with the same key gets the final result).
- **Cancellation** — stops the order saga and cancels the order at once (`200`); a shipped order — `409`.
- **Refund** of a cancelled paid order — through the outbox, with a long retry budget (money matters more than emails).
- **Shipping** writes the units off the stock.
- **Idempotency-Key** on `POST /orders`, `/pay`, `/restock`: a request retried after a timeout never creates a second order or charges twice (`@nestjs/idempotency` with a Postgres store).

### Resilience

Calls to other systems and the busiest endpoint are wrapped in policies from `@nestjs/resilience`, configured as presets in `src/resilience/presets.ts`:

| Preset | Applied to | Policies |
|---|---|---|
| `payments` | `PaymentGateway` (charges from the payment saga, refunds from the outbox) | timeout 8 s, circuit breaker, outbound rate limit per process |
| `mail` | `MailerService` (called by the outbox) | timeout 5 s, circuit breaker that ignores invalid recipients |
| `analytics` | `GET /admin/analytics/revenue` | timeout 2 s, 2 attempts, circuit breaker; fallback to the last report, marked `stale` |
| `reads` | `GET /products`, `/products/:id`, `/orders/:id` | timeout 2 s, 2 attempts |
| `orders-write` | `POST /orders` | bulkhead: half of the database pool at once, the rest queued for up to 2 s, then `503` |

## Stack

NestJS 12 · `@nestjs/outbox` · `@nestjs/workflows` · `@nestjs/cqrs` · `@nestjs/idempotency` · `@nestjs/resilience` · Prisma 7 + PostgreSQL 17 · RabbitMQ 4 · Turborepo + npm workspaces · Vitest · Docker · GitHub Actions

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
      resilience/       resilience presets, breaker monitor and admin API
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
  shop/                 docker-compose + .env.example: the shop alone (managed database and broker)
  analytics/            docker-compose + .env.example: analytics alone (managed database and broker)
.github/workflows/      checks, builds and publishes the Docker images
Dockerfile              one Dockerfile for any app (--build-arg APP=shop|analytics)
docker-compose.dev.yml  local development: databases, RabbitMQ (+ the apps with --profile apps)
docker-compose.prod.yml production: the whole stack on one host behind Caddy (HTTPS)
.env.prod.example       env template for docker-compose.prod.yml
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

Start the databases and RabbitMQ in Docker (ports from the root `.env`, published on `127.0.0.1` only), apply the migrations, seed the demo data:

```bash
docker compose up -d
```

`COMPOSE_FILE=docker-compose.dev.yml` in the root `.env` makes plain `docker compose` use the development file; without it pass `-f docker-compose.dev.yml`.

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
| `GET /admin/analytics/revenue` | admin | revenue from the analytics service (paid − refunded); while analytics is unreachable — the last report with `stale: true` |
| `GET /admin/resilience` | admin | circuit breaker states, bulkhead load, resilience event counters |
| `POST /admin/resilience/breakers/:name/trip`, `/reset` | admin | open a breaker by hand (e.g. during provider maintenance) / close it |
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

| File | Where | Purpose |
|---|---|---|
| `docker-compose.dev.yml` | your machine | `docker compose up` — databases and RabbitMQ for development (ports on `127.0.0.1` only); `docker compose --profile apps up --build` — also builds the images from source and starts migrations → analytics and shop, to check the Docker build |
| `.github/workflows/docker.yml` | GitHub Actions | on push to `main`: type check, lint and e2e tests, then builds the image of every **changed** app and publishes it to GitHub Container Registry: `ghcr.io/<owner>/reliable-<app>:<sha>` and `:latest` |
| `docker-compose.prod.yml` | production host | the whole stack on one host from the CI images: Postgres ×2, RabbitMQ, migrations, analytics, shop and Caddy (HTTPS). Builds nothing |
| `deploy/<app>/docker-compose.yml` | production host | one app only, when the databases and RabbitMQ are managed services elsewhere |

**The Dockerfile** builds one app (`--build-arg APP=shop|analytics`): `turbo prune` keeps only that app and `contracts`; the final image holds production dependencies, compiled code and Prisma (schema + migrations + CLI), so the same image runs both the app and its migrations.

### Files to copy to the host

| Option | Host | Copy | Create from the template |
|---|---|---|---|
| 1. Whole stack on one host | the server | `docker-compose.prod.yml`, `.env.prod.example` | `.env.prod` |
| 2. One app per host | shop host | `deploy/shop/docker-compose.yml`, `deploy/shop/.env.example` | `.env` |
| | analytics host | `deploy/analytics/docker-compose.yml`, `deploy/analytics/.env.example` | `.env` |

Option 2 needs a PostgreSQL database for each app and a RabbitMQ that both hosts can reach (managed services or separate servers).

### Production on one host (`docker-compose.prod.yml`)

```
internet ──443/80──▶ caddy ──frontend──▶ shop ──backend (internal)──▶ shop-db, rabbitmq ◀── analytics ──▶ analytics-db
```

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod pull
```

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
```

The host needs only `docker-compose.prod.yml` and `.env.prod` (from `.env.prod.example`), no source code: it pulls the images CI published after the checks passed. To roll back, set `TAG` to an older commit sha and run both commands again. To check the Docker build locally, use `docker compose --profile apps up --build` (development file).

Databases and RabbitMQ have no ports, so admin access goes through the containers:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec shop-db psql -U shop shop
```

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec rabbitmq rabbitmqctl list_queues name messages consumers
```

### One app per host (`deploy/<app>/`)

When the databases and RabbitMQ are managed services: copy `deploy/shop/` to the host, create `.env` from `.env.example` (`REGISTRY`, `TAG`, `DATABASE_URL`, `ADMIN_TOKEN`, `RABBITMQ_URL`, `WORKFLOWS_KEYS`, `WORKFLOWS_KEY_CURRENT`), then `docker compose pull && docker compose up -d`. The shop port is published on `BIND_ADDRESS` (default `127.0.0.1`) for a reverse proxy on the same host. Analytics is deployed the same way from `deploy/analytics/` and publishes no port.

## Environment variables

| File | Read by | Contents |
|---|---|---|
| `.env` (root) | `docker-compose.dev.yml` | `COMPOSE_FILE`, database users, passwords and ports, RabbitMQ user and password, `ADMIN_TOKEN` and `WORKFLOWS_KEYS` for the shop container |
| `.env.prod` (root, on the host) | `docker-compose.prod.yml` | `DOMAIN`, `REGISTRY`, `TAG`, database and RabbitMQ credentials, the shop settings and workflow keys |
| `apps/shop/.env` | shop, Prisma CLI | `DATABASE_URL`, `ADMIN_TOKEN`, `OUTBOX_RELAY`, `RESERVATION_TTL_MINUTES`, `RABBITMQ_URL`, `WORKFLOWS_KEYS`, `WORKFLOWS_KEY_CURRENT` |
| `apps/analytics/.env` | analytics, Prisma CLI | `ANALYTICS_DATABASE_URL`, `RABBITMQ_URL` |
| `deploy/<app>/.env` | production host | the same for production + `REGISTRY`, `TAG` |

`WORKFLOWS_KEYS` is a comma-separated list `id:base64key` (32 bytes each); `WORKFLOWS_KEY_CURRENT` encrypts new payloads, the others still decrypt old ones. To rotate: add the new key first (`k2:…,k1:…`), switch `WORKFLOWS_KEY_CURRENT` to `k2`, remove `k1` once no running workflow uses it. Losing a key makes the workflows it encrypted unreadable.
