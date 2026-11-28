import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { Transport, type AsyncMicroserviceOptions } from '@nestjs/microservices';
import { AnalyticsModule } from './analytics.module.js';
import { ConfigService } from '@nestjs/config';

const app = await NestFactory.createMicroservice<AsyncMicroserviceOptions>(AnalyticsModule, {
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    transport: Transport.TCP,
    options: {
      host: config.get('ANALYTICS_BIND_HOST', '0.0.0.0'),
      port: Number(config.get('ANALYTICS_PORT', 4001)),
    },
  }),
});
app.enableShutdownHooks();
await app.listen();
