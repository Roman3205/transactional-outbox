import { Injectable } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { ShopPrismaService } from '@shop/database/shop-prisma.service.js';
import { assertPayload } from '@shop/common/payload.js';
import { TOPICS } from '@shop/common/topics.js';
import type { OrderSnapshot } from '@shop/common/order.types.js';

@Injectable()
export class OrderAuditHandler {
  constructor(private readonly prisma: ShopPrismaService) {}

  // inbox: false = runs on every delivery; the upsert by message id makes it idempotent
  @OnOutboxMessage(TOPICS.orderPlaced, { consumer: 'order-audit', inbox: false })
  async audit(order: OrderSnapshot, ctx: OutboxHandlerContext) {
    assertPayload(order, 1, ['orderId']);
    await this.prisma.orderAudit.upsert({
      where: { messageId: ctx.message.id },
      update: {},
      create: { messageId: ctx.message.id, orderId: order.orderId, topic: ctx.message.topic },
    });
  }
}
