import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OutboxInbox } from '@nestjs/outbox';
import { AnalyticsPrismaService } from '@/database/analytics/analytics-prisma.service.js';

@Injectable()
export class AnalyticsInboxPruner {
  private readonly logger = new Logger(AnalyticsInboxPruner.name);

  constructor(
    private readonly inbox: OutboxInbox,
    private readonly prisma: AnalyticsPrismaService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async prune() {
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
            SELECT pg_try_advisory_xact_lock(hashtext('analytics-inbox-pruner')) AS locked`;
          if (!locked) return this.logger.debug('another instance is pruning, skipping');

          const removed = await this.inbox.prune('30d');
          this.logger.log(`pruned ${removed} analytics inbox entries`);
        },
        { timeout: 10 * 60_000 },
      );
    } catch (e) {
      this.logger.error('analytics inbox prune failed', e as Error);
    }
  }
}
