
import { ObjectId } from 'mongodb';
import type Stripe from 'stripe';

import { db } from '../../config/db.ts';

export const payments = () => db.collection('payments');
const orders = () => db.collection('order');

/**
 * Synchronize a verified Stripe payment into the payments collection.
 * A successfully paid order can remain pending until seller confirmation.
 */
export async function syncPayment(orderId: ObjectId): Promise<void> {
  const order = await orders().findOne({ _id: orderId });

  if (!order || typeof order.paymentIntent !== 'string') {
    return;
  }

  if (order.paymentStatus !== 'paid' && order.status !== 'refunded') {
    return;
  }

  const transactionId = order.paymentIntent;
  const refunded = order.paymentStatus === 'refunded' || order.status === 'refunded';
  const amount = Number(order.total ?? 0);
  const now = new Date();

  await payments().updateOne(
    { transactionId },
    [
      {
        $set: {
          transactionId,
          orderId: order._id,
          listingId: order.listingId ?? null,
          buyerId: order.buyerId,
          sellerId: order.sellerId,
          amount,
          currency: String(order.currency ?? 'bdt').toLowerCase(),
          method: 'stripe',

          status: {
            $cond: [
              { $eq: ['$status', 'refunded'] },
              'refunded',
              refunded ? 'refunded' : 'paid',
            ],
          },

          refundedAmount: {
            $max: [
              { $ifNull: ['$refundedAmount', 0] },
              refunded ? Number(order.refundAmount ?? amount) : 0,
            ],
          },

          gatewayResponse: {
            $mergeObjects: [
              { $ifNull: ['$gatewayResponse', {}] },
              {
                sessionId: order.stripeSessionId ?? null,
                paymentIntentId: transactionId,
                refundId: order.refundId ?? null,
              },
            ],
          },

          paidAt: { $ifNull: ['$paidAt', order.paidAt ?? now] },

          refundedAt: refunded
            ? order.refundedAt ?? now
            : '$refundedAt',

          createdAt: {
            $ifNull: ['$createdAt', order.paidAt ?? now],
          },

          updatedAt: now,
        },
      },
    ],
    { upsert: true },
  );
}

/**
 * Record an unsuccessful Stripe payment attempt.
 */
export async function recordFailedPayment(
  session: Stripe.Checkout.Session,
): Promise<void> {
  const order = await orders().findOne({
    stripeSessionId: session.id,
  });

  if (!order) return;

  const paymentIntent =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

  const transactionId = paymentIntent ?? session.id;
  const now = new Date();

  await payments().updateOne(
    { transactionId },
    {
      $setOnInsert: {
        transactionId,
        orderId: order._id,
        listingId: order.listingId ?? null,
        buyerId: order.buyerId,
        sellerId: order.sellerId,
        amount: Number(order.total ?? 0),
        currency: String(order.currency ?? 'bdt').toLowerCase(),
        refundedAmount: 0,
        method: 'stripe',
        status: 'failed',
        gatewayResponse: {
          sessionId: session.id,
          paymentIntentId: paymentIntent,
        },
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true },
  );
}

/**
 * Synchronize a confirmed refund.
 */
export async function syncRefundedPayment(
  orderId: ObjectId,
): Promise<void> {
  const order = await orders().findOne({ _id: orderId });

  if (!order || order.status !== 'refunded') {
    return;
  }

  await syncPayment(orderId);
}
