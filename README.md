# Nest Outbox

A shop takes orders, reserves stock, charges and refunds payments, and its order events reliably reach a separate analytics service — even when that service is down, the network fails or a request is retried.

## How it works

```
            HTTP                        AMQP                       AMQP
client ──────────▶  shop  ──────────▶  RabbitMQ  ──────────▶  analytics
                     │   relay publishes   (durable queue          │  inbox: every event
                     │                      analytics_events)       │  is recorded exactly once
                     ▼                                              ▼
                 shop DB                                       analytics DB
          (orders, products, nest_outbox)               (order_events, nest_outbox.inbox)
```

1. **Outbox.** The shop never sends an event directly: it writes it to `nest_outbox.messages` **in the same transaction** as the order. Rolled back — no event; committed — the event will be delivered.
2. **Relay.** A background publisher (`@nestjs/outbox`) picks the messages up and delivers them: emails, audit and refunds to local handlers, analytics events to RabbitMQ (a publish counts once the broker confirmed it). Failures are retried with a growing delay.
3. **Inbox.** The receiver remembers the ids of processed messages, so a redelivery never creates a duplicate. Analytics acknowledges a RabbitMQ message only after the event is stored, so a crash means redelivery, never a loss.
4. **Dead letter queue.** Messages the code can never process (a bug, an unknown payload version, a topic typo, a permanent provider error) go to the DLQ, where they can be inspected and requeued through the admin API.

### Placing an order, step by step

![Placing an order: request, outbox relay, analytics](docs/order-flow.svg)

### Order lifecycle

```
placed ──pay──▶ paid ──ship──▶ shipped ──deliver──▶ delivered
  │               │
  └──cancel───────┴──▶ cancelled   (placed: stock released; paid: stock released + refund)
placed older than RESERVATION_TTL_MINUTES ──▶ cancelled (expired)
```

- **Reservation** — a single SQL statement when the order is placed. Lines that cannot be reserved come back in `unavailable` with a reason (`out_of_stock` / `unknown_product`); if nothing can be reserved — 409.
- **Payment** — a call to the payment gateway (a stub) outside the transaction, with an idempotency key; declined — 402.
- **Refund** — through the outbox, with a long retry budget (money matters more than emails).
- **Shipping** writes the units off the stock; **delivery** asks for a review 3 days later.
- **Idempotency-Key** on `POST /orders`, `/pay`, `/restock`: a request retried after a timeout never creates a second order or charges twice (`@nestjs/idempotency` with a Postgres store).

## Stack

NestJS 12 · Prisma 7 + PostgreSQL 17 · RabbitMQ 4 · Turborepo + npm workspaces · Vitest · Docker · GitHub Actions

## Repository layout

```
apps/
  shop/                 shop REST API (port 3000)
    src/
      orders/           orders: place, pay, cancel, ship, deliver, reservation TTL
      products/         products and restocking
      inventory/        reserve / release / write off stock (SQL)
      payments/         payment gateway (stub) and the refund handler
      notification/     emails (mailer stub)
      audit/            order event audit
      outbox/           outbox setup: routing, retries, dead letter rules
      idempotency/      Postgres store for idempotency keys
      admin/            admin API: dead letters, stats, revenue; inbox pruning
      common/           topics, payload types, version checks
    prisma/             schema, migrations, seed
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
.github/workflows/      builds and publishes the Docker images
Dockerfile              one Dockerfile for any app (--build-arg APP=shop|analytics)
docker-compose.yml      local run in Docker
turbo.json              Turborepo task graph
```

Each app has its own database, `package.json`, `.env` and tests; the only shared code is `@outbox/contracts`.

## Getting started

Requires Node.js 24 (or ≥ 22.18), npm 11 and Docker.

```bash
npm install
```

Create the env files and fill in the passwords and the admin token:

```bash
cp .env.example .env
cp apps/shop/.env.example apps/shop/.env
cp apps/analytics/.env.example apps/analytics/.env
```

Start the databases and RabbitMQ in Docker (ports from the root `.env`), apply the migrations, seed the products:

```bash
docker compose up -d
```

```bash
npm run db:deploy
```

```bash
npm run db:seed -w @outbox/shop
```

Run both apps in development mode:

```bash
npm run dev
```

