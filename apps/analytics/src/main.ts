import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Transport, type AsyncMicroserviceOptions } from '@nestjs/microservices';
import { ANALYTICS_QUEUE } from '@outbox/contracts';
import { AnalyticsModule } from './analytics.module.js';

const app = await NestFactory.createMicroservice<AsyncMicroserviceOptions>(AnalyticsModule, {
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    transport: Transport.RMQ,
    options: {
      urls: [config.getOrThrow<string>('RABBITMQ_URL')],
      queue: ANALYTICS_QUEUE,
      queueOptions: { durable: true }, // must match the shop's client options
      noAck: false, // the handler acks after the event is stored; a crash before that = redelivery
      prefetchCount: 1, // one message at a time: events of an order are applied in the order they were sent
    },
  }),
});
app.enableShutdownHooks();
await app.listen();
