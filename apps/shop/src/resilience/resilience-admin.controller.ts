import { Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ResilienceService } from '@nestjs/resilience';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { ResilienceMonitor } from './resilience-monitor.service.js';

@UseGuards(AdminGuard)
@Controller('admin/resilience')
export class ResilienceAdminController {
  constructor(private readonly resilience: ResilienceService, private readonly monitor: ResilienceMonitor) {}

  @Get()
  status() {
    return {
      breakers: this.resilience.circuitBreakers().map((b) => ({ name: b.name, state: b.state, ...b.stats })),
      bulkheads: this.resilience.bulkheads().map((b) => ({ name: b.name, active: b.active, queued: b.queued })),
      counters: this.monitor.counters,
    };
  }

  @Post('breakers/:name/trip')
  trip(@Param('name') name: string) {
    this.resilience.circuitBreaker(name).trip();
  }

  @Post('breakers/:name/reset')
  reset(@Param('name') name: string) {
    this.resilience.circuitBreaker(name).reset();
  }
}