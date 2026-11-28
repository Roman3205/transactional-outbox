import { Test } from '@nestjs/testing';
import type { INestApplicationContext } from '@nestjs/common';
import { OutboxInbox } from '@nestjs/outbox';
import { AnalyticsModule } from '@analytics/analytics.module.js';
import { AnalyticsController } from '@analytics/analytics.controller.js';
import { AnalyticsInboxPruner } from '@analytics/analytics-inbox-pruner.service.js';
import { AnalyticsPrismaService } from '@analytics/database/analytics-prisma.service.js';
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

  it('records a message delivered twice only once', async () => {
    const placed = message(ANALYTICS_TOPICS.placed, 'o1', 2499);

    await controller.placed(placed);
    await controller.placed(placed); // redelivery

    expect(await savedEvents()).toEqual(['placed']);
  });

  it('revenue = paid - refunded; placed orders are only counted', async () => {
    await controller.placed(message(ANALYTICS_TOPICS.placed, 'o1', 1000));
    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o1', 1000));

    await controller.placed(message(ANALYTICS_TOPICS.placed, 'o2', 500)); // never paid

    await controller.placed(message(ANALYTICS_TOPICS.placed, 'o3', 300));
    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o3', 300));
    await controller.refunded(message(ANALYTICS_TOPICS.refunded, 'o3', 300));

    expect(await controller.revenue()).toEqual({ placedOrders: 3, paid: 1300, refunded: 300, revenue: 1000 });
  });

  it('records events of one order in arrival order, even when they arrive at once', async () => {
    await Promise.all([
      controller.placed(message(ANALYTICS_TOPICS.placed, 'o1', 100)),
      controller.paid(message(ANALYTICS_TOPICS.paid, 'o1', 100)),
      controller.cancelled(message(ANALYTICS_TOPICS.cancelled, 'o1', 100)),
    ]);

    expect(await savedEvents()).toEqual(['placed', 'paid', 'cancelled']);
  });

  it('skips an unknown payload version', async () => {
    await controller.paid(message(ANALYTICS_TOPICS.paid, 'o1', 100, 2));
    expect(await savedEvents()).toEqual([]);
  });

  it('inbox pruning started by two instances at once: only one prunes', async () => {
    const prune = vi.spyOn(app.get(OutboxInbox), 'prune');
    const pruner = app.get(AnalyticsInboxPruner);

    await Promise.all([pruner.prune(), pruner.prune()]);

    expect(prune).toHaveBeenCalledTimes(1);
  });
});
