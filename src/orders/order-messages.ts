import type { NewOutboxMessage } from '@nestjs/outbox';
import { TOPICS } from '@/common/topics.js';
import type { AnalyticsOrderEvent, RefundRequestedPayload } from '@/common/order.types.js';

export const analyticsEvent = (topic: string, orderId: string, amount: number): NewOutboxMessage<AnalyticsOrderEvent> => ({
  topic,
  payload: { v: 1, orderId, amount },
  key: orderId,
});

export const refundRequest = (orderId: string, amount: number): NewOutboxMessage<RefundRequestedPayload> => ({
  topic: TOPICS.refundRequested,
  payload: { v: 1, orderId, amount },
  key: `refund:${orderId}`,
});
