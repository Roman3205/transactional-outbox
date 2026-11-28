/**
 * Payload of every analytics.order.* event. The shop and analytics are deployed separately:
 * change it only backwards-compatibly (optional fields); a breaking change is `v: 2`.
 */
export interface AnalyticsOrderEvent {
  v: 1;
  orderId: string;
  amount: number;
}

/** Response of ANALYTICS_PATTERNS.revenue. */
export interface RevenueReport {
  placedOrders: number;
  paid: number;
  refunded: number;
  revenue: number; // paid - refunded
}
