import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AesGcmPayloadCodec, WorkflowStorage, WorkflowsModule } from '@nestjs/workflows';
import { WorkflowsCqrsModule } from '@nestjs/workflows/cqrs';
import { PostgresWorkflowStore, fromPrisma } from '@nestjs/workflows/postgres';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { WorkflowsMaintenance } from './workflows-maintenance.service.js';
import { WorkflowsAdminController } from './workflows-admin.controller.js';

@Module({
  imports: [
    WorkflowsCqrsModule,
    WorkflowsModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        worker: { shutdownTimeout: '20s' },
        retry: { attempts: 5, backoff: { delay: '1s', maxDelay: '5m', jitter: 'full' } },
        codec: new AesGcmPayloadCodec({
          keys: Object.fromEntries(config.getOrThrow<string>('WORKFLOWS_KEYS').split(',').map((p) => p.split(':'))),
          current: config.getOrThrow('WORKFLOWS_KEY_CURRENT'),
        }),
      }),
    }),
  ],
  providers: [
    {
      provide: PostgresWorkflowStore,
      inject: [ShopPrismaService, WorkflowStorage],
      useFactory: (prisma: ShopPrismaService, storage: WorkflowStorage) =>
        new PostgresWorkflowStore(
          { executor: fromPrisma(prisma), schema: 'nest_workflows', migrate: process.env.NODE_ENV !== 'production' },
          storage,
        ),
    },
    WorkflowsMaintenance,
  ],
  controllers: [WorkflowsAdminController],
})
export class AppWorkflowsModule {}