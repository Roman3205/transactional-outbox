import { Controller, Get, Inject, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { ANALYTICS_PATTERNS } from '@repo/contracts';
import type { RevenueReport } from '@repo/contracts';
import { ANALYTICS_SERVICE } from '@shop/outbox/outbox-config.module.js';
import { CircuitOpenError, Fallback, Resilience, ResilienceTimeoutError } from '@nestjs/resilience';

@UseGuards(AdminGuard)
@Controller('admin/analytics')
export class AnalyticsAdminController {
  private last?: { report: RevenueReport; at: string };

  constructor(@Inject(ANALYTICS_SERVICE) private readonly analytics: ClientProxy) {}

  @Get('revenue')
  @Resilience('analytics')
  @Fallback('lastKnownRevenue', {
    handleIf: (e) => e instanceof CircuitOpenError || e instanceof ResilienceTimeoutError,
  })
  async revenue(): Promise<RevenueReport> {
    try {
      const report = await firstValueFrom(this.analytics.send<RevenueReport>(ANALYTICS_PATTERNS.revenue, {}));
      this.last = { report, at: new Date().toISOString() };
      return report
    } catch {
      throw new ServiceUnavailableException('Analytics is not reachable');
    }
  }

  lastKnownRevenue(error: unknown) {
    if (!this.last) throw error;
    return { ...this.last.report, stale: true, asOf: this.last.at };
  }
}
