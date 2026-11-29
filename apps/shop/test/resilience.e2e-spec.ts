import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { NEVER, of, throwError } from 'rxjs';
import { OutboxRelay } from '@nestjs/outbox';
import { type BulkheadFullError, CircuitOpenError, ResilienceService } from '@nestjs/resilience';
import { ManualWorkflowClock, WORKFLOWS_MODULE_OPTIONS, WorkflowWorker } from '@nestjs/workflows';
import { AppModule } from '@shop/app.module.js';
import { AnalyticsAdminController } from '@shop/admin/analytics-admin.controller.js';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { MailerService } from '@shop/notification/mailer.service.js';
import { ANALYTICS_SERVICE } from '@shop/outbox/outbox-config.module.js';
import { PaymentGateway } from '@shop/payments/payment-gateway.service.js';
import { ORDERS_WRITE_BULKHEAD } from '@shop/resilience/presets.js';
import { TOPICS } from '@shop/common/topics.js';

const KIBBLE = 'salmon-kibble-2kg';
const ADMIN = { 'x-admin-token': 'test-admin' };
const REPORT = { placedOrders: 3, paid: 5000, refunded: 1000, revenue: 4000 };

describe('Resilience (e2e)', () => {
  let app: INestApplication;
  let prisma: ShopPrismaService;
  let resilience: ResilienceService;

  // analytics is reached over RabbitMQ: mocked. The mailer and the payment gateway are real, with their policies
  const analytics = { emit: vi.fn(), send: vi.fn() };
  const clock = new ManualWorkflowClock(Date.UTC(2026, 0, 2));

  const api = () => request(app.getHttpServer());
  const newKey = () => ({ 'idempotency-key': randomUUID() });
  const runWorkflows = () => app.get(WorkflowWorker).drain();
  const revenue = () => api().get('/admin/analytics/revenue').set(ADMIN);
  const breaker = (name: string) => resilience.circuitBreaker(name);

  /** Moves Date.now() forward: the outbox backoff depends on it. */
  const realDateNow = Date.now;
  const moveTimeForward = (minutes: number) => {
    const shift = minutes * 60_000;
    vi.spyOn(Date, 'now').mockImplementation(() => realDateNow() + shift);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ANALYTICS_SERVICE)
      .useValue(analytics)
      .overrideProvider(WORKFLOWS_MODULE_OPTIONS)
      .useValue({ clock, worker: false })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(ShopPrismaService);
    resilience = app.get(ResilienceService);
  });

  beforeEach(async () => {
    analytics.emit.mockReset().mockReturnValue(of(undefined));
    analytics.send.mockReset();
    // breaker state and the cached report live in this process: start every test clean
    for (const b of resilience.circuitBreakers()) b.reset();
    Reflect.set(app.get(AnalyticsAdminController), 'last', undefined);

    await prisma.$executeRawUnsafe(`
      TRUNCATE order_items, orders, order_audit, products, idempotency_records,
               nest_outbox.messages, nest_outbox.dead_letters, nest_outbox.inbox,
               nest_workflows.instances, nest_workflows.journal, nest_workflows.waits,
               nest_workflows.signals, nest_workflows.rate_limits CASCADE`);
    await prisma.product.create({ data: { id: KIBBLE, name: 'Salmon kibble 2kg', price: 2499, inStock: 10 } });
  });

  afterEach(() => vi.restoreAllMocks());
  afterAll(() => app.close());

  // =============================================================================================
  describe('GET /admin/analytics/revenue: @Resilience("analytics") + @Fallback', () => {
    it('a failed attempt is retried (GET is safe): the client gets 200', async () => {
      analytics.send.mockReturnValueOnce(throwError(() => new Error('ECONNRESET'))).mockReturnValueOnce(of(REPORT));

      await revenue().expect(200, REPORT);
      expect(analytics.send).toHaveBeenCalledTimes(2);
    });

    it('breaker open, nothing cached yet: 503 with Retry-After, analytics is not called', async () => {
      breaker('analytics').trip();

      const res = await revenue().expect(503);
      expect(res.headers['retry-after']).toBeDefined();
      expect(analytics.send).not.toHaveBeenCalled();
    });

    it('breaker open after a successful call: the last report, marked stale', async () => {
      analytics.send.mockReturnValueOnce(of(REPORT));
      await revenue().expect(200, REPORT);

      breaker('analytics').trip();

      const res = await revenue().expect(200);
      expect(res.body).toMatchObject({ ...REPORT, stale: true });
      expect(Date.parse(res.body.asOf)).not.toBeNaN();
      expect(analytics.send).toHaveBeenCalledTimes(1);
    });

    it('analytics hangs: each attempt times out after 2s, then the stale report', async () => {
      analytics.send.mockReturnValueOnce(of(REPORT));
      await revenue().expect(200, REPORT);

      analytics.send.mockReturnValue(NEVER);
      const started = Date.now();
      const res = await revenue().expect(200);

      expect(res.body.stale).toBe(true);
      expect(analytics.send).toHaveBeenCalledTimes(1 + 2); // 2 attempts of 2s each
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_000);
    }, 15_000);

    it('analytics keeps failing: the breaker opens by itself and stops calling it', async () => {
      analytics.send.mockReturnValue(throwError(() => new Error('ECONNREFUSED')));

      // 3 requests × 2 attempts = 6 failed calls ≥ minimumCalls (5), 100% failures ≥ 50%
      for (let i = 0; i < 3; i++) await revenue().expect(503);
      expect(breaker('analytics').state).toBe('open');

      const callsBefore = analytics.send.mock.calls.length;
      await revenue().expect(503);
      expect(analytics.send.mock.calls.length).toBe(callsBefore); // rejected without calling analytics
    });

    it('a transport error is not hidden by the fallback: 503 even with a cached report', async () => {
      analytics.send.mockReturnValueOnce(of(REPORT));
      await revenue().expect(200, REPORT);

      analytics.send.mockReturnValue(throwError(() => new Error('ECONNREFUSED')));
      await revenue().expect(503);
    });
  });

  // =============================================================================================
  describe('Policies inside services (payments, mail)', () => {
    it('payments breaker open: charge and refund fail fast with CircuitOpenError', async () => {
      const gateway = app.get(PaymentGateway);
      const signal = new AbortController().signal;
      breaker('payments').trip();

      await expect(gateway.charge({ idempotencyKey: 'k1', amount: 100 }, { signal })).rejects.toBeInstanceOf(CircuitOpenError);
      await expect(gateway.refund({ idempotencyKey: 'k1', amount: 100 }, { signal })).rejects.toBeInstanceOf(CircuitOpenError);

      breaker('payments').reset();
      await expect(gateway.charge({ idempotencyKey: 'k1', amount: 100 }, { signal })).resolves.toMatchObject({ ok: true });
    });

    it('payments breaker open: the refund waits in the outbox (no dead letter) and goes out once it closes', async () => {
      const relay = app.get(OutboxRelay);
      const refundPending = async () =>
        (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM nest_outbox.messages WHERE topic = ${TOPICS.refundRequested}`)[0].n;

      // a paid order
      const { body: order } = await api().post('/orders').set(newKey()).send({ items: [{ productId: KIBBLE, quantity: 1 }] }).expect(201);
      await runWorkflows();
      let answered = false;
      const pay = api().post(`/orders/${order.id}/pay`).set(newKey()).then((r) => ((answered = true), r));
      while (!answered) await Promise.all([runWorkflows(), new Promise((r) => setTimeout(r, 5))]);
      expect((await pay).status).toBe(200);
      await runWorkflows();

      // cancelled while the provider is down
      breaker('payments').trip();
      await api().post(`/orders/${order.id}/cancel`).expect(200);
      await runWorkflows();

      const failed = await relay.runOnce();
      expect(failed.retried).toBeGreaterThanOrEqual(1);
      expect(await refundPending()).toBe(1);
      expect(await prisma.$queryRaw<unknown[]>`SELECT 1 FROM nest_outbox.dead_letters`).toEqual([]);

      // the provider is back: the next relay run delivers the refund
      breaker('payments').reset();
      moveTimeForward(60);
      await relay.runOnce();
      expect(await refundPending()).toBe(0);
    });

    it('invalid recipients do not open the mail breaker (recordIf)', async () => {
      const mailer = app.get(MailerService);
      const mail = { to: 'not-an-email', subject: 's', text: 't', idempotencyKey: 'k' };

      for (let i = 0; i < 12; i++) await expect(mailer.send(mail, { signal: new AbortController().signal })).rejects.toThrow(/Invalid recipient/);

      expect(breaker('mail').state).toBe('closed');
    });
  });

  // =============================================================================================
  describe('POST /orders: "orders-write" bulkhead (half of the DB pool at once, the rest queued for 2s)', () => {
    const { maxConcurrent, maxQueue } = ORDERS_WRITE_BULKHEAD;

    /**
     * Hundreds of simultaneous HTTP connections hit the OS accept backlog (128 on macOS) before Nest sees them,
     * so the slots and the queue are filled in-process through the same shared "orders-write" bulkhead,
     * and HTTP checks that POST /orders is guarded by it.
     */
    const fillBulkhead = () => {
      const bulkhead = resilience.preset('orders-write');
      const slowOrder = () => new Promise((resolve) => setTimeout(resolve, 2_500)); // longer than queueTimeout (2s)
      return Array.from({ length: maxConcurrent + maxQueue }, () =>
        bulkhead.execute(slowOrder).then(() => 'done', (e: BulkheadFullError) => e.reason),
      );
    };
    const placeOrder = () => api().post('/orders').set(newKey()).send({ items: [{ productId: KIBBLE, quantity: 1 }] });

    it('slots and queue taken: the next order gets 503 at once, without waiting for queueTimeout', async () => {
      const calls = fillBulkhead();
      const { active, queued } = resilience.bulkhead('orders-write');
      expect({ active, queued }).toEqual({ active: maxConcurrent, queued: maxQueue });

      const started = Date.now();
      await placeOrder().expect(503);
      expect(Date.now() - started).toBeLessThan(500); // no room to wait: rejected right away ("full")

      const results = await Promise.all(calls);
      expect(results.filter((r) => r === 'done')).toHaveLength(maxConcurrent);
      expect(results.filter((r) => r === 'queue-timeout')).toHaveLength(maxQueue); // the slow orders never freed a slot in 2s
    }, 10_000);

    it('a queued order gets a slot once one frees up: 201', async () => {
      const bulkhead = resilience.preset('orders-write');
      const running = Array.from({ length: maxConcurrent }, () => bulkhead.execute(() => new Promise((r) => setTimeout(r, 300))));

      const res = await placeOrder(); // queued behind the running ones, served within queueTimeout
      expect(res.status).toBe(201);
      await Promise.all(running);
    });
  });

  // =============================================================================================
  describe('Admin API /admin/resilience', () => {
    it('needs the admin token', async () => {
      await api().get('/admin/resilience').expect(403);
      await api().post('/admin/resilience/breakers/payments/trip').expect(403);
    });

    it('shows the breakers, trips and resets one by hand', async () => {
      await api().post('/admin/resilience/breakers/payments/trip').set(ADMIN).expect(201);

      const { body } = await api().get('/admin/resilience').set(ADMIN).expect(200);
      const byName = Object.fromEntries(body.breakers.map((b: { name: string; state: string }) => [b.name, b.state]));
      expect(byName).toMatchObject({ payments: 'open', mail: 'closed' });
      expect(body.counters['payments:circuit-open']).toBeGreaterThanOrEqual(1);

      await api().post('/admin/resilience/breakers/payments/reset').set(ADMIN).expect(201);
      expect(breaker('payments').state).toBe('closed');
    });
  });
});
