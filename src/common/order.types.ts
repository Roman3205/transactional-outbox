export type OrderItem = {
  productId: string;
  quantity: number;
  price: number; // price at the moment of purchase
};

/** A requested line that is not part of the order, and why. */
export type UnavailableLine = {
  productId: string;
  quantity: number;
  reason: 'out_of_stock' | 'unknown_product';
  available?: number;
};

/** order.placed */
export interface OrderSnapshot {
  v: 1;
  orderId: string;
  items: OrderItem[];
  total: number;
  unavailable?: UnavailableLine[];
}

/** analytics.order.* : only what analytics needs */
export interface AnalyticsOrderEvent {
  v: 1;
  orderId: string;
  amount: number;
}

/** payment.refund-requested */
export interface RefundRequestedPayload {
  v: 1;
  orderId: string;
  amount: number;
}

/** order.review-request */
export interface ReviewRequestPayload {
  v: 1;
  orderId: string;
}
