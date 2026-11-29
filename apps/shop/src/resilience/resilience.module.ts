import { Module } from '@nestjs/common';
import { ResilienceModule } from '@nestjs/resilience';
import { resilienceOptions } from './presets.js';
import { ResilienceAdminController } from './resilience-admin.controller.js';
import { ResilienceMonitor } from './resilience-monitor.service.js';

@Module({
  imports: [ResilienceModule.forRoot(resilienceOptions)],
  providers: [ResilienceMonitor],
  controllers: [ResilienceAdminController],
})
export class AppResilienceModule {}