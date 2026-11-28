import { Controller, Get, Inject, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { AdminGuard } from '@/guards/admin.guard.js';
import { ANALYTICS_SERVICE } from '@/outbox/outbox-config.module.js';

export interface RevenueReport {
  placedOrders: number;
  paid: number;
  refunded: number;
  revenue: number;
}

@UseGuards(AdminGuard)
@Controller('admin/analytics')
export class AnalyticsAdminController {
  constructor(@Inject(ANALYTICS_SERVICE) private readonly analytics: ClientProxy) {}

  @Get('revenue')
  async revenue(): Promise<RevenueReport> {
    try {
      return await firstValueFrom(this.analytics.send<RevenueReport>('analytics.revenue', {}).pipe(timeout(3000)));
    } catch {
      throw new ServiceUnavailableException('Analytics is not reachable');
    }
  }
}
