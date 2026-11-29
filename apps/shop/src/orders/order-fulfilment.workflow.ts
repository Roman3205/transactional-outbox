import { Injectable } from '@nestjs/common';
import { Workflow, type Duration, type WorkflowContext, type WorkflowRunner } from '@nestjs/workflows';
import { SignalOn, StartOn } from '@nestjs/workflows/cqrs';
import { MailerService } from '@shop/notification/mailer.service.js';
import { NOTIFY_EMAIL } from '@shop/notification/order-emails.handler.js';
import { OrderTransitions } from './order-transitions.service.js';
import { Delivered, OrderDelivered, OrderPaid, OrderPlaced, OrderShipped, Paid, Shipped, orderWfId } from './order.events.js';

type Input = { orderId: string; ttl: Duration };

@StartOn(OrderPlaced, { id: (e) => orderWfId(e.orderId), input: (e) => ({ orderId: e.orderId, ttl: e.ttl }) })
@SignalOn(OrderPaid, { signal: Paid, key: (e) => e.orderId })
@SignalOn(OrderShipped, { signal: Shipped, key: (e) => e.orderId, id: (e) => `shipped-${e.orderId}` })
@SignalOn(OrderDelivered, { signal: Delivered, key: (e) => e.orderId, id: (e) => `delivered-${e.orderId}` })
@Workflow('order-fulfilment', { timeout: '60d' })
@Injectable()
export class OrderFulfilment implements WorkflowRunner<Input, string> {
  constructor(private readonly orders: OrderTransitions, private readonly mailer: MailerService) {}

  async run(ctx: WorkflowContext, { orderId, ttl }: Input) {
    await ctx.step('reservation', () => null, {
      compensate: (_r, c) => this.orders.cancel(orderId, c.reason.message === 'manual' ? 'manual' : 'failed'),
    });

    ctx.setStatus('awaiting-payment');
    const pay = await ctx.waitForAny('payment', { paid: ctx.signalWait(Paid, { key: orderId }), expired: ctx.timer(ttl) });
    if (pay.key === 'expired' && (await ctx.step('expire', () => this.orders.expire(orderId)))) return 'expired';

    ctx.setStatus('awaiting-shipment');
    await ctx.waitForSignal('shipment', Shipped, { key: orderId });
    ctx.commit('shipped');

    ctx.setStatus('in-transit');
    if (!(await ctx.waitForSignal('delivery', Delivered, { key: orderId, timeout: '21d' }))) {
      ctx.setStatus('delivery-overdue');
      return 'delivery-overdue';
    }

    ctx.setStatus('delivered');
    await ctx.sleep('before-review', '3d');
    await ctx.step('ask-review', (s) =>
      this.mailer.send({ to: NOTIFY_EMAIL, subject: 'How was your order?', text: `Please rate order ${orderId}.`, idempotencyKey: s.idempotencyKey }, { signal: s.signal }),
    );
    return 'completed';
  }
}