import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OutboxEvents, type OutboxEvent } from '@nestjs/outbox';
import type { Subscription } from 'rxjs';

@Injectable()
export class OutboxMetrics implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxMetrics.name);
  private readonly counts: Record<OutboxEvent['type'], number> = {
    published: 0, 'retry-scheduled': 0, 'dead-lettered': 0, 'lease-lost': 0,
  };
  private lastPublishLagMs = 0;
  private sub?: Subscription;

  private readonly onDeadLetterChannel = (msg: unknown) => {
    // То же событие через diagnostics_channel, например для APM
    this.logger.warn(`[diag] dead-lettered ${(msg as OutboxEvent).message.id}`);
  };

  constructor(private readonly events: OutboxEvents) {}

  onModuleInit() {
    this.sub = this.events.events$.subscribe((event) => {
      try {
        this.counts[event.type]++;
        if (event.type === 'published') this.lastPublishLagMs = Date.now() - event.message.createdAt;
        if (event.type === 'dead-lettered') {
          const line = `dead-lettered ${event.message.topic} ${event.message.id} reason=${event.reason}`;
          // money stuck in a dead letter is an incident: in production this goes to the on-call alerting
          if (event.message.topic.startsWith('payment.')) this.logger.fatal(`[ALERT] ${line}`);
          else this.logger.error(line);
        }
      } catch (err) {
        this.logger.error(err); // ошибка подписчика не должна стать uncaught
      }
    });
    subscribe('nestjs:outbox:dead-lettered', this.onDeadLetterChannel);
  }

  onModuleDestroy() {
    this.sub?.unsubscribe();
    unsubscribe('nestjs:outbox:dead-lettered', this.onDeadLetterChannel);
  }

  snapshot() {
    return { ...this.counts, lastPublishLagMs: this.lastPublishLagMs };
  }
}