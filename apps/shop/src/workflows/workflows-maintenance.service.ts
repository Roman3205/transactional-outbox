import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { WorkflowClient, WorkflowEvents } from '@nestjs/workflows';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';

@Injectable()
export class WorkflowsMaintenance implements OnModuleInit {
  private readonly logger = new Logger(WorkflowsMaintenance.name);
  readonly stats: Record<string, number> = {};

  constructor(private readonly wf: WorkflowClient, private readonly events: WorkflowEvents, private readonly prisma: ShopPrismaService) {}

  onModuleInit() {
    this.events.events$.subscribe((e) => {
      this.stats[e.type] = (this.stats[e.type] ?? 0) + 1;
      if (e.type === 'workflow-compensation-failed') this.logger.error(`WARNING ${e.id}: cancel failed`);
      if (e.type === 'journal-large') this.logger.warn(`${e.id}: Large journal`);
    });
  }

  @Cron('30 3 * * *')
  purge() {
    return this.prisma.$transaction(async (tx) => {
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('workflows-purge')) AS locked`;
      if (locked) await this.wf.purge({ olderThan: '30d' });
    }, { timeout: 600_000 });
  }
}