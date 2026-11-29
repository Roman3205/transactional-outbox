import { Injectable, NotFoundException } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { ProductRestocked } from '@shop/orders/order.events.js';

type ProductRow = { id: string; name: string; price: number; inStock: number; reserved: number };

const view = (p: ProductRow) => ({ ...p, available: p.inStock - p.reserved });

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: ShopPrismaService, private readonly events: EventBus) {}

  async list() {
    const products = await this.prisma.product.findMany({ orderBy: { id: 'asc' } });
    return products.map(view);
  }

  async get(id: string) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException();
    return view(product);
  }

  async restock(id: string, quantity: number) {
    return this.prisma.transaction(async (tx) => {
      const [product] = await tx.$queryRaw<ProductRow[]>`
        UPDATE products SET in_stock = in_stock + ${quantity}
        WHERE id = ${id}
        RETURNING id, name, price, in_stock AS "inStock", reserved`;
      
      if (!product) throw new NotFoundException();
      await this.events.publish(new ProductRestocked(id, product.inStock - product.reserved), { transaction: tx });
      return view(product);
    });
  }
}
