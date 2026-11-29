import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const products = [
  // food
  { id: 'salmon-kibble-2kg', name: 'Salmon kibble 2kg', price: 2499, inStock: 40 },
  { id: 'chicken-kibble-5kg', name: 'Chicken kibble 5kg', price: 4599, inStock: 25 },
  { id: 'tuna-pate-12x85g', name: 'Tuna pâté 12×85g', price: 1299, inStock: 60 },
  { id: 'kitten-milk-200ml', name: 'Kitten milk 200ml', price: 399, inStock: 3 }, // runs out fast
  { id: 'freeze-dried-treats', name: 'Freeze-dried chicken treats', price: 899, inStock: 0 }, // out of stock: back-in-stock demo
  // litter and care
  { id: 'clumping-litter-10l', name: 'Clumping litter 10L', price: 1599, inStock: 1 }, // the last unit: race demo
  { id: 'silica-litter-5l', name: 'Silica litter 5L', price: 1899, inStock: 15 },
  { id: 'litter-box-hooded', name: 'Hooded litter box', price: 3499, inStock: 8 },
  { id: 'grooming-brush', name: 'Grooming brush', price: 1199, inStock: 20 },
  { id: 'nail-clipper', name: 'Nail clipper', price: 699, inStock: 0 },
  // toys and furniture
  { id: 'mouse-toy', name: 'Mouse toy', price: 300, inStock: 100 },
  { id: 'feather-wand', name: 'Feather wand', price: 799, inStock: 35 },
  { id: 'laser-pointer', name: 'Laser pointer', price: 1499, inStock: 12 },
  { id: 'scratching-post', name: 'Scratching post 80cm', price: 3999, inStock: 6 },
  { id: 'cat-tower-xl', name: 'Cat tower XL', price: 150_000, inStock: 2 }, // over 1000.00: the payment stub declines it (402)
  // bowls and transport
  { id: 'steel-bowl', name: 'Steel bowl', price: 900, inStock: 30 },
  { id: 'water-fountain', name: 'Water fountain 2L', price: 4999, inStock: 4 },
  { id: 'travel-carrier', name: 'Travel carrier', price: 5999, inStock: 5 },
];

for (const p of products) {
  await prisma.product.upsert({ where: { id: p.id }, update: p, create: p });
}

// order history
const affordable = products.filter((p) => p.price < 100_000);
const HOUR = 60 * 60 * 1000;

for (let n = 1; n <= 40; n++) {
  // 1–3 different products, 1–3 units each
  const items = Array.from({ length: 1 + (n % 3) }, (_, k) => {
    const p = affordable[(n + k * 5) % affordable.length];
    return { productId: p.id, quantity: 1 + ((n + k) % 3), price: p.price };
  });
  const id = `seed-order-${String(n).padStart(3, '0')}`;
  const cancelled = n % 4 === 0;

  await prisma.order.upsert({
    where: { id },
    update: {},
    create: {
      id,
      status: cancelled ? 'cancelled' : 'delivered',
      cancelReason: cancelled ? (n % 8 === 0 ? 'expired' : 'manual') : null,
      total: items.reduce((sum, i) => sum + i.price * i.quantity, 0),
      createdAt: new Date(Date.now() - n * 36 * HOUR),
      items: { createMany: { data: items } },
    },
  });
}

const [productCount, orderCount] = await Promise.all([prisma.product.count(), prisma.order.count()]);
console.log(`seeded: ${productCount} products, ${orderCount} orders`);
await prisma.$disconnect();
