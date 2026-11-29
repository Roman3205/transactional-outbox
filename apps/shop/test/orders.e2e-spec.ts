import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { of, throwError } from 'rxjs';
import { NonRetryableMessageError, Outbox, OutboxRelay } from '@nestjs/outbox';
import { ManualWorkflowClock, WORKFLOWS_MODULE_OPTIONS, WorkflowClient, WorkflowResultTimeoutError, WorkflowWorker } from '@nestjs/workflows';
import { Prisma } from '@shop-generated/prisma/client.js';
import { AppModule } from '@shop/app.module.js';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { MailerService } from '@shop/notification/mailer.service.js';
import { PaymentGateway } from '@shop/payments/payment-gateway.service.js';
import { OrderTransitions } from '@shop/orders/order-transitions.service.js';
import { OrdersService } from '@shop/orders/orders.service.js';
import { MonthlyOrdersReport } from '@shop/orders/monthly-report.workflow.js';
import { ANALYTICS_SERVICE } from '@shop/outbox/outbox-config.module.js';
import { TOPICS } from '@shop/common/topics.js';

// Products created before every test
const KIBBLE = 'salmon-kibble-2kg'; // 24.99, 10 in stock
const LITTER = 'clumping-litter-10l'; // 15.99, 1 in stock
const TOWER = 'cat-tower-xl'; // 1500.00: the payment stub declines amounts over 1000.00
const TOY = 'mouse-toy'; // 0 in stock
const BOWL = 'steel-bowl'; // 9.00, 3 in stock

const PRODUCTS = [
  { id: KIBBLE, name: 'Salmon kibble 2kg', price: 2499, inStock: 10 },
  { id: LITTER, name: 'Clumping litter 10L', price: 1599, inStock: 1 },
  { id: TOWER, name: 'Cat tower XL', price: 150_000, inStock: 5 },
  { id: TOY, name: 'Mouse toy', price: 300, inStock: 0 },
  { id: BOWL, name: 'Steel bowl', price: 900, inStock: 3 },
];

type Headers = Record<string, string>;

const ADMIN: Headers = { 'x-admin-token': 'test-admin' };

