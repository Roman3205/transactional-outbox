/** Topics the shop publishes to analytics and the analytics service subscribes to. */
export const ANALYTICS_TOPICS = {
  placed: 'analytics.order.placed',
  paid: 'analytics.order.paid',
  cancelled: 'analytics.order.cancelled',
  refunded: 'analytics.order.refunded',
} as const;

/** Request/response patterns served by analytics. */
export const ANALYTICS_PATTERNS = {
  revenue: 'analytics.revenue',
} as const;
