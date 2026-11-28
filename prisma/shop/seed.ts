import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const products = [
  { id: 'salmon-kibble-2kg', name: 'Salmon kibble 2kg', price: 2499, inStock: 10 },
  { id: 'clumping-litter-10l', name: 'Clumping litter 10L', price: 1599, inStock: 1 },
];

for (const p of products) {
  await prisma.product.upsert({ where: { id: p.id }, update: p, create: p });
}
await prisma.$disconnect();