describe('Orders (e2e)', () => {
  let app: INestApplication;
  let prisma: ShopPrismaService;
  let relay: OutboxRelay;
  let gateway: PaymentGateway;

  // external services are mocked: emails and the analytics TCP client
  const mailer = { send: vi.fn() };
  const analytics = { emit: vi.fn(), send: vi.fn() };

  // workflow time moves only on clock.advance(); 2 January, so the monthly report schedule (1st, 06:00) never fires
  const clock = new ManualWorkflowClock(Date.UTC(2026, 0, 2));
  const ttlMinutes = Number(process.env.RESERVATION_TTL_MINUTES ?? 10);

  const api = () => request(app.getHttpServer());

  /** The workflow worker is off in tests: run the due workflows manually. */
  const runWorkflows = () => app.get(WorkflowWorker).drain();

  /** A new Idempotency-Key = a new attempt. */
  const newKey = (): Headers => ({ 'idempotency-key': randomUUID() });

  const createOrder = (items: { productId: string; quantity: number }[], headers = newKey()) =>
    api().post('/orders').set(headers).send({ items });

  /** Creates an order (it must succeed), lets its saga start, returns the id. */
  const newOrder = async (productId: string, quantity = 1) => {
    const res = await createOrder([{ productId, quantity }]).expect(201);
    await runWorkflows(); // in production the worker picks the saga up at once
    return res.body.id as string;
  };

  /** /pay waits for the payment saga: keep the worker running until the request answers. */
  const payOrder = async (id: string, headers = newKey()) => {
    let answered = false;
    const res = api().post(`/orders/${id}/pay`).set(headers).then((r) => ((answered = true), r));
    while (!answered) await Promise.all([runWorkflows(), new Promise((resolve) => setTimeout(resolve, 5))]);
    const response = await res;
    await runWorkflows(); // the order saga receives the "paid" signal
    return response;
  };

  /** Cancels the order and lets the stopped saga finish its compensations. */
  const cancelOrder = async (id: string) => {
    const res = await api().post(`/orders/${id}/cancel`);
    await runWorkflows();
    return res;
  };

  const shipOrder = (id: string) => api().post(`/orders/${id}/ship`).set(ADMIN);
  const deliverOrder = (id: string) => api().post(`/orders/${id}/deliver`).set(ADMIN);

  /** Creates and pays an order, returns its id. */
  const newPaidOrder = async (productId: string, quantity = 1) => {
    const id = await newOrder(productId, quantity);
    expect((await payOrder(id)).status).toBe(200);
    return id;
  };

  const getDeadLetters = async () => (await api().get('/admin/outbox/dead-letters').set(ADMIN)).body;

  // ---------- state ----------

  const getStock = (productId: string) =>
    prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { inStock: true, reserved: true } });

  const getOrderStatus = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

  /** Topics of the messages still waiting in the outbox. */
  const getPendingTopics = async () => {
    const rows = await prisma.$queryRaw<{ topic: string }[]>`SELECT topic FROM nest_outbox.messages ORDER BY topic`;
    return rows.map((row) => row.topic);
  };

  const sentMails = () => mailer.send.mock.calls.map((call) => call[0]);
  const analyticsTopics = () => analytics.emit.mock.calls.map((call) => call[0]);

  /** The relay is off in tests: publish manually. */
  const runRelay = () => relay.runOnce();

  /** Moves the clock forward: retries, backoff and delayed messages depend on Date.now(). */
  const realDateNow = Date.now;
  let shiftMs = 0;
  const moveTimeForward = (minutes: number) => {
    shiftMs += minutes * 60_000;
    vi.spyOn(Date, 'now').mockImplementation(() => realDateNow() + shiftMs);
  };

  // ---------- setup ----------

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailerService)
      .useValue(mailer)
      .overrideProvider(ANALYTICS_SERVICE)
      .useValue(analytics)
      .overrideProvider(WORKFLOWS_MODULE_OPTIONS) // manual clock, no background worker, no codec keys needed
      .useValue({ clock, worker: false })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true })); // same as main.ts
    await app.init();

    prisma = app.get(ShopPrismaService);
    relay = app.get(OutboxRelay);
    gateway = app.get(PaymentGateway);
  });

  beforeEach(async () => {
    mailer.send.mockReset().mockResolvedValue(undefined);
    analytics.emit.mockReset().mockReturnValue(of(undefined));
    analytics.send.mockReset();

    await prisma.$executeRawUnsafe(`
      TRUNCATE order_items, orders, order_audit, products, idempotency_records,
               nest_outbox.messages, nest_outbox.dead_letters, nest_outbox.inbox,
               nest_workflows.instances, nest_workflows.journal, nest_workflows.waits,
               nest_workflows.signals, nest_workflows.rate_limits CASCADE`);
    await prisma.product.createMany({ data: PRODUCTS });
  });

  afterEach(() => {
    shiftMs = 0;
    vi.restoreAllMocks();
  });

  afterAll(() => app.close());

  // =============================================================================================
  describe('Placing an order', () => {
    it('everything in stock: order created, stock reserved, events go out only through the relay', async () => {
      const res = await createOrder([
        { productId: KIBBLE, quantity: 2 },
        { productId: BOWL, quantity: 1 },
      ]).expect(201);

      expect(res.body.status).toBe('placed');
      expect(res.body.total).toBe(2 * 2499 + 900);
      expect(res.body.unavailable).toEqual([]);
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 2 });

      // the messages are in the outbox, not published yet
      expect(await getPendingTopics()).toEqual([TOPICS.analyticsPlaced, TOPICS.orderPlaced]);
      expect(mailer.send).not.toHaveBeenCalled();

      await runRelay();

      expect(sentMails()[0].subject).toBe(`Order ${res.body.id} placed`);
      expect(analyticsTopics()).toEqual([TOPICS.analyticsPlaced]);
      expect(await getPendingTopics()).toEqual([]);
    });

    it('some products unavailable: the order is made of the rest, the others are in unavailable with a reason', async () => {
      const res = await createOrder([
        { productId: KIBBLE, quantity: 2 },
        { productId: LITTER, quantity: 5 }, // only 1 in stock
        { productId: 'no-such-product', quantity: 1 },
      ]).expect(201);

      expect(res.body.total).toBe(2 * 2499);
      expect(res.body.items).toEqual([{ productId: KIBBLE, quantity: 2, price: 2499 }]);
      expect(res.body.unavailable).toEqual([
        { productId: LITTER, quantity: 5, reason: 'out_of_stock', available: 1 },
        { productId: 'no-such-product', quantity: 1, reason: 'unknown_product' },
      ]);

      await runRelay();
      expect(sentMails()[0].text).toContain('Not included');
    });

    it('the only product is unavailable: 409 and nothing is created', async () => {
      const outOfStock = await createOrder([{ productId: TOY, quantity: 1 }]).expect(409);
      expect(outOfStock.body.unavailable[0].reason).toBe('out_of_stock');

      const unknown = await createOrder([{ productId: 'no-such-product', quantity: 1 }]).expect(409);
      expect(unknown.body.unavailable[0].reason).toBe('unknown_product');

      expect(await prisma.order.count()).toBe(0);
      expect(await getPendingTopics()).toEqual([]);
    });

    it('the last unit goes to the first order, the second one gets 409', async () => {
      await createOrder([{ productId: LITTER, quantity: 1 }]).expect(201);
      await createOrder([{ productId: LITTER, quantity: 1 }]).expect(409);

      expect(await getStock(LITTER)).toEqual({ inStock: 1, reserved: 1 });
    });

    it('10 parallel orders for 3 bowls: exactly 3 succeed, no overselling', async () => {
      const requests = [];
      for (let i = 0; i < 10; i++) requests.push(createOrder([{ productId: BOWL, quantity: 1 }]));
      const responses = await Promise.all(requests);

      const created = responses.filter((res) => res.status === 201);
      expect(created).toHaveLength(3);
      expect(await getStock(BOWL)).toEqual({ inStock: 3, reserved: 3 });
    });

    it('invalid request: 400', async () => {
      await createOrder([]).expect(400);
      await createOrder([{ productId: KIBBLE, quantity: 0 }]).expect(400);
      await createOrder([{ productId: KIBBLE, quantity: 1.5 }]).expect(400);
      await createOrder([
        { productId: KIBBLE, quantity: 1 },
        { productId: KIBBLE, quantity: 1 }, // the same product twice
      ]).expect(400);

      expect(await prisma.order.count()).toBe(0);
    });

    it('a failure inside the transaction rolls back the order, the reservation and the messages', async () => {
      vi.spyOn(app.get(Outbox), 'add').mockRejectedValueOnce(new Error('boom'));

      await createOrder([{ productId: KIBBLE, quantity: 2 }]).expect(500);

      expect(await prisma.order.count()).toBe(0);
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 0 });
      expect(await getPendingTopics()).toEqual([]);
      expect(await app.get(WorkflowClient).list({ workflow: 'order-fulfilment' })).toEqual([]); // no saga either
    });

    it('a deadlock is retried automatically, the client never sees it', async () => {
      const deadlock = new Prisma.PrismaClientKnownRequestError('Raw query failed. Code: `40P01`', {
        code: 'P2010',
        clientVersion: Prisma.prismaVersion.client,
      });
      vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(deadlock);

      await createOrder([{ productId: KIBBLE, quantity: 1 }]).expect(201);
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 1 });
    });

    it('parallel orders sharing products never deadlock', async () => {
      const ids = Array.from({ length: 20 }, (_, i) => `lock-${String(i).padStart(2, '0')}`);
      await prisma.product.createMany({ data: ids.map((id) => ({ id, name: id, price: 100, inStock: 1000 })) });

      // a deadlock is retried inside transaction(), the client never sees it: catch it on the way
      const deadlocks: unknown[] = [];
      const transaction = prisma.$transaction.bind(prisma);
      vi.spyOn(prisma, '$transaction').mockImplementation(((...args: Parameters<typeof transaction>) =>
        transaction(...args).catch((e: Error) => {
          if (/40P01|deadlock/i.test(e.message)) deadlocks.push(e);
          throw e;
        })) as typeof prisma.$transaction);

      // 200 orders of 3 overlapping products each, listed in different orders. Straight to the service:
      // the deadlock is a database matter, and 200 HTTP connections at once overflow the OS accept backlog
      const orders = app.get(OrdersService);
      const lines = (i: number) => [0, 7, 13].map((k) => ({ productId: ids[(i * 3 + k) % ids.length], quantity: 1 }));
      const results = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => orders.placeOrder({ items: lines(i) })));

      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      expect(deadlocks).toEqual([]);
      const reserved = await prisma.product.aggregate({ where: { id: { in: ids } }, _sum: { reserved: true } });
      expect(reserved._sum.reserved).toBe(200 * 3);
    }, 30_000);
  });

  // =============================================================================================
  describe('Reading orders and products, restocking', () => {
    const restock = (productId: string, quantity: unknown, headers: Headers = { ...ADMIN, ...newKey() }) =>
      api().post(`/products/${productId}/restock`).set(headers).send({ quantity });

    it('GET /orders/:id returns the order with its lines and saga progress, unknown id: 404', async () => {
      const id = await newOrder(KIBBLE, 2);

      const res = await api().get(`/orders/${id}`).expect(200);
      expect(res.body.status).toBe('placed');
      expect(res.body.progress).toBe('awaiting-payment');
      expect(res.body.items).toEqual([{ productId: KIBBLE, quantity: 2, price: 2499 }]);

      await api().get('/orders/no-such-order').expect(404);
    });

    it('GET /products shows stock, reserved and available units', async () => {
      await newOrder(BOWL, 2);

      const res = await api().get('/products').expect(200);
      const bowl = res.body.find((product: { id: string }) => product.id === BOWL);
      expect(bowl).toMatchObject({ inStock: 3, reserved: 2, available: 1 });

      await api().get('/products/no-such-product').expect(404);
    });

    it('restock: an out-of-stock product can be ordered again', async () => {
      await createOrder([{ productId: TOY, quantity: 2 }]).expect(409);

      const res = await restock(TOY, 5).expect(200);
      expect(res.body.available).toBe(5);

      await createOrder([{ productId: TOY, quantity: 2 }]).expect(201);
    });

    it('back in stock: a missing product is announced once a restock covers the ordered quantity', async () => {
      await createOrder([
        { productId: KIBBLE, quantity: 1 },
        { productId: TOY, quantity: 3 }, // out of stock: the order is waitlisted for it
      ]).expect(201);
      await runWorkflows();
      const announced = () => sentMails().filter((mail) => mail.subject === `${TOY} is back`);

      await restock(TOY, 2).expect(200); // not enough for 3
      await runWorkflows();
      expect(announced()).toEqual([]);

      await restock(TOY, 5).expect(200);
      await runWorkflows();
      expect(announced()).toHaveLength(1);
    });

    it('a restock retried with the same key is applied once', async () => {
      const headers = { ...ADMIN, 'idempotency-key': 'delivery-42' };
      await restock(BOWL, 10, headers).expect(200);
      await restock(BOWL, 10, headers).expect(200);

      expect(await getStock(BOWL)).toEqual({ inStock: 13, reserved: 0 });
    });

    it('restock errors: no token 403, no key 400, bad quantity 400, unknown product 404', async () => {
      await restock(BOWL, 5, newKey()).expect(403);
      await restock(BOWL, 5, ADMIN).expect(400);
      await restock(BOWL, 0).expect(400);
      await restock('no-such-product', 5).expect(404);
    });
  });

  // =============================================================================================
  describe('Idempotency (Idempotency-Key)', () => {
    const KEY = { 'idempotency-key': 'attempt-1' };
    const items = [{ productId: KIBBLE, quantity: 2 }];

    it('no key: 400', async () => {
      const res = await api().post('/orders').send({ items }).expect(400);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('a retry with the same key returns the same order, no second one is created', async () => {
      const first = await createOrder(items, KEY).expect(201);
      const retry = await createOrder(items, KEY).expect(201);

      expect(retry.body.id).toBe(first.body.id);
      expect(await prisma.order.count()).toBe(1);
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 2 });
    });

    it('two simultaneous requests with one key: one order', async () => {
      await Promise.all([createOrder(items, KEY), createOrder(items, KEY)]);
      expect(await prisma.order.count()).toBe(1);
    });

    it('the same key with another body: 422', async () => {
      await createOrder(items, KEY).expect(201);
      const res = await createOrder([{ productId: BOWL, quantity: 1 }], KEY).expect(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('a 409 is final for its key; a new attempt uses a new key', async () => {
      await createOrder([{ productId: TOY, quantity: 1 }], KEY).expect(409);
      await prisma.product.update({ where: { id: TOY }, data: { inStock: 5 } });

      await createOrder([{ productId: TOY, quantity: 1 }], KEY).expect(409); // the stored response
      await createOrder([{ productId: TOY, quantity: 1 }]).expect(201); // a new key
    });

    it('a 5xx is not stored: a retry with the same key runs again', async () => {
      vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('connection lost'));

      await createOrder(items, KEY).expect(500);
      await createOrder(items, KEY).expect(201);
    });

    it('a payment retried with the same key: 200 again, charged once', async () => {
      const charge = vi.spyOn(gateway, 'charge');
      const id = await newOrder(KIBBLE);

      expect((await payOrder(id, KEY)).status).toBe(200);
      expect((await payOrder(id, KEY)).status).toBe(200);

      expect(charge).toHaveBeenCalledTimes(1);
    });

    it('a slow payment answers 202, and a retry with the same key gets the final result', async () => {
      const id = await newOrder(KIBBLE);
      const client = app.get(WorkflowClient);
      vi.spyOn(client, 'startAndWait').mockRejectedValueOnce(new WorkflowResultTimeoutError(`pay-${id}`, 20_000));

      const slow = await payOrder(id, KEY);
      expect(slow.status).toBe(202);
      expect(slow.body).toEqual({ id, status: 'processing' });

      expect((await payOrder(id, KEY)).status).toBe(200); // 202 was not stored for the key
      expect(await getOrderStatus(id)).toBe('paid');
    });
  });

  // =============================================================================================
  describe('Payment', () => {
    it('pays an order', async () => {
      const id = await newOrder(KIBBLE, 2);

      expect((await payOrder(id)).status).toBe(200);

      expect(await getOrderStatus(id)).toBe('paid');
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 2 }); // reserved until shipment
      expect((await api().get(`/orders/${id}`)).body.progress).toBe('awaiting-shipment');
    });

    it('payment declined: 402, the order stays placed and can be cancelled', async () => {
      const id = await newOrder(TOWER);

      const res = await payOrder(id);
      expect(res.status).toBe(402);
      expect(res.body.reason).toBe('card_declined');
      expect(await getOrderStatus(id)).toBe('placed');

      expect((await cancelOrder(id)).status).toBe(200);
      expect(await getStock(TOWER)).toEqual({ inStock: 5, reserved: 0 });
    });

    it('paying a paid order again with a new key: 200, no second charge', async () => {
      const id = await newPaidOrder(KIBBLE);
      const charge = vi.spyOn(gateway, 'charge');

      expect((await payOrder(id)).status).toBe(200);
      expect(charge).not.toHaveBeenCalled();
    });

    it('order cancelled while the charge was in flight: 409 and the saga refunds the charge', async () => {
      const refund = vi.spyOn(gateway, 'refund');
      const id = await newOrder(KIBBLE);
      vi.spyOn(gateway, 'charge').mockImplementationOnce(async (payment) => {
        await app.get(OrderTransitions).cancel(id, 'manual'); // cancelled while the charge is in flight
        return { ok: true, paymentId: `pay_${payment.idempotencyKey}` };
      });

      expect((await payOrder(id)).status).toBe(409);

      expect(await getOrderStatus(id)).toBe('cancelled');
      expect(refund).toHaveBeenCalledOnce(); // compensation of the "charge" step, not the outbox
    });

    it('unknown order: 404, cancelled order: 409', async () => {
      expect((await payOrder('no-such-order')).status).toBe(404);

      const id = await newOrder(KIBBLE);
      await cancelOrder(id);
      expect((await payOrder(id)).status).toBe(409);
    });
  });

  // =============================================================================================
  describe('Cancellation', () => {
    it('cancelling an unpaid order: the reservation is released, no refund', async () => {
      const refund = vi.spyOn(gateway, 'refund');
      const id = await newOrder(KIBBLE, 3);

      const res = await cancelOrder(id);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id, status: 'cancelled' });
      expect((await prisma.order.findUniqueOrThrow({ where: { id } })).cancelReason).toBe('manual');
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 0 });
      await runRelay();
      expect(refund).not.toHaveBeenCalled();
    });

    it('cancelling before the saga ever ran still cancels the order, and its TTL no longer applies', async () => {
      const res = await createOrder([{ productId: KIBBLE, quantity: 1 }]).expect(201); // no runWorkflows(): the worker has not picked it up
      const id = res.body.id as string;

      await api().post(`/orders/${id}/cancel`).expect(200);

      expect(await getOrderStatus(id)).toBe('cancelled');
      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 0 });
      await runWorkflows();
      expect((await app.get(WorkflowClient).getStatus(`order-${id}`))?.status).toBe('cancelled');
    });

    it('cancelling a paid order: the reservation is released and the money is refunded through the outbox', async () => {
      const refund = vi.spyOn(gateway, 'refund');
      const id = await newPaidOrder(KIBBLE, 2);

      expect((await cancelOrder(id)).status).toBe(200);
      await runRelay();

      expect(await getStock(KIBBLE)).toEqual({ inStock: 10, reserved: 0 });
      expect(refund).toHaveBeenCalledWith({ idempotencyKey: `refund:${id}`, amount: 4998 }, expect.anything());
    });

    it('cancelling twice: 409, the reservation is released only once', async () => {
      const id = await newOrder(BOWL, 2);
      expect((await cancelOrder(id)).status).toBe(200);
      expect((await cancelOrder(id)).status).toBe(409);

      expect(await getStock(BOWL)).toEqual({ inStock: 3, reserved: 0 });
    });

    it('two simultaneous cancellations: one is accepted, the other gets 409', async () => {
      const id = await newOrder(BOWL, 2);

      const [first, second] = await Promise.all([cancelOrder(id), cancelOrder(id)]);

      expect([first.status, second.status].sort((a, b) => a - b)).toEqual([200, 409]);
      expect(await getStock(BOWL)).toEqual({ inStock: 3, reserved: 0 });
    });

    it('a shipped order cannot be cancelled: 409', async () => {
      const id = await newPaidOrder(KIBBLE);
      await shipOrder(id).expect(200);

      expect((await cancelOrder(id)).status).toBe(409);
    });
  });

  // =============================================================================================
  describe('Shipping and delivery', () => {
    it('admin only: no token is 403', async () => {
      const id = await newPaidOrder(KIBBLE);
      await api().post(`/orders/${id}/ship`).expect(403);
      await api().post(`/orders/${id}/ship`).set({ 'x-admin-token': 'wrong' }).expect(403);
    });

    it('shipping writes the reserved units off the stock', async () => {
      const id = await newPaidOrder(KIBBLE, 2);

      await shipOrder(id).expect(200);

      expect(await getStock(KIBBLE)).toEqual({ inStock: 8, reserved: 0 });
    });

    it('wrong order of steps: 409', async () => {
      const unpaid = await newOrder(KIBBLE);
      await shipOrder(unpaid).expect(409); // not paid

      const id = await newPaidOrder(BOWL);
      await deliverOrder(id).expect(409); // not shipped
      await shipOrder(id).expect(200);
      await shipOrder(id).expect(409); // already shipped
    });

    it('after delivery a review request comes 3 days later, exactly once', async () => {
      const id = await newPaidOrder(KIBBLE);
      await shipOrder(id).expect(200);
      await deliverOrder(id).expect(200);
      const reviewMails = () => sentMails().filter((mail) => mail.subject === 'How was your order?');

      await runWorkflows();
      expect(reviewMails()).toEqual([]);

      clock.advance('3d');
      await runWorkflows();
      await runWorkflows(); // the step is in the journal: no second email
      expect(reviewMails()).toHaveLength(1);

      const saga = await app.get(WorkflowClient).getStatus(`order-${id}`);
      expect(saga).toMatchObject({ status: 'completed', output: 'completed' });
    });

    it('a shipped order is past the point of no return: cancelling the saga changes nothing', async () => {
      const id = await newPaidOrder(KIBBLE);
      await shipOrder(id).expect(200);
      await runWorkflows();

      const result = await app.get(WorkflowClient).cancel(`order-${id}`, 'admin');
      await runWorkflows();

      expect(result.accepted).toBe(true);
      expect(await getOrderStatus(id)).toBe('shipped'); // compensations before ctx.commit() never run
    });
  });

  // =============================================================================================
  describe('Reservation expiry (TTL)', () => {
    const passTtl = async () => {
      clock.advance(`${ttlMinutes + 1}m`);
      await runWorkflows();
    };

    it('only unpaid orders are cancelled when the TTL passes, their reservation is released', async () => {
      const unpaid = await newOrder(BOWL, 2);
      const paid = await newPaidOrder(KIBBLE);

      clock.advance(`${ttlMinutes - 1}m`);
      await runWorkflows();
      expect(await getOrderStatus(unpaid)).toBe('placed'); // not yet

      await passTtl();

      expect(await getOrderStatus(unpaid)).toBe('cancelled');
      expect((await prisma.order.findUniqueOrThrow({ where: { id: unpaid } })).cancelReason).toBe('expired');
      expect(await getOrderStatus(paid)).toBe('paid');
      expect(await getStock(BOWL)).toEqual({ inStock: 3, reserved: 0 });
    });

    it('an expired order cannot be paid', async () => {
      const id = await newOrder(KIBBLE);
      await passTtl();

      expect((await payOrder(id)).status).toBe(409);
    });
  });

  // =============================================================================================
  describe('Monthly report', () => {
    it('sums the paid orders of the previous month and emails the report', async () => {
      await newPaidOrder(KIBBLE, 2);
      const month = new Date().toISOString().slice(0, 7);
      const nextMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1, 3));

      const client = app.get(WorkflowClient);
      const { id } = await client.start(MonthlyOrdersReport, { at: nextMonth.toISOString() });
      await runWorkflows();

      expect((await client.getStatus(id))?.status).toBe('completed');
      const report = sentMails().find((mail) => mail.subject === `Orders ${month}`);
      expect(report.text).toBe(`1 orders, ${(2 * 2499) / 100}`);
    });
  });

  // =============================================================================================
  describe('Analytics events and revenue', () => {
    it('place, pay, cancel and refund produce 4 events in order', async () => {
      const id = await newPaidOrder(KIBBLE, 2);
      expect((await cancelOrder(id)).status).toBe(200);

      await runRelay();

      expect(analyticsTopics()).toEqual([
        TOPICS.analyticsPlaced,
        TOPICS.analyticsPaid,
        TOPICS.analyticsCancelled,
        TOPICS.analyticsRefunded,
      ]);
    });

    it('GET /admin/analytics/revenue asks analytics; when it is down: 503', async () => {
      const report = { placedOrders: 3, paid: 5000, refunded: 1000, revenue: 4000 };
      analytics.send.mockReturnValueOnce(of(report));
      await api().get('/admin/analytics/revenue').set(ADMIN).expect(200, report);

      analytics.send.mockReturnValueOnce(throwError(() => new Error('ECONNREFUSED')));
      await api().get('/admin/analytics/revenue').set(ADMIN).expect(503);
    });
  });

  // =============================================================================================
  describe('Outbox delivery', () => {
    it('an email that failed is retried later', async () => {
      mailer.send.mockRejectedValueOnce(new Error('smtp timeout'));
      await newOrder(KIBBLE);

      const firstRun = await runRelay();
      expect(firstRun.retried).toBe(1);

      moveTimeForward(2);
      await runRelay();
      expect(mailer.send).toHaveBeenCalledTimes(2);
      expect(await getPendingTopics()).toEqual([]);
    });

    it('analytics is down: its event waits, the email goes out', async () => {
      analytics.emit.mockReturnValueOnce(throwError(() => new Error('ECONNREFUSED')));
      await newOrder(KIBBLE);

      await runRelay();
      expect(mailer.send).toHaveBeenCalledTimes(1);
      expect(await getPendingTopics()).toEqual([TOPICS.analyticsPlaced]);

      moveTimeForward(2);
      await runRelay();
      expect(await getPendingTopics()).toEqual([]);
    });

    it('events of one order arrive in order, even when the first one was retried', async () => {
      analytics.emit.mockReturnValueOnce(throwError(() => new Error('ECONNREFUSED')));
      const id = await newOrder(KIBBLE);
      expect((await cancelOrder(id)).status).toBe(200);

      await runRelay(); // placed failed, cancelled waits behind it (same key)
      expect(analyticsTopics()).toEqual([TOPICS.analyticsPlaced]);

      moveTimeForward(2);
      await runRelay();
      expect(analyticsTopics()).toEqual([TOPICS.analyticsPlaced, TOPICS.analyticsPlaced, TOPICS.analyticsCancelled]);
    });
  });

  // =============================================================================================
  describe('Dead letter queue (DLQ)', () => {
    /** Writes a message straight into the outbox, as a buggy producer would. */
    const publishRaw = (topic: string, payload: object) =>
      prisma.$transaction(async (tx) => {
        await app.get(Outbox).add(tx, { topic, payload });
      });

    it('20 transient failures in a row: exhausted; after the fix, requeue delivers the email', async () => {
      mailer.send.mockRejectedValue(new Error('smtp is down'));
      await newOrder(KIBBLE);

      for (let attempt = 1; attempt <= 20; attempt++) {
        await runRelay();
        moveTimeForward(6); // longer than the max backoff (5 minutes)
      }

      const [deadLetter] = await getDeadLetters();
      expect(deadLetter).toMatchObject({ topic: TOPICS.orderPlaced, reason: 'exhausted', attempts: 20 });

      mailer.send.mockResolvedValue(undefined); // email works again
      await api().post(`/admin/outbox/dead-letters/${deadLetter.id}/requeue`).set(ADMIN).expect(201);
      await runRelay();

      expect(await getDeadLetters()).toEqual([]);
    });

    it('a topic with a typo: dead letter at once', async () => {
      await publishRaw('order.plcaed', { v: 1 });
      await runRelay();

      const [deadLetter] = await getDeadLetters();
      expect(deadLetter).toMatchObject({ topic: 'order.plcaed', reason: 'rejected', attempts: 1 });
    });

    it('an unknown payload version: dead letter at once, no email sent', async () => {
      await publishRaw(TOPICS.orderPlaced, { v: 2, orderId: 'x', items: [], total: 0 });
      await runRelay();

      expect(mailer.send).not.toHaveBeenCalled();
      expect((await getDeadLetters())[0].lastError).toContain('Unsupported payload version 2');
    });

    it('a required payload field is missing: dead letter at once', async () => {
      await publishRaw(TOPICS.refundRequested, { v: 1, orderId: 'x' }); // no amount
      await runRelay();

      expect((await getDeadLetters())[0].lastError).toContain('missing: amount');
    });

    it('a bug in a handler (TypeError): dead letter at once', async () => {
      mailer.send.mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'to')"));
      await newOrder(KIBBLE);
      await runRelay();

      expect((await getDeadLetters())[0].reason).toBe('rejected');
    });

    it('a fetch network error (TypeError with a cause) is retried, not dead-lettered', async () => {
      mailer.send.mockRejectedValueOnce(new TypeError('fetch failed', { cause: new Error('ECONNRESET') }));
      await newOrder(KIBBLE);

      const result = await runRelay();

      expect(result.retried).toBe(1);
      expect(await getDeadLetters()).toEqual([]);
    });

    it('the email provider answered 4xx (permanent error): dead letter at once', async () => {
      mailer.send.mockRejectedValue(new NonRetryableMessageError('Invalid recipient'));
      await newOrder(KIBBLE);
      await runRelay();

      expect((await getDeadLetters())[0].reason).toBe('rejected');
    });

    it('the provider permanently rejected a refund: dead letter at once', async () => {
      vi.spyOn(gateway, 'refund').mockResolvedValue({ ok: false, code: 'payment_not_found', retryable: false });
      const id = await newPaidOrder(KIBBLE);
      expect((await cancelOrder(id)).status).toBe(200);
      await runRelay();

      const [deadLetter] = await getDeadLetters();
      expect(deadLetter).toMatchObject({ topic: TOPICS.refundRequested, reason: 'rejected' });
    });

    it('refunds are retried longer: a 2-hour provider outage does not dead-letter them', async () => {
      const refund = vi
        .spyOn(gateway, 'refund')
        .mockResolvedValue({ ok: false, code: 'provider_unavailable', retryable: true });
      const id = await newPaidOrder(KIBBLE);
      expect((await cancelOrder(id)).status).toBe(200);

      for (let minutes = 0; minutes < 120; minutes += 10) {
        await runRelay();
        moveTimeForward(10);
      }
      expect(await getDeadLetters()).toEqual([]); // still retrying

      refund.mockResolvedValue({ ok: true }); // the provider is back
      moveTimeForward(31);
      await runRelay();
      expect(await getPendingTopics()).toEqual([]);
    });

    it('business outcomes never reach the DLQ', async () => {
      await createOrder([{ productId: TOY, quantity: 1 }]).expect(409); // out of stock
      const id = await newOrder(TOWER);
      expect((await payOrder(id)).status).toBe(402); // payment declined
      expect((await cancelOrder(id)).status).toBe(200);
      expect((await cancelOrder(id)).status).toBe(409); // already cancelled

      await runRelay();
      expect(await getDeadLetters()).toEqual([]);
    });
  });
});
