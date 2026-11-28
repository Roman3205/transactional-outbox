import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OutboxInbox } from '@nestjs/outbox';
import { ShopPrismaService } from '@/database/shop/shop-prisma.service.js';

@Injectable()
export class InboxPruner {
  private readonly logger = new Logger(InboxPruner.name);

  constructor(
    private readonly inbox: OutboxInbox,
    private readonly prisma: ShopPrismaService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async prune() {
    await this.prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext('inbox-pruner')) AS locked`;
        if (!locked) return this.logger.debug('another instance is pruning, skipping');

        const removed = await this.inbox.prune('30d');
        this.logger.log(`pruned ${removed} inbox entries`);
      },
      { timeout: 10 * 60_000 }, // a big inbox takes longer than Prisma's default 5s
    );
  }
}
