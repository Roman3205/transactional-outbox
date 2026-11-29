import { NonRetryableMessageError } from '@nestjs/outbox';
import type { ResilienceModuleOptions } from '@nestjs/resilience';
import { DB_POOL_MAX } from '@shop/database/shop-prisma.service.js';

/** POST /orders: half of the DB pool runs, the rest waits. The queue drains ~450 orders/s, so 300 waiting clear in < 1s */
export const ORDERS_WRITE_BULKHEAD = { maxConcurrent: DB_POOL_MAX / 2, maxQueue: 300, queueTimeout: '2s' } as const;

export const resilienceOptions: ResilienceModuleOptions = {
  defaults: {
    timeout: '5s',
    circuitBreaker: { failureRateThreshold: 50, minimumCalls: 10, openDuration: '30s' },
  },
  presets: {
    reads: {
      timeout: '2s',
      retry: { attempts: 2, backoff: { delay: '100ms', jitter: 'full' } },
    },

    'orders-write': {
      bulkhead: ORDERS_WRITE_BULKHEAD,
    },

    payments: {
      retry: false,
      timeout: '8s',
      circuitBreaker: { openDuration: '1m' },
      outboundRateLimit: { limit: 80, interval: '1s', maxWait: '2s' },
    },

    mail: {
      retry: false,
      timeout: '5s',
      circuitBreaker: { recordIf: (error) => !(error instanceof NonRetryableMessageError) },
    },

    analytics: {
      timeout: '2s',
      retry: { attempts: 2, backoff: { delay: '200ms' } },
      circuitBreaker: { minimumCalls: 5, openDuration: '15s' },
    },
  },
};
