import { setTimeout as sleep } from 'node:timers/promises';
import { Controller, Logger } from '@nestjs/common';
import { Ctx, EventPattern, MessagePattern, Payload, RmqContext } from '@nestjs/microservices';
import type { OutboxEnvelope } from '@nestjs/outbox';
import { ANALYTICS_PATTERNS, ANALYTICS_TOPICS } from '@outbox/contracts';
import type { AnalyticsOrderEvent } from '@outbox/contracts';
import { OrderStatsService, type OrderEventType } from './order-stats.service.js';

/** Delay before a failed message goes back to the queue, so an outage is not retried in a tight loop. */
const RETRY_DELAY_MS = 1000;

@Controller()
export class AnalyticsController {
  private readonly logger = new Logger(AnalyticsController.name);

  constructor(private readonly stats: OrderStatsService) {}

  @EventPattern<string>(ANALYTICS_TOPICS.placed)
  placed(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>, @Ctx() ctx: RmqContext) {
    return this.handle(envelope, 'placed', ctx);
  }

  @EventPattern<string>(ANALYTICS_TOPICS.paid)
  paid(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>, @Ctx() ctx: RmqContext) {
    return this.handle(envelope, 'paid', ctx);
  }

  @EventPattern<string>(ANALYTICS_TOPICS.cancelled)
  cancelled(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>, @Ctx() ctx: RmqContext) {
    return this.handle(envelope, 'cancelled', ctx);
  }

  @EventPattern<string>(ANALYTICS_TOPICS.refunded)
  refunded(@Payload() envelope: OutboxEnvelope<AnalyticsOrderEvent>, @Ctx() ctx: RmqContext) {
    return this.handle(envelope, 'refunded', ctx);
  }

  @MessagePattern(ANALYTICS_PATTERNS.revenue)
  async revenue(@Ctx() ctx: RmqContext) {
    const report = await this.stats.revenue();
    ctx.getChannelRef().ack(ctx.getMessage()); // options noAck:false applies to requests too
    return report;
  }

  private async handle(envelope: OutboxEnvelope<AnalyticsOrderEvent>, event: OrderEventType, ctx: RmqContext) {
    const channel = ctx.getChannelRef();
    const message = ctx.getMessage();

    if (envelope.payload?.v !== 1) {
      this.logger.error(`unsupported payload version ${String(envelope.payload?.v)} in ${envelope.topic} ${envelope.id}`);
      channel.nack(message, false, false);
      return;
    }

    try {
      await this.stats.record(envelope, event);
      channel.ack(message);
    } catch (error) {
      this.logger.error(`failed to record ${envelope.topic} ${envelope.id}, will retry`, error as Error);
      await sleep(RETRY_DELAY_MS);
      channel.nack(message, false, true);
    }
  }
}
