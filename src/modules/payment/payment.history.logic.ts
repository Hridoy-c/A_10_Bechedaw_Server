import type { Document } from 'mongodb';

import { ownerFilter } from '../../lib/admin-helpers.ts';

export const PAYMENT_RECEIPT_NOTICE =
  'This is a Bechedaw payment summary generated from your order record. It is not a downloadable PDF receipt. Stripe may email a separate hosted receipt; Bechedaw does not store card details.';

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function safeHostedReceiptUrl(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const candidate = value.trim();
    if (!candidate || candidate.length > 2048) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:') return url.toString();
    } catch {
      // Ignore malformed legacy values.
    }
  }
  return null;
}

function paidAtValue(order: Document, payment: Document | null) {
  return order.paidAt ?? payment?.paidAt ?? null;
}

/** Buyer-owned paid orders only. Unpaid and failed checkouts are never included. */
export function buyerPaidOrdersFilter(userId: string): Document {
  return {
    $and: [
      ownerFilter(userId, ['buyerId', 'userId']),
      { paymentStatus: 'paid' },
    ],
  };
}

export function formatBuyerPayment(order: Document, payment: Document | null = null) {
  const orderId = String(order._id ?? '');
  const suffix = orderId.slice(-8).toUpperCase();
  const amount = Number(order.total ?? 0);
  const currency = text(order.currency, 'bdt').toLowerCase();
  const method = text(payment?.method ?? order.method, 'stripe');
  const paidAt = paidAtValue(order, payment);
  const title = text(order.title, 'Order');
  const image = optionalText(order.image);

  const result: Record<string, unknown> = {
    id: payment?._id ? String(payment._id) : orderId,
    orderId,
    orderCode: `ORD-${suffix}`,
    receiptNumber: `RCPT-${suffix}`,
    title,
    image,
    amount: Number.isFinite(amount) ? amount : 0,
    currency,
    method,
    status: 'paid',
    orderStatus: text(order.status, 'pending'),
    paidAt,
    createdAt: order.createdAt ?? payment?.createdAt ?? null,
    receiptAvailable: true,
  };

  const hostedReceiptUrl = safeHostedReceiptUrl(
    order.hostedReceiptUrl,
    order.receiptUrl,
    payment?.hostedReceiptUrl,
    payment?.receiptUrl,
  );
  if (hostedReceiptUrl) result.hostedReceiptUrl = hostedReceiptUrl;

  return result as {
    id: string;
    orderId: string;
    orderCode: string;
    receiptNumber: string;
    title: string;
    image: string | null;
    amount: number;
    currency: string;
    method: string;
    status: 'paid';
    orderStatus: string;
    paidAt: unknown;
    createdAt: unknown;
    receiptAvailable: true;
    hostedReceiptUrl?: string;
  };
}

export function formatPaymentReceipt(order: Document, payment: Document | null = null) {
  const summary = formatBuyerPayment(order, payment);
  const delivery =
    order.delivery && typeof order.delivery === 'object'
      ? (order.delivery as Record<string, unknown>)
      : {};

  return {
    receiptNumber: summary.receiptNumber,
    receiptType: 'payment_summary' as const,
    downloadable: false as const,
    orderId: summary.orderId,
    orderCode: summary.orderCode,
    title: summary.title,
    amount: summary.amount,
    currency: summary.currency,
    method: summary.method,
    paidAt: summary.paidAt,
    orderStatus: summary.orderStatus,
    buyerName: optionalText(delivery.name ?? delivery.fullName),
    deliveryCity: optionalText(delivery.city),
    hostedReceiptUrl: summary.hostedReceiptUrl ?? null,
    notice: PAYMENT_RECEIPT_NOTICE,
  };
}
