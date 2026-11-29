import { Injectable } from '@nestjs/common';
import { NonRetryableStepError, Workflow, type WorkflowContext, type WorkflowRunner } from '@nestjs/workflows';
import { PaymentGateway } from '@shop/payments/payment-gateway.service.js';
import { OrderTransitions } from './order-transitions.service.js';

type Input = { orderId: string };
export type PaymentOutput = { status: 'paid' | 'declined' | 'rejected'; paymentId?: string; reason?: string };

@Workflow('order-payment', {
  timeout: '15m',
  concurrency: { limit: 1, key: (i: Input) => i.orderId },
  rateLimit: { max: 50, duration: '1s' },
})
@Injectable()
export class OrderPayment implements WorkflowRunner<Input, PaymentOutput> {
  constructor(private readonly orders: OrderTransitions, private readonly gateway: PaymentGateway) {}

  async run(ctx: WorkflowContext, { orderId }: Input): Promise<PaymentOutput> {
    const order = await ctx.step('load', () => this.orders.info(orderId));
    if (order?.status === 'paid') return { status: 'paid' };
    if (order?.status !== 'placed') return { status: 'rejected', reason: order?.status ?? 'not_found' };

    const charge = await ctx.step('charge', (s) => this.gateway.charge({ idempotencyKey: s.idempotencyKey, amount: order.total }, { signal: s.signal }), {
      timeout: '10s',
      // saga
      compensate: async (res, c) => { 
        if (!res.ok) return;
        const r = await this.gateway.refund({ idempotencyKey: c.idempotencyKey, amount: order.total }, { signal: c.signal });
        if (!r.ok) throw r.retryable ? new Error(r.code) : new NonRetryableStepError(r.code);
      },
      compensateRetry: { attempts: 20, backoff: { delay: '10s', maxDelay: '30m' } },
    });
    if (!charge.ok) return { status: 'declined', reason: charge.reason };

    if (!(await ctx.step('mark-paid', () => this.orders.markPaid(orderId, charge.paymentId)))) ctx.fail('cancelled during payment');
    return { status: 'paid', paymentId: charge.paymentId };
  }
}