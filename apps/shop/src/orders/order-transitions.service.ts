import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { Outbox } from '@nestjs/outbox';
import type { OrderStatus, Prisma } from '@shop-generated/prisma/client.js';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { InventoryService } from '@shop/inventory/inventory.service.js';
import { TOPICS } from '@shop/common/topics.js';
import { analyticsEvent, refundRequest } from './order-messages.js';
import { OrderDelivered, OrderPaid, OrderShipped } from './order.events.js';

type Tx = Prisma.TransactionClient;
type Row = { id: string; status: OrderStatus; total: number };

@Injectable()
export class OrderTransitions {
  constructor(
    private readonly prisma: ShopPrismaService,
    private readonly outbox: Outbox<Tx>,
    private readonly inventory: InventoryService,
    private readonly events: EventBus,
  ) {}

  info(id: string) {
    return this.prisma.order.findUnique({ where: { id }, select: { status: true, total: true } });
  }

  // placed → paid;
  markPaid(id: string, paymentId: string) {
    return this.locked(id, async (tx, o) => {
      if (o.status === 'placed') {
        await tx.order.update({ where: { id }, data: { status: 'paid' } });
        await this.outbox.add(tx, analyticsEvent(TOPICS.analyticsPaid, id, o.total));
        await this.events.publish(new OrderPaid(id, paymentId), { transaction: tx });
      }
      return o.status !== 'cancelled';
    });
  }

  // ttl expired
  expire(id: string) {
    return this.locked(id, async (tx, o) => {
      if (o.status === 'placed') await this.cancelInTx(tx, o, 'expired');
      return o.status !== 'paid';
    });
  }

  cancel(id: string, reason: string) {
    return this.locked(id, async (tx, o) => {
      if (o.status === 'placed' || o.status === 'paid') await this.cancelInTx(tx, o, reason);
    });
  }

  ship(id: string) {
    return this.advance(id, 'paid', 'shipped', new OrderShipped(id), (tx) => this.inventory.writeOff(tx, id));
  }

  deliver(id: string) {
    return this.advance(id, 'shipped', 'delivered', new OrderDelivered(id));
  }

  private advance(id: string, from: OrderStatus, to: OrderStatus, event: object, extra?: (tx: Tx) => Promise<unknown>) {
    return this.locked(id, async (tx, o) => {
      if (o.status !== from) throw new ConflictException(`Order is ${o.status}`);
      await extra?.(tx);
      await this.events.publish(event, { transaction: tx });
      return tx.order.update({ where: { id }, data: { status: to } });
    });
  }

  private async cancelInTx(tx: Tx, o: Row, reason: string) {
    await tx.order.update({ where: { id: o.id }, data: { status: 'cancelled', cancelReason: reason } });
    await this.inventory.release(tx, [o.id]);
    await this.outbox.add(tx, [
      analyticsEvent(TOPICS.analyticsCancelled, o.id, o.total),
      ...(o.status === 'paid' ? [refundRequest(o.id, o.total), analyticsEvent(TOPICS.analyticsRefunded, o.id, o.total)] : []),
    ]);
  }

  private async locked<T>(id: string, work: (tx: Tx, o: Row) => Promise<T>): Promise<T> {
    const result = await this.prisma.transaction(async (tx) => {
      const [o] = await tx.$queryRaw<Row[]>`SELECT id, status, total FROM orders WHERE id = ${id} FOR UPDATE`;
      if (!o) throw new NotFoundException();
      return work(tx, o);
    });
    this.outbox.notify();
    return result;
  }
}