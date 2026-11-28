import { ANALYTICS_TOPICS } from '@outbox/contracts';

/** Topics of the shop: its own (local handlers) and the analytics ones (from the shared contract). */
export const TOPICS = {
  orderPlaced: 'order.placed',
  reviewRequest: 'order.review-request',
  refundRequested: 'payment.refund-requested',
  analyticsPlaced: ANALYTICS_TOPICS.placed,
  analyticsPaid: ANALYTICS_TOPICS.paid,
  analyticsCancelled: ANALYTICS_TOPICS.cancelled,
  analyticsRefunded: ANALYTICS_TOPICS.refunded,
} as const;

export const LOCAL_TOPICS: ReadonlySet<string> = new Set([TOPICS.orderPlaced, TOPICS.reviewRequest, TOPICS.refundRequested]);
export const ANALYTICS_TOPIC_SET: ReadonlySet<string> = new Set(Object.values(ANALYTICS_TOPICS));
