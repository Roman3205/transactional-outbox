import { Test } from '@nestjs/testing';
import type { RmqContext } from '@nestjs/microservices';
import type { INestApplicationContext } from '@nestjs/common';
import { OutboxInbox } from '@nestjs/outbox';
import { AnalyticsModule } from '@analytics/analytics.module.js';
import { AnalyticsController } from '@analytics/analytics.controller.js';
import { AnalyticsInboxPruner } from '@analytics/analytics-inbox-pruner.service.js';
import { AnalyticsPrismaService } from '@analytics/database/analytics-prisma.service.js';
import { OrderStatsService } from '@analytics/order-stats.service.js';
import { ANALYTICS_TOPICS } from '@outbox/contracts';

describe('Analytics (e2e)', () => {
  let app: INestApplicationContext;
  let prisma: AnalyticsPrismaService;
  let controller: AnalyticsController;

  let messageNumber = 0;
  const message = (topic: string, orderId: string, amount: number, v = 1) => ({
    id: `msg-${++messageNumber}`,
    topic,
    key: orderId,
    headers: {},
    createdAt: Date.now(),
    payload: { v, orderId, amount } as { v: 1; orderId: string; amount: number },
  });

  /** A RabbitMQ delivery as Nest passes it to a handler: the channel to ack/nack on and the raw message. */
  const rabbit = () => {
    const channel = { ack: vi.fn(), nack: vi.fn() };
    const msg = {};
    const ctx = { getChannelRef: () => channel, getMessage: () => msg } as unknown as RmqContext;
    return { ctx, channel, msg };
  };

  const savedEvents = async () => {
    const rows = await prisma.orderEvent.findMany({ orderBy: { seq: 'asc' } });
    return rows.map((row) => row.event);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AnalyticsModule] }).compile();
    app = await moduleRef.init();
    prisma = app.get(AnalyticsPrismaService);
    controller = app.get(AnalyticsController);
  });

  beforeEach(() => prisma.$executeRawUnsafe('TRUNCATE order_events, nest_outbox.inbox'));
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => app.close());

  it('records a message delivered twice only once, and acks both deliveries', async () => {
    const placed = message(ANALYTICS_TOPICS.placed, 'o1', 2499);
    const first = rabbit();
    const redelivery = rabbit();

    await controller.placed(placed, first.ctx);
    await controller.placed(placed, redelivery.ctx); // RabbitMQ delivered it again

    expect(await savedEvents()).toEqual(['placed']);
    expect(first.channel.ack).toHaveBeenCalledWith(first.msg);
    expect(redelivery.channel.ack).toHaveBeenCalledWith(redelivery.msg); // the inbox skipped it, the broker may drop it
  });

  it('revenue = paid - refunded; placed orders are only counted', async () => {
    await controller.placed(message(ANALYTICS_TOPICS.placed, 'o1', 1000), rabbit().ctx);
    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o1', 1000), rabbit().ctx);

    await controller.placed(message(ANALYTICS_TOPICS.placed, 'o2', 500), rabbit().ctx); // never paid

    await controller.placed(message(ANALYTICS_TOPICS.placed, 'o3', 300), rabbit().ctx);
    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o3', 300), rabbit().ctx);
    await controller.refunded(message(ANALYTICS_TOPICS.refunded, 'o3', 300), rabbit().ctx);

    const request = rabbit();
    expect(await controller.revenue(request.ctx)).toEqual({ placedOrders: 3, paid: 1300, refunded: 300, revenue: 1000 });
    expect(request.channel.ack).toHaveBeenCalledWith(request.msg);
  });

  it('storing fails (database down): nack with requeue, RabbitMQ delivers it again', async () => {
    vi.spyOn(app.get(OrderStatsService), 'record').mockRejectedValueOnce(new Error('connection lost'));
    const delivery = rabbit();

    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o1', 100), delivery.ctx);

    expect(delivery.channel.ack).not.toHaveBeenCalled();
    expect(delivery.channel.nack).toHaveBeenCalledWith(delivery.msg, false, true);
    expect(await savedEvents()).toEqual([]);
  });

  it('an unknown payload version is rejected without requeue and not recorded', async () => {
    const delivery = rabbit();

    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o1', 100, 2), delivery.ctx);

    expect(delivery.channel.nack).toHaveBeenCalledWith(delivery.msg, false, false);
    expect(await savedEvents()).toEqual([]);
  });

  it('inbox pruning started by two instances at once: only one prunes', async () => {
    const prune = vi.spyOn(app.get(OutboxInbox), 'prune');
    const pruner = app.get(AnalyticsInboxPruner);

    await Promise.all([pruner.prune(), pruner.prune()]);

    expect(prune).toHaveBeenCalledTimes(1);
  });
});
