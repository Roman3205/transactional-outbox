import { Controller, Logger } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import type { OutboxEnvelope } from '@nestjs/outbox';
import { KeyedQueue } from '@/common/utils/keyed-queue.js';
import { TOPICS } from '@/common/topics.js';
import type { AnalyticsOrderEvent } from '@/common/order.types.js';
import { OrderStatsService, type OrderEventType } from './order-stats.service.js';

@Controller()
export class AnalyticsController {
  private readonly logger = new Logger(AnalyticsController.name);
  private readonly queue = new KeyedQueue();

  constructor(private readonly stats: OrderStatsService) {}

  @EventPattern(TOPICS.analyticsPlaced)
  placed(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'placed');
  }

  @EventPattern(TOPICS.analyticsPaid)
  paid(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'paid');
  }

  @EventPattern(TOPICS.analyticsCancelled)
  cancelled(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'cancelled');
  }

  @EventPattern(TOPICS.analyticsRefunded)
  refunded(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'refunded');
  }

  @MessagePattern('analytics.revenue')
  revenue() {
    return this.stats.revenue();
  }

  private handle(envelope: OutboxEnvelope<AnalyticsOrderEvent>, event: OrderEventType) {
    if (envelope.payload?.v !== 1) {
      this.logger.error(`unsupported payload version ${String(envelope.payload?.v)} in ${envelope.topic} ${envelope.id}`);
      return;
    }
    return this.queue.run(envelope.key, () => this.stats.record(envelope, event));
  }
}
