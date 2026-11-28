export const TOPICS = {
  orderPlaced: 'order.placed',
  reviewRequest: 'order.review-request',
  refundRequested: 'payment.refund-requested',
  analyticsPlaced: 'analytics.order.placed',
  analyticsPaid: 'analytics.order.paid',
  analyticsCancelled: 'analytics.order.cancelled',
  analyticsRefunded: 'analytics.order.refunded',
} as const;

export const LOCAL_TOPICS: ReadonlySet<string> = new Set([TOPICS.orderPlaced, TOPICS.reviewRequest, TOPICS.refundRequested]);
export const ANALYTICS_TOPICS: ReadonlySet<string> = new Set([
  TOPICS.analyticsPlaced,
  TOPICS.analyticsPaid,
  TOPICS.analyticsCancelled,
  TOPICS.analyticsRefunded,
]);
