import { Injectable } from '@nestjs/common';
import { Workflow, type WorkflowContext, type WorkflowRunner } from '@nestjs/workflows';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { MailerService } from '@shop/notification/mailer.service.js';
import { NOTIFY_EMAIL } from '@shop/notification/order-emails.handler.js';

@Workflow('monthly-orders-report', {
  timeout: '1h',
  schedules: [{
    id: 'monthly-orders-report',
    cron: '0 6 1 * *',
    missed: 'once',
    overlap: 'skip',
    input: (o) => ({ at: new Date(o.at).toISOString() }),
  }],
})
@Injectable()
export class MonthlyOrdersReport implements WorkflowRunner<{ at: string }, void> {
  constructor(private readonly prisma: ShopPrismaService, private readonly mailer: MailerService) {}

  async run(ctx: WorkflowContext, { at }: { at: string }) {
    const d = new Date(at);
    const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1));
    const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()));

    const r = await ctx.step('aggregate', () =>
      this.prisma.order.aggregate({
        where: { createdAt: { gte: from, lt: to }, status: { in: ['paid', 'shipped', 'delivered'] } },
        _count: true,
        _sum: { total: true },
      }),
    );
    await ctx.step('send', (s) =>
      this.mailer.send(
        { to: NOTIFY_EMAIL, subject: `Orders ${from.toISOString().slice(0, 7)}`, text: `${r._count} orders, ${(r._sum.total ?? 0) / 100}`, idempotencyKey: s.idempotencyKey },
        { signal: s.signal },
      ),
    );
  }
}