A single app: `npx turbo run dev --filter=@outbox/shop` (the shop works without analytics — events wait in the outbox).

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

For one app: `npm run <script> -w @outbox/shop` (e.g. `db:migrate`, `db:seed`, `db:outbox:status`).

## Shop API

Admin routes need the `x-admin-token` header; routes marked with a key need an `Idempotency-Key` header (unique per attempt).

| Method and path | Key | Description |
|---|---|---|
| `GET /products`, `GET /products/:id` | | products: stock, reserved, available |
| `POST /products/:id/restock` | ✔ admin | add stock `{ "quantity": 10 }` |
| `POST /orders` | ✔ | place an order `{ "items": [{ "productId": "salmon-kibble-2kg", "quantity": 2 }] }` |
| `GET /orders/:id` | | the order with its lines |
| `POST /orders/:id/pay` | ✔ | pay (the stub declines amounts over 1000.00 — to try a 402) |
| `POST /orders/:id/cancel` | | cancel (release the stock, refund if paid) |
| `POST /orders/:id/ship`, `/deliver` | admin | ship / deliver |
| `GET /admin/outbox/stats` | admin | outbox backlog and counters |
| `GET /admin/outbox/dead-letters` | admin | dead letters (`?topic=`) |
| `POST /admin/outbox/dead-letters/:id/requeue` | admin | put a message back in the queue |
| `DELETE /admin/outbox/dead-letters/:id` | admin | delete a dead letter |
| `GET /admin/analytics/revenue` | admin | revenue from the analytics service (paid − refunded) |

## Tests

```bash
npm run test:e2e
```

Separate `shop_e2e` and `analytics_e2e` databases are created before the run (dev data is never touched), the relay is driven manually and the clock is moved forward where needed. Covered: orders and reservations (including parallel orders), payments and refunds, cancellation, shipping, TTL, idempotency, outbox delivery, dead letter rules, analytics, and the official idempotency store contract.

## Docker and deployment

Three files — three stages:

| File | Where | Purpose |
|---|---|---|
| `docker-compose.yml` | your machine | `docker compose up` — databases and RabbitMQ, for development; `docker compose --profile apps up --build` — build the images from source and start everything (RabbitMQ, migrations → analytics and shop) to check the Docker build |
| `.github/workflows/docker.yml` | GitHub Actions | on push to `main`, builds the image of every **changed** app and publishes it to GitHub Container Registry: `ghcr.io/<owner>/outbox-<app>:<sha>` and `:latest`. Runs nothing |
| `deploy/<app>/docker-compose.yml` | production host | pulls the ready image, applies the migrations (`migrate`), starts the app. No source code on the host |

**The Dockerfile** builds one app (`--build-arg APP=shop|analytics`): `turbo prune` keeps only that app and `contracts`; the final image holds production dependencies, compiled code and Prisma (schema + migrations + CLI), so the same image runs both the app and its migrations.

### Deploying one service (e.g. the shop)

1. Push to `main` → GitHub Actions publishes the image.
2. Copy `deploy/shop/` to the production host and create `.env` from `.env.example` (`REGISTRY`, `TAG`, `DATABASE_URL`, `ADMIN_TOKEN`, `RABBITMQ_URL`).
3. If the image is private, run `docker login ghcr.io` once (a token with `read:packages`).
4. Start and update:

```bash
docker compose pull && docker compose up -d
```

Analytics is deployed the same way from `deploy/analytics/`. Both services only connect out to the same RabbitMQ (`RABBITMQ_URL`) — a managed broker or a self-hosted one; analytics publishes no port.

## Environment variables

| File | Read by | Contents |
|---|---|---|
| `.env` (root) | docker-compose | database users, passwords and ports, RabbitMQ user and password, `ADMIN_TOKEN` for the shop container |
| `apps/shop/.env` | shop, Prisma CLI | `DATABASE_URL`, `ADMIN_TOKEN`, `OUTBOX_RELAY`, `RESERVATION_TTL_MINUTES`, `RABBITMQ_URL` |
| `apps/analytics/.env` | analytics, Prisma CLI | `ANALYTICS_DATABASE_URL`, `RABBITMQ_URL` |
| `deploy/<app>/.env` | production host | the same for production + `REGISTRY`, `TAG` |
