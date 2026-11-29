import { Module } from '@nestjs/common';
import { InventoryModule } from '@shop/inventory/inventory.module.js';
import { PaymentsModule } from '@shop/payments/payments.module.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { NotificationsModule } from '@shop/notification/notification.module.js';
import { OrderTransitions } from './order-transitions.service.js';
import { OrderFulfilment } from './order-fulfilment.workflow.js';
import { OrderPayment } from './order-payment.workflow.js';
import { BackInStock } from './back-in-stock.workflow.js';
import { MonthlyOrdersReport } from './monthly-report.workflow.js';

@Module({
  imports: [InventoryModule, PaymentsModule, NotificationsModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderTransitions, OrderFulfilment, OrderPayment, BackInStock, MonthlyOrdersReport]
})
export class OrdersModule {}
