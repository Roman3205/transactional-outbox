import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { ClientProxyTransport, NonRetryableMessageError, OutboxModule, type OutboxMessage } from '@nestjs/outbox';
import { ANALYTICS_QUEUE } from '@outbox/contracts';
import { ANALYTICS_TOPIC_SET, LOCAL_TOPICS } from '@shop/common/topics.js';

export const ANALYTICS_SERVICE = Symbol('ANALYTICS_SERVICE');

export const isBug = (error: unknown) =>
  error instanceof ReferenceError ||
  error instanceof SyntaxError ||
  error instanceof RangeError ||
  (error instanceof TypeError && error.cause === undefined);

const MINUTE = 60_000;

// money (payment.*): cap 30 min, ~3-4.5 h of retries before a dead letter
// everything else: cap 5 min, ~45-60 min

export const backoff = (attempt: number, message: OutboxMessage) => {
  const cap = message.topic.startsWith('payment.') ? 30 * MINUTE : 5 * MINUTE;
  const delay = Math.min(1000 * 2 ** (attempt - 1), cap);
  return delay / 2 + Math.random() * (delay / 2);
};

@Module({
  imports: [
    OutboxModule.forRootAsync({
      imports: [
        ClientsModule.registerAsync({
          isGlobal: true, // also used by the admin API to query analytics
          clients: [
            {
              name: ANALYTICS_SERVICE,
              inject: [ConfigService],
              // events go to analytics through RabbitMQ: a publish counts once the broker confirmed it
              useFactory: (config: ConfigService) => ({
                transport: Transport.RMQ,
                options: {
                  urls: [config.getOrThrow<string>('RABBITMQ_URL')],
                  queue: ANALYTICS_QUEUE,
                  queueOptions: { durable: true }, // the queue survives a broker restart
                  persistent: true, // messages are written to disk, not kept in memory only
                },
              }),
            },
          ],
        }),
      ],
      transports: { analytics: ClientProxyTransport(ANALYTICS_SERVICE) },
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        route: (message) => {
          if (ANALYTICS_TOPIC_SET.has(message.topic)) return 'analytics';
          if (LOCAL_TOPICS.has(message.topic)) return 'local';
          throw new NonRetryableMessageError(`No route for topic "${message.topic}"`);
        },
        relay: {
          enabled: config.get('OUTBOX_RELAY') !== 'off',
          pollInterval: '1s',
          batchSize: 100,
          lease: '30s',
          concurrency: 10,
          publishTimeout: '10s',
        },
        retry: {
          attempts: 20,
          backoff: (attempt, _error, message) => backoff(attempt, message),
          retryIf: (error) => !isBug(error),
        },
      }),
    }),
  ],
})
export class OutboxConfigModule {}
