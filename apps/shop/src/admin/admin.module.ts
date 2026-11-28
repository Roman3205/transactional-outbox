import { Module } from '@nestjs/common';
import { OutboxAdminController } from './outbox-admin.controller.js';
import { AnalyticsAdminController } from './analytics-admin.controller.js';
import { OutboxMetrics } from './outbox-metrics.service.js';
import { InboxPruner } from './inbox-pruner.service.js';
import { AdminGuard } from '@shop/guards/admin.guard.js';

@Module({
  controllers: [OutboxAdminController, AnalyticsAdminController],
  providers: [OutboxMetrics, InboxPruner, AdminGuard],
})
export class AdminModule {}