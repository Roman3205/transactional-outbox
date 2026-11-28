import { NestFactory } from '@nestjs/core';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { AnalyticsModule } from './analytics.module.js';

export async function bootstrapAnalytics() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AnalyticsModule, {
    transport: Transport.TCP,
    options: {
      host: process.env.ANALYTICS_BIND_HOST ?? '0.0.0.0',
      port: Number(process.env.ANALYTICS_PORT ?? 4001),
    },
  });
  app.enableShutdownHooks();
  await app.listen();
  return app;
}
