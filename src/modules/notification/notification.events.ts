import type { NotificationType } from './notification.logic.ts';
import {
  notificationDedupeKey,
  notifyUser,
} from './notification.service.ts';

type OrderLike = {
  _id?: unknown;
  id?: unknown;
  buyerId?: unknown;
  userId?: unknown;
  sellerId?: unknown;
  title?: unknown;
  total?: unknown;
};

function orderIdOf(order: OrderLike): string {
  return String(order._id ?? order.id ?? '').trim();
}

function buyerIdOf(order: OrderLike): string {
  return String(order.buyerId ?? order.userId ?? '').trim();
}

function sellerIdOf(order: OrderLike): string {
  return String(order.sellerId ?? '').trim();
}

export function orderCode(orderId: string): string {
  return `ORD-${orderId.slice(-8).toUpperCase()}`;
}

function orderTitle(order: OrderLike): string {
  return typeof order.title === 'string' && order.title.trim()
    ? order.title.trim()
    : 'your order';
}

function orderHref(orderId: string, recipient: 'buyer' | 'seller'): string {
  return recipient === 'buyer'
    ? `/dashboard/buyer/orders/${orderId}`
    : '/dashboard/seller/sales';
}

async function sendOrderNotification(params: {
  order: OrderLike;
  recipient: 'buyer' | 'seller';
  type: NotificationType;
  title: string;
  message: string;
  dedupeScope: string;
}): Promise<void> {
  const orderId = orderIdOf(params.order);
  const userId =
    params.recipient === 'buyer'
      ? buyerIdOf(params.order)
      : sellerIdOf(params.order);
  if (!orderId || !userId) return;

  await notifyUser({
    userId,
    type: params.type,
    title: params.title,
    message: params.message,
    href: orderHref(orderId, params.recipient),
    dedupeKey: notificationDedupeKey(params.dedupeScope, orderId),
  });
}

export async function notifyOrderPaid(order: OrderLike): Promise<void> {
  const code = orderCode(orderIdOf(order));
  const title = orderTitle(order);

  await Promise.all([
    sendOrderNotification({
      order,
      recipient: 'buyer',
      type: 'order_paid',
      title: 'Payment confirmed',
      message: `Payment received for ${code}. Waiting for the seller to confirm your order.`,
      dedupeScope: 'order-paid',
    }),
    sendOrderNotification({
      order,
      recipient: 'seller',
      type: 'order_paid',
      title: 'New paid order',
      message: `Order ${code} for "${title}" is paid and waiting for you to confirm it.`,
      dedupeScope: 'sale-paid',
    }),
  ]);
}

export async function notifyOrderConfirmed(order: OrderLike): Promise<void> {
  const code = orderCode(orderIdOf(order));
  await sendOrderNotification({
    order,
    recipient: 'buyer',
    type: 'order_confirmed',
    title: 'Order confirmed',
    message: `The seller confirmed ${code} and is preparing it for shipment.`,
    dedupeScope: 'order-confirmed',
  });
}

export async function notifyOrderShipped(order: OrderLike): Promise<void> {
  const code = orderCode(orderIdOf(order));
  await sendOrderNotification({
    order,
    recipient: 'buyer',
    type: 'order_shipped',
    title: 'Order shipped',
    message: `${code} has been marked as shipped. Confirm delivery from My Orders once it arrives.`,
    dedupeScope: 'order-shipped',
  });
}

export async function notifyOrderDelivered(
  order: OrderLike,
  recipient: 'buyer' | 'seller',
  actor: 'buyer' | 'admin' = 'buyer',
): Promise<void> {
  const code = orderCode(orderIdOf(order));

  if (recipient === 'buyer') {
    await sendOrderNotification({
      order,
      recipient: 'buyer',
      type: 'order_delivered',
      title: 'Order delivered',
      message: `${code} has been marked as delivered. You can now leave a review from My Orders.`,
      dedupeScope: 'order-delivered',
    });
    return;
  }

  await sendOrderNotification({
    order,
    recipient: 'seller',
    type: 'order_delivered',
    title: 'Order marked delivered',
    message:
      actor === 'buyer'
        ? `The buyer confirmed delivery for ${code}.`
        : `An administrator marked ${code} as delivered.`,
    dedupeScope: 'sale-delivered',
  });
}

