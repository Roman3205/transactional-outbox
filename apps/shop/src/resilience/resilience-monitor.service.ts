import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ResilienceEvents } from '@nestjs/resilience';

@Injectable()
export class ResilienceMonitor implements OnModuleInit {
  private readonly logger = new Logger('Resilience');
  readonly counters: Record<string, number> = {};

  constructor(private readonly events: ResilienceEvents) {}

  onModuleInit() {
    this.events.events$.subscribe((e) => {
      const key = `${e.policy}:${e.type}`;
      this.counters[key] = (this.counters[key] ?? 0) + 1;

      if (e.type === 'circuit-open') this.logger.error(`[ALERT] breaker ${e.policy} opened`);
      if (e.type === 'circuit-closed') this.logger.log(`breaker ${e.policy} closed`);
      if (e.type === 'bulkhead-rejected') this.logger.warn(`bulkhead ${e.policy} rejected: ${e.reason}`);
    });
  }
}