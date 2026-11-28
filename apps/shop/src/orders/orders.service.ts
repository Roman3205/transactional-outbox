import { randomUUID } from 'node:crypto';
import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Outbox, type NewOutboxMessage } from '@nestjs/outbox';
import type { OrderStatus, Prisma } from '@shop-generated/prisma/client.js';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { InventoryService } from '@shop/inventory/inventory.service.js';
import { PaymentGateway } from '@shop/payments/payment-gateway.service.js';
import { TOPICS } from '@shop/common/topics.js';
import type { OrderSnapshot, ReviewRequestPayload } from '@shop/common/order.types.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { analyticsEvent, refundRequest } from './order-messages.js';

type Tx = Prisma.TransactionClient;

// How many expired orders one run of the TTL job cancels
const EXPIRE_BATCH = 100;

@Injectable()
export class OrdersService {
  private readonly reservationTtlMinutes: number;

  constructor(
    private readonly prisma: ShopPrismaService,
    private readonly outbox: Outbox<Tx>,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentGateway,
    config: ConfigService,
  ) {
    this.reservationTtlMinutes = Number(config.get('RESERVATION_TTL_MINUTES', 10));
  }

  async getOrder(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, quantity: true, price: true } } },
    });
    if (!order) throw new NotFoundException();
    return order;
  }

  placeOrder(dto: CreateOrderDto) {
    return this.withOutbox(async (tx) => {
      const items = await this.inventory.reserve(tx, dto.items);

      const reserved = new Set(items.map((i) => i.productId));
      const unavailable = await this.inventory.describeUnavailable(
        tx,
        dto.items.filter((i) => !reserved.has(i.productId)),
      );
      if (items.length === 0) throw new ConflictException({ message: 'Products are unavailable', unavailable });

      const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
      const order = await tx.order.create({
        data: { id: randomUUID(), total, items: { createMany: { data: items } } },
      });

      const snapshot: OrderSnapshot = { v: 1, orderId: order.id, items, total, unavailable };
      await this.outbox.add<unknown>(tx, [
        { topic: TOPICS.orderPlaced, payload: snapshot }, // email + audit
        analyticsEvent(TOPICS.analyticsPlaced, order.id, total),
      ]);

      return { ...order, items, unavailable };
    });
  }

  // in demo mode pay charges OUTSIDE the transaction
  async payOrder(id: string) {
    const order = await this.prisma.order.findUnique({ where: { id }, select: { status: true, total: true } });
    if (!order) throw new NotFoundException();
    if (order.status !== 'placed') throw new ConflictException(`Order is ${order.status}`);

    const payment = await this.payments.charge({ idempotencyKey: `order:${id}`, amount: order.total });
    // declined: the order stays `placed`, the client may retry until the reservation expires
    if (!payment.ok) {
      throw new HttpException({ message: 'Payment declined', reason: payment.reason }, HttpStatus.PAYMENT_REQUIRED);
    }

    const paid = await this.withOutbox(async (tx) => {
      const status = await this.lockStatus(tx, id);
      if (status === 'cancelled') {
        // cancelled or expired while we were charging: give the money back (analytics never saw it as paid)
        await this.outbox.add(tx, refundRequest(id, order.total));
        return false;
      }
      if (status === 'placed') {
        await tx.order.update({ where: { id }, data: { status: 'paid' } });
        await this.outbox.add(tx, analyticsEvent(TOPICS.analyticsPaid, id, order.total)); // revenue
      }
      // `paid` or later: a parallel request (same idempotency key = same charge) already recorded it
      return true;
    });

    if (!paid) throw new ConflictException('Order was cancelled, the payment is refunded');
    return { id, status: 'paid' as const, paymentId: payment.paymentId };
  }

  cancelOrder(id: string) {
    return this.withOutbox(async (tx) => {
      const { previous, order } = await this.transition(tx, id, ['placed', 'paid'], {
        status: 'cancelled',
        cancelReason: 'manual',
      });
      await this.inventory.release(tx, [id]);

      const messages: NewOutboxMessage[] = [analyticsEvent(TOPICS.analyticsCancelled, id, order.total)];
      if (previous === 'paid') {
        messages.push(refundRequest(id, order.total), analyticsEvent(TOPICS.analyticsRefunded, id, order.total));
      }
      await this.outbox.add(tx, messages);
      return order;
    });
  }

  shipOrder(id: string) {
    return this.prisma.transaction(async (tx) => {
      const { order } = await this.transition(tx, id, ['paid'], { status: 'shipped' });
      await this.inventory.writeOff(tx, id);
      return order;
    });
  }

  deliverOrder(id: string) {
    return this.withOutbox(async (tx) => {
      const { order } = await this.transition(tx, id, ['shipped'], { status: 'delivered' });
      await this.outbox.add(tx, {
        topic: TOPICS.reviewRequest,
        payload: { v: 1, orderId: id } satisfies ReviewRequestPayload,
        delay: '3d',
      });
      return order;
    });
  }

  expireUnpaid() {
    return this.withOutbox(async (tx) => {
      // SKIP LOCKED: the job runs on every instance, each one takes different orders and nobody waits
      const rows = await tx.$queryRaw<{ id: string; total: number }[]>`
        SELECT id, total FROM orders
         WHERE status = 'placed' AND created_at < now() - make_interval(mins => ${this.reservationTtlMinutes}::int)
         ORDER BY created_at
         LIMIT ${EXPIRE_BATCH}
           FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return 0;

      const ids = rows.map((r) => r.id);
      await tx.order.updateMany({ where: { id: { in: ids } }, data: { status: 'cancelled', cancelReason: 'expired' } });
      await this.inventory.release(tx, ids);
      await this.outbox.add(tx, rows.map((r) => analyticsEvent(TOPICS.analyticsCancelled, r.id, r.total)));
      return rows.length;
    });
  }

  private async withOutbox<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const result = await this.prisma.transaction(work);
    this.outbox.notify();
    return result;
  }

  private async lockStatus(tx: Tx, id: string) {
    const [row] = await tx.$queryRaw<{ status: OrderStatus }[]>`SELECT status FROM orders WHERE id = ${id} FOR UPDATE`;
    return row?.status;
  }

  private async transition(tx: Tx, id: string, from: OrderStatus[], data: Prisma.OrderUpdateInput) {
    const status = await this.lockStatus(tx, id);
    if (!status) throw new NotFoundException();
    if (!from.includes(status)) throw new ConflictException(`Order is ${status}`);

    const order = await tx.order.update({ where: { id }, data });
    return { previous: status, order };
  }
}
