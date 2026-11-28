import { Injectable } from '@nestjs/common';
import { OutboxInbox, type OutboxEnvelope } from '@nestjs/outbox';
import { AnalyticsPrismaService } from '@analytics/database/analytics-prisma.service.js';
import type { AnalyticsOrderEvent, RevenueReport } from '@outbox/contracts';

export type OrderEventType = 'placed' | 'paid' | 'cancelled' | 'refunded';

@Injectable()
export class OrderStatsService {
  constructor(
    private readonly prisma: AnalyticsPrismaService,
    private readonly inbox: OutboxInbox,
  ) {}

  async record(envelope: OutboxEnvelope<AnalyticsOrderEvent>, event: OrderEventType) {
    return this.prisma.$transaction(async (tx) =>
      this.inbox.processInTransaction(tx, 'analytics', envelope.id, () =>
        tx.orderEvent.create({ data: { orderId: envelope.payload.orderId, event, amount: envelope.payload.amount } }),
      ),
    );
  }

  async revenue(): Promise<RevenueReport> {
    const [row] = await this.prisma.$queryRaw<{ placedOrders: number; paid: number; refunded: number }[]>`
      SELECT count(*) FILTER (WHERE event = 'placed')::int                      AS "placedOrders",
             coalesce(sum(amount) FILTER (WHERE event = 'paid'), 0)::int        AS paid,
             coalesce(sum(amount) FILTER (WHERE event = 'refunded'), 0)::int    AS refunded
        FROM order_events`;
    return { ...row, revenue: row.paid - row.refunded };
  }
}
