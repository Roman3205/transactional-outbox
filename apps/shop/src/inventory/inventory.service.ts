import { Injectable } from '@nestjs/common';
import type { Prisma } from '@shop-generated/prisma/client.js';
import type { OrderItem, UnavailableLine } from '@shop/common/order.types.js';

type Tx = Prisma.TransactionClient;
type Line = { productId: string; quantity: number };

@Injectable()
export class InventoryService {
  async reserve(tx: Tx, lines: Line[]) {
    // deadlock prevention
    await tx.$queryRaw`
      SELECT id FROM products WHERE id = ANY(${lines.map((l) => l.productId)}::text[]) ORDER BY id FOR UPDATE`;
    return tx.$queryRaw<OrderItem[]>`
      UPDATE products p
         SET reserved = p.reserved + r.quantity
        FROM jsonb_to_recordset(${JSON.stringify(lines)}::jsonb) AS r("productId" text, quantity int)
       WHERE p.id = r."productId" AND p.in_stock - p.reserved >= r.quantity
      RETURNING r."productId", r.quantity, p.price`;
  }

  async describeUnavailable(tx: Tx, lines: Line[]): Promise<UnavailableLine[]> {
    if (lines.length === 0) return []; // everything was reserved: no query

    const products = await tx.product.findMany({
      where: { id: { in: lines.map((l) => l.productId) } },
      select: { id: true, inStock: true, reserved: true },
    });
    const byId = new Map(products.map((p) => [p.id, p]));

    return lines.map((line) => {
      const product = byId.get(line.productId);
      return product
        ? { ...line, reason: 'out_of_stock', available: product.inStock - product.reserved }
        : { ...line, reason: 'unknown_product' };
    });
  }

  async release(tx: Tx, orderIds: string[]) {
    await this.lockProductsOf(tx, orderIds);
    return tx.$executeRaw`
      UPDATE products p
         SET reserved = p.reserved - x.quantity
        FROM (SELECT product_id, SUM(quantity)::int AS quantity
                FROM order_items
               WHERE order_id = ANY(${orderIds}::text[])
               GROUP BY product_id) x
       WHERE p.id = x.product_id`;
  }

  async writeOff(tx: Tx, orderId: string) {
    await this.lockProductsOf(tx, [orderId]);
    return tx.$executeRaw`
      UPDATE products p
         SET in_stock = p.in_stock - i.quantity,
             reserved = p.reserved - i.quantity
        FROM order_items i
       WHERE i.order_id = ${orderId} AND p.id = i.product_id`;
  }

  /** Locks the products of these orders, in id order. */
  private lockProductsOf(tx: Tx, orderIds: string[]) {
    return tx.$queryRaw`
      SELECT id FROM products
       WHERE id IN (SELECT product_id FROM order_items WHERE order_id = ANY(${orderIds}::text[]))
       ORDER BY id FOR UPDATE`;
  }
}
