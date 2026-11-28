import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { PostgresOutboxStore, fromPrisma } from '@nestjs/outbox/postgres';
import { AnalyticsPrismaModule } from '@/database/analytics/analytics-prisma.module.js';
import { AnalyticsPrismaService } from '@/database/analytics/analytics-prisma.service.js';
import { AnalyticsController } from './analytics.controller.js';
import { OrderStatsService } from './order-stats.service.js';
import { AnalyticsInboxPruner } from './analytics-inbox-pruner.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    AnalyticsPrismaModule,
    OutboxModule.forRoot({ relay: { enabled: false } }),
  ],
  controllers: [AnalyticsController],
  providers: [
    OrderStatsService,
    AnalyticsInboxPruner,
    {
      provide: PostgresOutboxStore,
      inject: [AnalyticsPrismaService, OutboxStorage],
      useFactory: (prisma: AnalyticsPrismaService, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          { executor: fromPrisma(prisma), migrate: process.env.NODE_ENV !== 'production' },
          storage,
        ),
    },
  ],
})
export class AnalyticsModule {}
