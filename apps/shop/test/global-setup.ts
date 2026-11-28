import { execSync } from 'node:child_process';
import { config } from 'dotenv';
import pg from 'pg';

/**
 * Runs once before the e2e tests: a fresh `shop_e2e` database on the server from .env, with every
 * migration applied. Tests never touch the dev data. The env set here reaches the test workers.
 */
config({ quiet: true });

const TEST_DB = 'shop_e2e';
const withDb = (url: string, db: string) => Object.assign(new URL(url), { pathname: `/${db}` }).toString();
const devUrl = process.env.DATABASE_URL!;

async function recreateDatabase(create: boolean) {
  const client = new pg.Client({ connectionString: withDb(devUrl, 'postgres') });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  if (create) await client.query(`CREATE DATABASE ${TEST_DB}`);
  await client.end();
}

export async function setup() {
  await recreateDatabase(true);

  process.env.DATABASE_URL = withDb(devUrl, TEST_DB);
  process.env.OUTBOX_RELAY = 'off'; // tests run the relay themselves: relay.runOnce()
  process.env.ADMIN_TOKEN = 'test-admin';

  execSync('npx prisma migrate deploy --config prisma/prisma.config.ts', { stdio: 'pipe' });
}

export async function teardown() {
  await recreateDatabase(false);
}
