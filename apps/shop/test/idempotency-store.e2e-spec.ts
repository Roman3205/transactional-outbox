import { IdempotencyStorage } from '@nestjs/idempotency';
import { idempotencyStoreContract } from '@nestjs/idempotency/testing';
import type { ConfigService } from '@nestjs/config';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { PrismaIdempotencyStore } from '@shop/idempotency/prisma-idempotency.store.js';

describe('PrismaIdempotencyStore', () => {
  const config = { getOrThrow: () => process.env.DATABASE_URL } as unknown as ConfigService;
  const prisma = new ShopPrismaService(config);

  afterAll(() => prisma.$disconnect());

  // the store reads Date.now(): the expiry cases move only Date
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  const cases = idempotencyStoreContract(() => new PrismaIdempotencyStore(prisma, new IdempotencyStorage()), {
    advanceTime: (ms) => vi.setSystemTime(Date.now() + ms),
    concurrent: true,
  });

  for (const testCase of cases) it(testCase.name, testCase.run);

  describe('prune', () => {
    const store = () => new PrismaIdempotencyStore(prisma, new IdempotencyStorage());

    /** Inserts `expired` records that are already past their expiry and one live record. */
    const seed = async (expired: number) => {
      await prisma.$executeRawUnsafe('TRUNCATE idempotency_records');
      await prisma.$executeRaw`
        INSERT INTO idempotency_records (key_hash, owner, fingerprint, response, expires_at)
        SELECT 'expired-' || n, NULL, 'fp', '{}', ${Date.now() - 1000}::bigint FROM generate_series(1, ${expired}) AS n`;
      await prisma.$executeRaw`
        INSERT INTO idempotency_records (key_hash, owner, fingerprint, response, expires_at)
        VALUES ('live', NULL, 'fp', '{}', ${Date.now() + 60_000}::bigint)`;
    };
    const keys = async () => (await prisma.idempotencyRecord.findMany({ select: { keyHash: true } })).map((r) => r.keyHash);

    it('deletes expired records in batches and keeps live ones', async () => {
      await seed(250);

      expect(await store().prune(100)).toBe(250); // 3 batches: 100 + 100 + 50
      expect(await keys()).toEqual(['live']);
    });

    it('two instances pruning at once share the work: every record is deleted exactly once', async () => {
      await seed(500);

      const [first, second] = await Promise.all([store().prune(50), store().prune(50)]);

      expect(first + second).toBe(500);
      expect(await keys()).toEqual(['live']);
    });
  });
});
