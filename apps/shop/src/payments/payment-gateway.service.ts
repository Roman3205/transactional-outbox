import { Injectable, Logger } from '@nestjs/common';
import { ResiliencePolicy, ResilienceService } from '@nestjs/resilience';

export type ChargeResult = { ok: true; paymentId: string } | { ok: false; reason: string };

export type RefundResult =
  | { ok: true }
  | { ok: false; code: 'payment_not_found' | 'amount_exceeds_payment'; retryable: false }
  | { ok: false; code: 'provider_unavailable'; retryable: true };

@Injectable()
export class PaymentGateway {
  private readonly logger = new Logger(PaymentGateway.name);
  private readonly policy: ResiliencePolicy;

  constructor(resilience: ResilienceService) {
    this.policy = resilience.preset('payments')
  }

  async charge(p: { idempotencyKey: string; amount: number }, opts: { signal: AbortSignal }): Promise<ChargeResult> {
    return this.policy.execute(
      async ({signal}) => {
        signal.throwIfAborted();
        if (p.amount > 100_000) return { ok: false, reason: 'card_declined' };
        this.logger.log(`charged ${p.amount} key=${p.idempotencyKey}`);
        return { ok: true, paymentId: `pay_${p.idempotencyKey}` };
      },
      { signal: opts.signal, source: 'charge' },
    );
  }

  async refund(p: { idempotencyKey: string; amount: number }, opts: { signal: AbortSignal }): Promise<RefundResult> {
    return this.policy.execute(
      async ({ signal }) => {
        signal.throwIfAborted();
        this.logger.log(`refunded ${p.amount} key=${p.idempotencyKey}`);
        return { ok: true };
      },
      { signal: opts.signal, source: 'refund' },
    );
  }
}
