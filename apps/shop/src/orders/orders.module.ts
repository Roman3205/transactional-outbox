import { Module } from '@nestjs/common';
import { InventoryModule } from '@shop/inventory/inventory.module.js';
import { PaymentsModule } from '@shop/payments/payments.module.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { OrderExpiryJob } from './order-expiry.job.js';

@Module({
  imports: [InventoryModule, PaymentsModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderExpiryJob],
  exports: [OrdersService],
})
export class OrdersModule {}
