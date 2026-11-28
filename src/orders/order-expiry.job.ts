import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrdersService } from './orders.service.js';

/** Releases the stock of orders that were not paid in time. Safe on every instance (SKIP LOCKED). */
@Injectable()
export class OrderExpiryJob {
  private readonly logger = new Logger(OrderExpiryJob.name);

  constructor(private readonly orders: OrdersService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async run() {
    try {
      const expired = await this.orders.expireUnpaid();
      if (expired > 0) this.logger.log(`expired ${expired} unpaid orders`);
    } catch (e) {
      this.logger.error('order expiry failed', e as Error);
    }
  }
}
