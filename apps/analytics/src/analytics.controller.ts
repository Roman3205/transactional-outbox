import { Controller, Logger } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import type { OutboxEnvelope } from '@nestjs/outbox';
import { ANALYTICS_PATTERNS, ANALYTICS_TOPICS } from '@outbox/contracts';
import type { AnalyticsOrderEvent } from '@outbox/contracts';
import { KeyedQueue } from '@analytics/utils/keyed-queue.js';
import { OrderStatsService, type OrderEventType } from './order-stats.service.js';

@Controller()
export class AnalyticsController {
  private readonly logger = new Logger(AnalyticsController.name);
  private readonly queue = new KeyedQueue();

  constructor(private readonly stats: OrderStatsService) {}

  @EventPattern(ANALYTICS_TOPICS.placed)
  placed(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'placed');
  }

  @EventPattern(ANALYTICS_TOPICS.paid)
  paid(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'paid');
  }

  @EventPattern(ANALYTICS_TOPICS.cancelled)
  cancelled(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'cancelled');
  }

  @EventPattern(ANALYTICS_TOPICS.refunded)
  refunded(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>) {
    return this.handle(envelope, 'refunded');
  }

  @MessagePattern(ANALYTICS_PATTERNS.revenue)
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
