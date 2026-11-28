import { Injectable, Logger } from '@nestjs/common';

export type ChargeResult = { ok: true; paymentId: string } | { ok: false; reason: string };

export type RefundResult =
  | { ok: true }
  | { ok: false; code: 'payment_not_found' | 'amount_exceeds_payment'; retryable: false }
  | { ok: false; code: 'provider_unavailable'; retryable: true };

@Injectable()
export class PaymentGateway {
  private readonly logger = new Logger(PaymentGateway.name);

  async charge(p: { idempotencyKey: string; amount: number }): Promise<ChargeResult> {
    if (p.amount > 100_000) return { ok: false, reason: 'card_declined' };
    this.logger.log(`charged ${p.amount} key=${p.idempotencyKey}`);
    return { ok: true, paymentId: `pay_${p.idempotencyKey}` };
  }

  async refund(p: { idempotencyKey: string; amount: number }, opts: { signal: AbortSignal }): Promise<RefundResult> {
    opts.signal.throwIfAborted();
    this.logger.log(`refunded ${p.amount} key=${p.idempotencyKey}`);
    return { ok: true };
  }
}
