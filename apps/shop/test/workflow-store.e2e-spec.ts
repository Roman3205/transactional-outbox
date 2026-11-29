import { ConfigService } from '@nestjs/config';
import { workflowStoreContract } from '@nestjs/workflows/testing';
import { PostgresWorkflowStore, fromPrisma } from '@nestjs/workflows/postgres';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';

// The engine's own test suite, run against our database: claims, leases, signals, races
const prisma = new ShopPrismaService(new ConfigService());
const SCHEMA = 'wf_contract';

describe('PostgresWorkflowStore contract', () => {
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await prisma.$disconnect();
  });

  const cases = workflowStoreContract(
    async () => {
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`); // every case starts on empty tables
      const store = new PostgresWorkflowStore({ executor: fromPrisma(prisma), schema: SCHEMA });
      await store.migrate();
      return store;
    },
    { concurrent: true, transaction: (work) => prisma.$transaction((tx) => work(tx)) },
  );

  for (const c of cases) it(c.name, () => c.run());
});
