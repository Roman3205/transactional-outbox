import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  IdempotencyStorage,
  type IdempotencyAcquireResult,
  type IdempotencyStore,
  type IdempotencyStoredPayload,
} from '@nestjs/idempotency';
import { ShopPrismaService } from '@/database/shop/shop-prisma.service.js';

type Row = { owner: string | null; fingerprint: string; response: string | null };

const hash = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');

@Injectable()
export class PrismaIdempotencyStore implements IdempotencyStore {
  private readonly logger = new Logger(PrismaIdempotencyStore.name);

  constructor(
    private readonly prisma: ShopPrismaService,
    storage: IdempotencyStorage,
  ) {
    storage.registerSource(this);
  }

  async acquire(key: string, owner: string, fingerprint: string, lockTtl: number): Promise<IdempotencyAcquireResult> {
    for (let round = 0; round < 3; round++) {
      const now = Date.now();
      const won = await this.prisma.$queryRaw<unknown[]>`
        INSERT INTO idempotency_records AS r (key_hash, owner, fingerprint, response, expires_at)
        VALUES (${hash(key)}, ${owner}, ${fingerprint}, NULL, ${now + lockTtl}::bigint)
        ON CONFLICT (key_hash) DO UPDATE
           SET owner = EXCLUDED.owner, fingerprint = EXCLUDED.fingerprint,
               response = NULL, expires_at = EXCLUDED.expires_at
         WHERE r.expires_at <= ${now}::bigint
        RETURNING 1`;
      if (won.length === 1) return { state: 'acquired' };

      const [row] = await this.prisma.$queryRaw<Row[]>`
        SELECT owner, fingerprint, response FROM idempotency_records
         WHERE key_hash = ${hash(key)} AND expires_at > ${now}::bigint`;
      if (!row) continue;
      return row.owner !== null
        ? { state: 'in-flight', fingerprint: row.fingerprint }
        : { state: 'completed', fingerprint: row.fingerprint, response: JSON.parse(row.response!) as IdempotencyStoredPayload };
    }
    throw new Error(`Could not acquire idempotency key ${key}`);
  }

  async complete(key: string, owner: string, response: IdempotencyStoredPayload, ttl: number): Promise<boolean> {
    const now = Date.now();
    const updated = await this.prisma.$executeRaw`
      UPDATE idempotency_records
         SET owner = NULL, response = ${JSON.stringify(response)}, expires_at = ${now + ttl}::bigint
       WHERE key_hash = ${hash(key)} AND owner = ${owner} AND expires_at > ${now}::bigint`;
    return updated === 1;
  }

  async release(key: string, owner: string): Promise<boolean> {
    const deleted = await this.prisma.$executeRaw`
      DELETE FROM idempotency_records
       WHERE key_hash = ${hash(key)} AND owner = ${owner} AND expires_at > ${Date.now()}::bigint`;
    return deleted === 1;
  }

  async extend(key: string, owner: string, lockTtl: number): Promise<boolean> {
    const now = Date.now();
    const updated = await this.prisma.$executeRaw`
      UPDATE idempotency_records SET expires_at = ${now + lockTtl}::bigint
       WHERE key_hash = ${hash(key)} AND owner = ${owner} AND expires_at > ${now}::bigint`;
    return updated === 1;
  }

  @Cron(CronExpression.EVERY_HOUR)
  async prune(batchSize = 1000) {
    const now = Date.now();
    let removed = 0;
    try {
      for (;;) {
        const deleted = await this.prisma.$executeRaw`
          DELETE FROM idempotency_records
           WHERE key_hash IN (
             SELECT key_hash FROM idempotency_records
              WHERE expires_at <= ${now}::bigint
              LIMIT ${batchSize}
                FOR UPDATE SKIP LOCKED)`;
        removed += deleted;
        if (deleted < batchSize) break; // the last (partial) batch
      }
      if (removed > 0) this.logger.log(`pruned ${removed} expired idempotency records`);
    } catch (e) {
      this.logger.error('idempotency prune failed', e as Error);
    }
    return removed;
  }
}
