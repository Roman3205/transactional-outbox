import { Injectable } from '@nestjs/common';
import { NonRetryableMessageError, OnOutboxMessage, type OutboxHandlerContext } from '@nestjs/outbox';
import { assertPayload } from '@shop/common/payload.js';
import { TOPICS } from '@shop/common/topics.js';
import type { RefundRequestedPayload } from '@shop/common/order.types.js';
import { PaymentGateway } from './payment-gateway.service.js';

@Injectable()
export class RefundHandler {
  constructor(private readonly gateway: PaymentGateway) {}

  @OnOutboxMessage(TOPICS.refundRequested, { consumer: 'payment-refund' })
  async refund(p: RefundRequestedPayload, ctx: OutboxHandlerContext) {
    assertPayload(p, 1, ['orderId', 'amount']);
    const result = await this.gateway.refund(
      { idempotencyKey: `refund:${p.orderId}`, amount: p.amount },
      { signal: ctx.signal },
    );
    if (result.ok) return;

    // the provider will never accept it: a person has to look (dead letter + alert)
    if (!result.retryable) throw new NonRetryableMessageError(`Refund rejected by the provider: ${result.code}`);
    throw new Error(`Refund failed: ${result.code}`); // temporary: the relay retries
  }
}
