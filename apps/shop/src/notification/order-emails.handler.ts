import { Injectable } from '@nestjs/common';
import { OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { assertPayload } from '@shop/common/payload.js';
import { TOPICS } from '@shop/common/topics.js';
import type { OrderSnapshot, ReviewRequestPayload, UnavailableLine } from '@shop/common/order.types.js';
import { MailerService } from './mailer.service.js';

// one shared mailbox
const NOTIFY_EMAIL = 'orders@example.com';

const describe = (u: UnavailableLine) =>
  u.reason === 'unknown_product'
    ? `${u.productId} x${u.quantity} (no such product)`
    : `${u.productId} x${u.quantity} (${u.available ? `only ${u.available} left` : 'out of stock'})`;

@Injectable()
export class OrderEmailsHandler {
  constructor(private readonly mailer: MailerService) {}

  @OnOutboxMessage(TOPICS.orderPlaced, { consumer: 'order-confirmation-email' })
  async sendConfirmation(order: OrderSnapshot, ctx: OutboxHandlerContext) {
    assertPayload(order, 1, ['orderId', 'items', 'total']);
    const lines = order.items.map((i) => `${i.productId} x${i.quantity}`).join(', ');
    const missing = order.unavailable?.length ? ` Not included: ${order.unavailable.map(describe).join(', ')}.` : '';

    await this.mailer.send(
      {
        to: NOTIFY_EMAIL,
        subject: `Order ${order.orderId} placed`,
        text: `Your order: ${lines}. Total: ${order.total / 100}.${missing}`,
        idempotencyKey: ctx.message.id,
      },
      { signal: ctx.signal },
    );
  }

  @OnOutboxMessage(TOPICS.reviewRequest, { consumer: 'review-request-email' })
  async askForReview(p: ReviewRequestPayload, ctx: OutboxHandlerContext) {
    assertPayload(p, 1, ['orderId']);
    await this.mailer.send(
      { to: NOTIFY_EMAIL, subject: 'How was your order?', text: `Please rate order ${p.orderId}.`, idempotencyKey: ctx.message.id },
      { signal: ctx.signal },
    );
  }
}
