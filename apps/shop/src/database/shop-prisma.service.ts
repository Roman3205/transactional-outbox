import { Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@shop-generated/prisma/client.js';

// deadlock_detected / serialization_failure
const RETRYABLE_SQLSTATE = /\b(40P01|40001)\b/;

const isRetryable = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError &&
  (e.code === 'P2034' || (e.code === 'P2010' && RETRYABLE_SQLSTATE.test(e.message)));

@Injectable()
export class ShopPrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  constructor(config: ConfigService) {
    super({
      adapter: new PrismaPg({
        connectionString: config.getOrThrow<string>('DATABASE_URL'),
        options: '-c TimeZone=UTC',
        max: 30 // shared between relay and workflow worker
      }),
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  // relay stops during onModuleDestroy and awaits in-flight reqs
  async onApplicationShutdown() {
    await this.$disconnect();
  }

  async transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, attempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.$transaction(work);
      } catch (e) {
        if (attempt >= attempts || !isRetryable(e)) throw e;
        await new Promise((r) => setTimeout(r, 30 * attempt + Math.random() * 50)); // spread the retries
      }
    }
  }
}
