import { WorkflowSignal } from '@nestjs/workflows';

// CQRS events
export class OrderPlaced { constructor(readonly orderId: string, readonly ttl: `${number}m`) {} }
export class OrderPaid { constructor(readonly orderId: string, readonly paymentId: string) {} }
export class OrderShipped { constructor(readonly orderId: string) {} }
export class OrderDelivered { constructor(readonly orderId: string) {} }
export class ProductWaitlisted { constructor(readonly orderId: string, readonly productId: string, readonly quantity: number) {} }
export class ProductRestocked { constructor(readonly productId: string, readonly available: number) {} }

// Signals for workflow
export const Paid = new WorkflowSignal<{ paymentId: string }>('order.paid');
export const Shipped = new WorkflowSignal<object>('order.shipped');
export const Delivered = new WorkflowSignal<object>('order.delivered');
export const Restocked = new WorkflowSignal<{ available: number }>('product.restocked');

// business key id
export const orderWfId = (orderId: string) => `order-${orderId}`;