import { Module } from '@nestjs/common';
import { OutboxStorage } from '@nestjs/outbox';
import { PostgresOutboxStore, fromPrisma } from '@nestjs/outbox/postgres';
import { ShopPrismaService } from '@/database/shop/shop-prisma.service.js';

@Module({
  providers: [
    {
      provide: PostgresOutboxStore,
      inject: [ShopPrismaService, OutboxStorage],
      useFactory: (prisma: ShopPrismaService, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          {
            executor: fromPrisma(prisma, { maxWait: '10s', timeout: '1m' }),
            schema: 'nest_outbox',
            migrate: process.env.NODE_ENV !== 'production',
          },
          storage,
        ),
    },
  ],
})
export class OutboxStoreModule {}