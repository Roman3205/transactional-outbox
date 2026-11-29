import { randomUUID } from 'node:crypto';
import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventBus } from '@nestjs/cqrs';
import { Outbox } from '@nestjs/outbox';
import { WorkflowClient, WorkflowFailedError, WorkflowNotFoundError, WorkflowResultTimeoutError } from '@nestjs/workflows';
import type { Prisma } from '@shop-generated/prisma/client.js';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { InventoryService } from '@shop/inventory/inventory.service.js';
import { TOPICS } from '@shop/common/topics.js';
import type { OrderSnapshot } from '@shop/common/order.types.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { analyticsEvent } from './order-messages.js';
import { OrderPlaced, ProductWaitlisted, orderWfId } from './order.events.js';
import { OrderPayment } from './order-payment.workflow.js';
import { OrderTransitions } from './order-transitions.service.js';

@Injectable()
export class OrdersService {
  private readonly ttl: `${number}m`;

  constructor(
    private readonly prisma: ShopPrismaService,
    private readonly outbox: Outbox<Prisma.TransactionClient>,
    private readonly inventory: InventoryService,
    readonly transitions: OrderTransitions,
    private readonly events: EventBus,
    private readonly workflows: WorkflowClient,
    config: ConfigService,
  ) {
    this.ttl = `${Number(config.get('RESERVATION_TTL_MINUTES', 10))}m`;
  }

  async getOrder(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: { select: { productId: true, quantity: true, price: true } } },
    });
    if (!order) throw new NotFoundException();
    return { ...order, progress: (await this.workflows.getStatus(orderWfId(id)))?.customStatus ?? null };
  }

  async placeOrder(dto: CreateOrderDto) {
    const result = await this.prisma.transaction(async (tx) => {
      const items = await this.inventory.reserve(tx, dto.items);
      const reserved = new Set(items.map((i) => i.productId));
      const unavailable = await this.inventory.describeUnavailable(tx, dto.items.filter((i) => !reserved.has(i.productId)));
      if (items.length === 0) throw new ConflictException({ message: 'Products are unavailable', unavailable });

      const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
      const order = await tx.order.create({ data: { id: randomUUID(), total, items: { createMany: { data: items } } } });

      const snapshot: OrderSnapshot = { v: 1, orderId: order.id, items, total, unavailable };
      await this.outbox.add<unknown>(tx, [
        { topic: TOPICS.orderPlaced, payload: snapshot }, // email + audit
        analyticsEvent(TOPICS.analyticsPlaced, order.id, total),
      ]);
      // order saga and event of placed
      await this.events.publishAll(
        [
          new OrderPlaced(order.id, this.ttl),
          ...unavailable.filter((u) => u.reason === 'out_of_stock').map((u) => new ProductWaitlisted(order.id, u.productId, u.quantity)),
        ],
        { transaction: tx },
      );
      return { ...order, items, unavailable };
    });
    this.outbox.notify();
    return result;
  }

  // payment saga
  async payOrder(id: string, key: string) {
    const r = await this.workflows
      .startAndWait(OrderPayment, { orderId: id }, { id: `pay-${id}-${key}` }, { timeout: '20s' })
      .catch((e) => {
        if (e instanceof WorkflowResultTimeoutError) throw new HttpException({ id, status: 'processing' }, HttpStatus.ACCEPTED);
        if (e instanceof WorkflowFailedError) throw new ConflictException('Order was cancelled, the payment is refunded');
        throw e;
      });
    if (r.status === 'paid') return { id, ...r };
    if (r.status === 'declined') throw new HttpException({ message: 'Payment declined', reason: r.reason }, HttpStatus.PAYMENT_REQUIRED);
    throw r.reason === 'not_found' ? new NotFoundException() : new ConflictException(`Order is ${r.reason}`);
  }

  // cancellation: stop the saga, then cancel the order right here
  async cancelOrder(id: string) {
    const order = await this.transitions.info(id);
    if (!order) throw new NotFoundException();
    if (order.status !== 'placed' && order.status !== 'paid') throw new ConflictException(`Order is ${order.status}`);
    // order from before the workflows: no saga to stop
    const { accepted } = await this.workflows
      .cancel(orderWfId(id), 'manual')
      .catch((e) => (e instanceof WorkflowNotFoundError ? { accepted: true } : Promise.reject(e)));
    if (!accepted) throw new ConflictException('Too late to cancel');
    // the saga may not have run yet, so its compensation is not registered: cancel directly
    await this.transitions.cancel(id, 'manual');
    return { id, status: 'cancelled' };
  }
}