import { Controller, Get, Inject, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { ANALYTICS_PATTERNS } from '@outbox/contracts';
import type { RevenueReport } from '@outbox/contracts';
import { ANALYTICS_SERVICE } from '@shop/outbox/outbox-config.module.js';

@UseGuards(AdminGuard)
@Controller('admin/analytics')
export class AnalyticsAdminController {
  constructor(@Inject(ANALYTICS_SERVICE) private readonly analytics: ClientProxy) {}

  @Get('revenue')
  async revenue(): Promise<RevenueReport> {
    try {
      return await firstValueFrom(this.analytics.send<RevenueReport>(ANALYTICS_PATTERNS.revenue, {}).pipe(timeout(3000)));
    } catch {
      throw new ServiceUnavailableException('Analytics is not reachable');
    }
  }
}
