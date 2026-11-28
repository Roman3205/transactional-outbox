import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ConfigModule } from '@nestjs/config';
import { ShopPrismaModule } from './database/shop/shop-prisma.module.js';
import { OutboxConfigModule } from './outbox/outbox-config.module.js';
import { OutboxStoreModule } from './outbox/outbox-store.module.js';
import { AdminModule } from './admin/admin.module.js';
import { AuditModule } from './audit/audit.module.js';
import { NotificationsModule } from './notification/notification.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { ProductsModule } from './products/products.module.js';
import { AppIdempotencyModule } from './idempotency/idempotency.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    ShopPrismaModule,
    OutboxConfigModule,
    OutboxStoreModule,
    AppIdempotencyModule,
    OrdersModule,
    ProductsModule,
    NotificationsModule,
    AuditModule,
    AdminModule,
  ],
})
export class AppModule {}
