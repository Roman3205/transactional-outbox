import { execSync } from 'node:child_process';
import { config } from 'dotenv';
import pg from 'pg';

config({ quiet: true });

const withDb = (url: string, db: string) => Object.assign(new URL(url), { pathname: `/${db}` }).toString();
const SHOP_DB = 'shop_e2e';
const ANALYTICS_DB = 'analytics_e2e';

async function recreateDatabases(create: boolean) {
  const client = new pg.Client({ connectionString: withDb(process.env.DATABASE_URL!, 'postgres') });
  await client.connect();
  for (const db of [SHOP_DB, ANALYTICS_DB]) {
    await client.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    if (create) await client.query(`CREATE DATABASE ${db}`);
  }
  await client.end();
}

export async function setup() {
  const devShopUrl = process.env.DATABASE_URL!;
  await recreateDatabases(true);

  process.env.DATABASE_URL = withDb(devShopUrl, SHOP_DB);
  process.env.ANALYTICS_DATABASE_URL = withDb(process.env.ANALYTICS_DATABASE_URL!, ANALYTICS_DB);
  process.env.OUTBOX_RELAY = 'off';
  process.env.ADMIN_TOKEN = 'test-admin';

  execSync('npx prisma migrate deploy --config prisma/shop/prisma.config.ts', { stdio: 'pipe' });
  execSync('npx prisma migrate deploy --config prisma/analytics/prisma.config.ts', { stdio: 'pipe' });

  process.env.DATABASE_URL_DEV = devShopUrl; // for teardown
}

export async function teardown() {
  process.env.DATABASE_URL = process.env.DATABASE_URL_DEV;
  await recreateDatabases(false);
}
