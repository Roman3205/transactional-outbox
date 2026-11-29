import { Injectable } from '@nestjs/common';
import { Workflow, type WorkflowContext, type WorkflowRunner } from '@nestjs/workflows';
import { SignalOn, StartOn } from '@nestjs/workflows/cqrs';
import { MailerService } from '@shop/notification/mailer.service.js';
import { NOTIFY_EMAIL } from '@shop/notification/order-emails.handler.js';
import { ProductRestocked, ProductWaitlisted, Restocked } from './order.events.js';

type Input = { productId: string; quantity: number };

@StartOn(ProductWaitlisted, { id: (e) => `back-in-stock-${e.orderId}-${e.productId}`, input: ({ productId, quantity }) => ({ productId, quantity }) })
@SignalOn(ProductRestocked, { signal: Restocked, key: (e) => e.productId })
@Workflow('back-in-stock', { timeout: '31d' })
@Injectable()
export class BackInStock implements WorkflowRunner<Input, boolean> {
  constructor(private readonly mailer: MailerService) {}

  async run(ctx: WorkflowContext, { productId, quantity }: Input) {
    const r = await ctx.waitForSignal('restock', Restocked, { key: productId, timeout: '30d', match: (p) => p.available >= quantity });
    if (!r) return false;
    await ctx.step('notify', (s) =>
      this.mailer.send({ to: NOTIFY_EMAIL, subject: `${productId} is back`, text: `${r.available} available`, idempotencyKey: s.idempotencyKey }, { signal: s.signal }),
    );
    return true;
  }
}