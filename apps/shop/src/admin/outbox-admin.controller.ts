import { Controller, Delete, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { OutboxDeadLetters, OutboxRelay } from '@nestjs/outbox';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { OutboxMetrics } from './outbox-metrics.service.js';

@UseGuards(AdminGuard)
@Controller('admin/outbox')
export class OutboxAdminController {
  constructor(
    private readonly deadLetters: OutboxDeadLetters,
    private readonly relay: OutboxRelay,
    private readonly metrics: OutboxMetrics,
  ) {}

  @Get('dead-letters')
  list(@Query('topic') topic?: string, @Query('limit') limit = '50', @Query('offset') offset = '0') {
    return this.deadLetters.list({ topic, limit: Number(limit), offset: Number(offset) });
  }

  @Get('dead-letters/:id')
  async get(@Param('id') id: string) {
    const dl = await this.deadLetters.get(id);
    if (!dl) throw new NotFoundException();
    return dl;
  }

  @Post('dead-letters/:id/requeue')
  async requeue(@Param('id') id: string) {
    const moved = await this.deadLetters.requeue(id);
    this.relay.notify();
    return { moved };
  }

  @Post('dead-letters/requeue-topic/:topic')
  requeueTopic(@Param('topic') topic: string) {
    return this.deadLetters.requeue({ topic });
  }

  @Delete('dead-letters/:id')
  async purge(@Param('id') id: string) {
    return { deleted: await this.deadLetters.purge(id) };
  }

  @Get('stats')
  async stats() {
    // pending, ready, leased, deadLetters, oldestDueAt, lagMs, inFlight
    return { ...(await this.relay.stats()), counters: this.metrics.snapshot() };
  }
}