export async function notifyOrderCancelled(order: OrderLike): Promise<void> {
  const code = orderCode(orderIdOf(order));
  await sendOrderNotification({
    order,
    recipient: 'buyer',
    type: 'order_cancelled',
    title: 'Checkout cancelled',
    message: `Checkout for ${code} expired or was cancelled. No payment was taken.`,
    dedupeScope: 'order-cancelled',
  });
}

export async function notifyOrderRefunded(
  order: OrderLike,
  reason: 'duplicate_listing' | 'admin' | 'stripe' = 'admin',
): Promise<void> {
  const code = orderCode(orderIdOf(order));
  const buyerMessage =
    reason === 'duplicate_listing'
      ? `Your payment for ${code} was automatically refunded because the listing was no longer available.`
      : `Your payment for ${code} was refunded.`;

  await Promise.all([
    sendOrderNotification({
      order,
      recipient: 'buyer',
      type: reason === 'duplicate_listing' ? 'payment_refunded' : 'order_refunded',
      title: 'Payment refunded',
      message: buyerMessage,
      dedupeScope: 'order-refunded',
    }),
    sendOrderNotification({
      order,
      recipient: 'seller',
      type: 'order_refunded',
      title: 'Order refunded',
      message: `Order ${code} was refunded and is no longer active.`,
      dedupeScope: 'sale-refunded',
    }),
  ]);
}

export async function notifySellerApplicationAction(
  userId: string,
  action: 'approve' | 'reject' | 'suspend' | 'reactivate' | 'unsuspend' | 'reconsider',
  reason?: string,
): Promise<void> {
  if (!userId) return;

  if (action === 'approve') {
    await notifyUser({
      userId,
      type: 'seller_application_approved',
      title: 'Seller application approved',
      message: 'Your seller application was approved. You can now create listings from the seller dashboard.',
      href: '/dashboard/seller',
    });
    return;
  }

  if (action === 'reject') {
    const cleanReason = reason?.trim();
    await notifyUser({
      userId,
      type: 'seller_application_rejected',
      title: 'Seller application rejected',
      message: cleanReason
        ? `Your seller application was rejected. Reason: ${cleanReason}`
        : 'Your seller application was rejected. Review the application status for details.',
      href: '/dashboard/seller/application-status',
    });
    return;
  }

  if (action === 'suspend') {
    await notifyUser({
      userId,
      type: 'seller_application_suspended',
      title: 'Seller account suspended',
      message: 'Your seller account has been suspended. Contact support for more information.',
      href: '/dashboard/seller/application-status',
    });
    return;
  }

  if (action === 'reactivate' || action === 'unsuspend') {
    await notifyUser({
      userId,
      type: 'seller_application_reactivated',
      title: 'Seller account reactivated',
      message: 'Your seller account is active again.',
      href: '/dashboard/seller',
    });
    return;
  }

  await notifyUser({
    userId,
    type: 'seller_application_reconsidered',
    title: 'Seller application reopened',
    message: 'Your seller application was reopened for review. You can update and resubmit it.',
    href: '/dashboard/seller/application-status',
  });
}

export async function notifyListingSubmitted(
  sellerId: string,
  listingId: string,
  title: string,
): Promise<void> {
  if (!sellerId || !listingId) return;
  await notifyUser({
    userId: sellerId,
    type: 'listing_submitted',
    title: 'Listing submitted for review',
    message: `"${title}" was submitted and is waiting for admin approval.`,
    href: '/dashboard/seller/listings',
  });
}

export async function notifyListingReviewed(
  sellerId: string,
  _listingId: string,
  title: string,
  status: 'approved' | 'rejected',
  reason?: string | null,
): Promise<void> {
  if (!sellerId) return;

  if (status === 'approved') {
    await notifyUser({
      userId: sellerId,
      type: 'listing_approved',
      title: 'Listing approved',
      message: `"${title}" was approved and is now visible on the marketplace.`,
      href: '/dashboard/seller/listings',
    });
    return;
  }

  const cleanReason = reason?.trim();
  await notifyUser({
    userId: sellerId,
    type: 'listing_rejected',
    title: 'Listing rejected',
    message: cleanReason
      ? `"${title}" was rejected. Reason: ${cleanReason}`
      : `"${title}" was rejected. Edit the listing to resubmit it for review.`,
    href: '/dashboard/seller/listings',
  });
}
