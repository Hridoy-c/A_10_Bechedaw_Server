
import { randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import type Stripe from 'stripe';

import { db } from '../../config/db.ts';
import { ServiceError } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';

import {
  syncPayment,
  syncRefundedPayment,
  recordFailedPayment,
} from './payment.record.ts';
import {
  getListingSnapshot,
  isBannedAccount,
} from './payment.logic.ts';
import {
  notifyOrderCancelled,
  notifyOrderPaid,
  notifyOrderRefunded,
} from '../notification/notification.events.ts';

const orders = () => db.collection('order');
const listings = () => db.collection('listing');
const users = () => db.collection('user');
const webhookEvents = () => db.collection('stripeWebhookEvents');

const CLIENT_URL = (
  process.env.CLIENT_URL ?? 'http://localhost:3000'
).replace(/\/+$/, '');

const WEBHOOK_LOCK_TIMEOUT = 5 * 60 * 1000;
const PAYMENT_LOCK_TIMEOUT = 5 * 60 * 1000;

type CheckoutInput = {
  listingId?: string;
  delivery?: {
    name?: string;
    phone?: string;
    address?: string;
    city?: string;
    postalCode?: string;
    note?: string;
  };
};

function getObjectId(value: unknown): ObjectId | null {
  if (value instanceof ObjectId) return value;

  if (typeof value !== 'string' || !ObjectId.isValid(value)) {
    return null;
  }

  return new ObjectId(value);
}

function getPaymentIntentId(
  session: Stripe.Checkout.Session,
): string | null {
  if (typeof session.payment_intent === 'string') {
    return session.payment_intent;
  }

  return session.payment_intent?.id ?? null;
}

function getStripeAmount(amount: unknown): number {
  const value = Number(amount);

  if (!Number.isFinite(value) || value <= 0) {
    throw new ServiceError('Invalid listing price.', 400);
  }

  return Math.round(value * 100);
}

function getCurrency(value: unknown): string {
  const currency = String(value ?? 'bdt').toLowerCase();

  if (!/^[a-z]{3}$/.test(currency)) {
    throw new ServiceError('Invalid payment currency.', 400);
  }

  return currency;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

/**
 * Create Stripe Checkout Session and pending order.
 */
export async function createCheckoutSession(
  user: { id: string; email?: string; name?: string },
  input: CheckoutInput,
) {
  if (!user?.id) {
    throw new ServiceError('Authentication required.', 401);
  }

  const buyerId = getObjectId(user.id);

  if (!buyerId) {
    throw new ServiceError('Invalid user account.', 400);
  }

  const listingId = getObjectId(input?.listingId);

  if (!listingId) {
    throw new ServiceError('Invalid listing ID.', 400);
  }

  const buyer = await users().findOne({ _id: buyerId });

  if (!buyer) {
    throw new ServiceError('User account not found.', 404);
  }

  if (isBannedAccount(buyer)) {
    throw new ServiceError('Your account has been restricted.', 403);
  }

  if (String(buyer.role) === 'admin') {
    throw new ServiceError(
      'Admin accounts cannot purchase listings.',
      403,
    );
  }

  const listing = await listings().findOne({
    _id: listingId,
    status: 'approved',
  });

  if (!listing) {
    throw new ServiceError(
      'This listing is unavailable or has already been sold.',
      404,
    );
  }

  const sellerId = getObjectId(listing.sellerId);

  if (!sellerId) {
    throw new ServiceError('Listing seller is invalid.', 400);
  }

  if (sellerId.equals(buyerId)) {
    throw new ServiceError(
      'You cannot purchase your own listing.',
      400,
    );
  }

  const seller = await users().findOne({ _id: sellerId });

  if (
    !seller ||
    isBannedAccount(seller) ||
    seller.sellerSuspended ||
    seller.sellerStatus !== 'approved'
  ) {
    throw new ServiceError(
      'This seller is not currently allowed to sell.',
      403,
    );
  }

  const amount = Number(listing.price);
  const unitAmount = getStripeAmount(amount);
  const currency = getCurrency(listing.currency ?? 'bdt');

  const delivery = input.delivery ?? {};

  if (
    !delivery.name?.trim() ||
    !delivery.phone?.trim() ||
    !delivery.address?.trim()
  ) {
    throw new ServiceError(
      'Name, phone number and delivery address are required.',
      400,
    );
  }

  const now = new Date();
  const listingSnapshot = getListingSnapshot(listing);

  const orderDocument = {
    buyerId,
    sellerId,
    listingId,
    title: listingSnapshot.title,
    image: listingSnapshot.image,

    total: amount,
    currency,

    status: 'pending',
    paymentStatus: 'unpaid',

    method: 'stripe',

    delivery: {
      name: delivery.name.trim(),
      phone: delivery.phone.trim(),
      address: delivery.address.trim(),
      city: delivery.city?.trim() ?? '',
      postalCode: delivery.postalCode?.trim() ?? '',
      note: delivery.note?.trim() ?? '',
    },

    stripeSessionId: null as string | null,
    paymentIntent: null as string | null,

    createdAt: now,
    updatedAt: now,
  };

  const orderResult = await orders().insertOne(orderDocument);
  const orderId = orderResult.insertedId;

  try {
    const stripe = getStripe();

    const image = listingSnapshot.image
      ? [listingSnapshot.image]
      : undefined;

    const session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',

        customer_email:
          typeof buyer.email === 'string'
            ? buyer.email
            : user.email,

        line_items: [
          {
            quantity: 1,

            price_data: {
              currency,
              unit_amount: unitAmount,

              product_data: {
                name: listingSnapshot.title,

                description: String(
                  listing.description ?? 'Marketplace purchase',
                ).slice(0, 500),

                ...(image ? { images: image } : {}),
              },
            },
          },
        ],

        metadata: {
          orderId: orderId.toString(),
          listingId: listingId.toString(),
          buyerId: buyerId.toString(),
          sellerId: sellerId.toString(),
        },

        payment_intent_data: {
          metadata: {
            orderId: orderId.toString(),
            listingId: listingId.toString(),
            buyerId: buyerId.toString(),
            sellerId: sellerId.toString(),
          },
        },

        success_url:
          `${CLIENT_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,

        cancel_url:
          `${CLIENT_URL}/checkout/${listingId.toString()}?canceled=true`,
      },
      {
        idempotencyKey: `bechedaw-checkout-${orderId.toString()}`,
      },
    );

    await orders().updateOne(
      { _id: orderId },
      {
        $set: {
          stripeSessionId: session.id,
          updatedAt: new Date(),
        },
      },
    );

    return {
      orderId: orderId.toString(),
      sessionId: session.id,
      checkoutUrl: session.url,
    };
  } catch (error) {
    await orders().deleteOne({
      _id: orderId,
      status: 'pending',
      paymentStatus: 'unpaid',
    });

    throw error;
  }
}

/**
 * Verify Stripe payment and safely finalize the order.
 *
 * Successful payment:
 * status = pending
 * paymentStatus = paid
 *
 * Seller confirms the order separately.
 */
export async function markPaid(
  session: Stripe.Checkout.Session,
): Promise<void> {
  if (session.payment_status !== 'paid') {
    return;
  }

  const order = await orders().findOne({
    stripeSessionId: session.id,
  });

  if (!order) {
    throw new ServiceError(
      'Order not found for this payment.',
      404,
    );
  }

  const paymentIntentId = getPaymentIntentId(session);

  if (!paymentIntentId) {
    throw new ServiceError(
      'Stripe PaymentIntent is missing.',
      400,
    );
  }

  const orderId = order._id as ObjectId;

  // Already successfully paid: only synchronize the payment record.
  if (order.paymentStatus === 'paid') {
    if (
      order.paymentIntent &&
      order.paymentIntent !== paymentIntentId
    ) {
      throw new ServiceError(
        'PaymentIntent does not match this order.',
        400,
      );
    }

    await syncPayment(orderId);
    await notifyOrderPaid(order);
    return;
  }

  // A refunded order must never be purchased again.
  if (order.status === 'refunded') {
    await orders().updateOne(
      { _id: orderId },
      {
        $set: {
          paymentIntent: paymentIntentId,
          paymentStatus: 'refunded',
          updatedAt: new Date(),
        },
      },
    );

    await syncRefundedPayment(orderId);
    await notifyOrderRefunded(order, 'stripe');
    return;
  }

  if (order.status !== 'pending') {
    return;
  }

  const expectedAmount = getStripeAmount(order.total);
  const expectedCurrency = getCurrency(order.currency);

  if (
    session.amount_total !== expectedAmount ||
    session.currency?.toLowerCase() !== expectedCurrency
  ) {
    await orders().updateOne(
      { _id: orderId },
      {
        $set: {
          paymentMismatch: true,
          paymentMismatchAt: new Date(),
          updatedAt: new Date(),
        },
      },
    );

    throw new ServiceError(
      'Payment amount or currency does not match the order.',
      400,
    );
  }

  const stripe = getStripe();

  // Verify PaymentIntent directly with Stripe.
  const paymentIntent = await stripe.paymentIntents.retrieve(
    paymentIntentId,
  );

  if (
    paymentIntent.status !== 'succeeded' ||
    paymentIntent.amount !== expectedAmount ||
    paymentIntent.currency.toLowerCase() !== expectedCurrency
  ) {
    throw new ServiceError(
      'Stripe payment could not be verified.',
      400,
    );
  }

  /*
   * Atomic order-processing claim.
   *
   * Only one request can claim an unpaid pending order.
   * A stale claim can be recovered after five minutes.
   */
  const now = new Date();
  const processingToken = randomUUID();

  const staleBefore = new Date(
    now.getTime() - PAYMENT_LOCK_TIMEOUT,
  );

  const processingClaim = await orders().updateOne(
    {
      _id: orderId,
      status: 'pending',
      paymentStatus: 'unpaid',
      $or: [
        { paymentProcessing: { $ne: true } },
        { paymentProcessingAt: { $lt: staleBefore } },
      ],
    },
    {
      $set: {
        paymentProcessing: true,
        paymentProcessingAt: now,
        paymentProcessingToken: processingToken,
        paymentIntent: paymentIntentId,
        updatedAt: now,
      },
    },
  );

  if (processingClaim.modifiedCount !== 1) {
    // Another request may have completed the payment already.
    const latestOrder = await orders().findOne({
      _id: orderId,
    });

    if (latestOrder?.paymentStatus === 'paid') {
      await syncPayment(orderId);
      return;
    }

    if (latestOrder?.status === 'refunded') {
      await syncRefundedPayment(orderId);
      return;
    }

    // Another process is currently handling this same order.
    if (latestOrder?.paymentProcessing === true) {
      return;
    }

    // Do not process an order that is no longer pending/unpaid.
    return;
  }

  /*
   * Claim the listing only after claiming the order.
   *
   * If a previous attempt already claimed this listing for
   * this same order, continue instead of issuing a refund.
   */
  let listingClaimed = false;

  const listingClaim = await listings().updateOne(
    {
      _id: order.listingId,
      status: 'approved',
    },
    {
      $set: {
        status: 'sold',
        soldAt: now,
        soldTo: order.buyerId,
        soldOrderId: orderId,
        updatedAt: now,
      },
    },
  );

  if (listingClaim.modifiedCount === 1) {
    listingClaimed = true;
  } else {
    const existingListing = await listings().findOne({
      _id: order.listingId,
      soldOrderId: orderId,
    });

    if (existingListing) {
      listingClaimed = true;
    }
  }

  /*
   * Another order owns the listing.
   * Refund this payment using a stable Stripe idempotency key.
   */
  if (!listingClaimed) {
    try {
      const refund = await stripe.refunds.create(
        {
          payment_intent: paymentIntentId,
          reason: 'duplicate',

          metadata: {
            orderId: orderId.toString(),
            reason: 'listing_already_sold',
          },
        },
        {
          idempotencyKey:
            `bechedaw-auto-refund-${orderId.toString()}`,
        },
      );

      if (
        refund.status !== 'succeeded' &&
        refund.status !== 'pending'
      ) {
        throw new ServiceError(
          'The listing is unavailable and the payment refund failed.',
          502,
        );
      }

      const refundTime = new Date();

      const refundUpdate = await orders().updateOne(
        {
          _id: orderId,
          paymentProcessingToken: processingToken,
          status: 'pending',
          paymentStatus: 'unpaid',
        },
        {
          $set: {
            status: 'refunded',
            paymentStatus: 'refunded',
            paymentIntent: paymentIntentId,
            refundId: refund.id,
            refundAmount: refund.amount / 100,
            refundedAt: refundTime,
            updatedAt: refundTime,
          },
          $unset: {
            paymentProcessing: '',
            paymentProcessingAt: '',
            paymentProcessingToken: '',
          },
        },
      );

      if (refundUpdate.modifiedCount !== 1) {
        const latestOrder = await orders().findOne({
          _id: orderId,
        });

        if (latestOrder?.status !== 'refunded') {
          throw new ServiceError(
            'Refund was submitted, but the order could not be synchronized.',
            500,
          );
        }
      }

      await syncRefundedPayment(orderId);
      await notifyOrderRefunded(order, 'duplicate_listing');
      return;
    } catch (error) {
      // Release our processing lock so Stripe can retry safely.
      await orders().updateOne(
        {
          _id: orderId,
          paymentProcessingToken: processingToken,
        },
        {
          $unset: {
            paymentProcessing: '',
            paymentProcessingAt: '',
            paymentProcessingToken: '',
          },
          $set: {
            updatedAt: new Date(),
          },
        },
      );

      throw error;
    }
  }

  /*
   * The listing belongs to this order.
   * Finalize the order atomically using our processing token.
   */
  const finalizedAt = new Date();

  const orderUpdate = await orders().updateOne(
    {
      _id: orderId,
      status: 'pending',
      paymentStatus: 'unpaid',
      paymentProcessingToken: processingToken,
    },
    {
      $set: {
        status: 'pending',
        paymentStatus: 'paid',
        paymentIntent: paymentIntentId,
        paidAt: finalizedAt,
        updatedAt: finalizedAt,
      },
      $unset: {
        paymentProcessing: '',
        paymentProcessingAt: '',
        paymentProcessingToken: '',
      },
    },
  );

  if (orderUpdate.modifiedCount !== 1) {
    const latestOrder = await orders().findOne({
      _id: orderId,
    });

    if (latestOrder?.paymentStatus === 'paid') {
      await syncPayment(orderId);
      await notifyOrderPaid(latestOrder);
      return;
    }

    /*
     * Release the listing only if this request still owns
     * the processing claim. Never release another order's listing.
     */
    const stillOwnsClaim = await orders().findOne({
      _id: orderId,
      paymentProcessingToken: processingToken,
    });

    if (stillOwnsClaim) {
      await listings().updateOne(
        {
          _id: order.listingId,
          soldOrderId: orderId,
        },
        {
          $set: {
            status: 'approved',
            updatedAt: new Date(),
          },
          $unset: {
            soldAt: '',
            soldTo: '',
            soldOrderId: '',
          },
        },
      );

      await orders().updateOne(
        {
          _id: orderId,
          paymentProcessingToken: processingToken,
        },
        {
          $unset: {
            paymentProcessing: '',
            paymentProcessingAt: '',
            paymentProcessingToken: '',
          },
          $set: {
            updatedAt: new Date(),
          },
        },
      );
    }

    throw new ServiceError(
      'Could not finalize the order. Please retry payment verification.',
      500,
    );
  }

  /*
   * Important:
   * If payment record synchronization fails, do not release
   * the listing. The order is already paid. A retry will
   * synchronize the payment record through the paid-order branch.
   */
  await syncPayment(orderId);
  await notifyOrderPaid(order);
}

/**
 * Mark an expired or failed Checkout Session as cancelled.
 */
export async function markCancelled(
  session: Stripe.Checkout.Session,
): Promise<void> {
  // Never cancel an order whose payment succeeded.
  if (session.payment_status === 'paid') {
    await markPaid(session);
    return;
  }

  const result = await orders().updateOne(
    {
      stripeSessionId: session.id,
      status: 'pending',
      paymentStatus: 'unpaid',
    },
    {
      $set: {
        status: 'cancelled',
        paymentStatus: 'failed',
        cancelledAt: new Date(),
        updatedAt: new Date(),
      },
    },
  );

  if (result.matchedCount > 0) {
    await recordFailedPayment(session);
    const cancelled = await orders().findOne({
      stripeSessionId: session.id,
    });
    if (cancelled) {
      await notifyOrderCancelled(cancelled);
    }
  }
}

/**
 * Refresh Checkout Session from Stripe.
 */
export async function syncCheckoutSession(
  sessionId: string,
): Promise<Stripe.Checkout.Session> {
  if (!sessionId?.trim()) {
    throw new ServiceError(
      'Checkout session ID is required.',
      400,
    );
  }

  const order = await orders().findOne({
    stripeSessionId: sessionId,
  });

  if (!order) {
    throw new ServiceError('Order not found.', 404);
  }

  const stripe = getStripe();

  const session = await stripe.checkout.sessions.retrieve(
    sessionId,
  );

  if (session.payment_status === 'paid') {
    await markPaid(session);
  } else if (session.status === 'expired') {
    await markCancelled(session);
  }

  return session;
}

/**
 * Handle a full Stripe refund event.
 */
export async function markRefundedFromCharge(
  charge: Stripe.Charge,
): Promise<void> {
  if (!charge.refunded) return;

  const paymentIntentId =
    typeof charge.payment_intent === 'string'
      ? charge.payment_intent
      : charge.payment_intent?.id;

  if (!paymentIntentId) return;

  const order = await orders().findOne({
    paymentIntent: paymentIntentId,
  });

  if (!order) return;

  const orderId = order._id as ObjectId;
  const now = new Date();

  const refundId =
    charge.refunds?.data?.[0]?.id ?? null;

  await orders().updateOne(
    {
      _id: orderId,
      paymentStatus: 'paid',
      status: {
        $in: [
          'pending',
          'confirmed',
          'shipped',
          'delivered',
        ],
      },
    },
    {
      $set: {
        status: 'refunded',
        paymentStatus: 'refunded',
        refundId,
        refundAmount: charge.amount_refunded / 100,
        refundedAt: now,
        updatedAt: now,
      },
      $unset: {
        paymentProcessing: '',
        paymentProcessingAt: '',
        paymentProcessingToken: '',
      },
    },
  );

  // Also synchronize when the order was already refunded.
  const latestOrder = await orders().findOne({
    _id: orderId,
  });

  if (latestOrder?.status === 'refunded') {
    await syncRefundedPayment(orderId);
    await notifyOrderRefunded(latestOrder, 'stripe');
  }
}

/**
 * Claim a Stripe webhook event exactly once.
 */
async function claimWebhookEvent(
  event: Stripe.Event,
): Promise<boolean> {
  const now = new Date();

  try {
    await webhookEvents().insertOne({
      id: event.id,
      type: event.type,
      status: 'processing',
      createdAt: now,
      updatedAt: now,
    });

    return true;
  } catch (error) {
    if (!isDuplicateKeyError(error)) {
      throw error;
    }
  }

  const staleBefore = new Date(
    now.getTime() - WEBHOOK_LOCK_TIMEOUT,
  );

  const reclaim = await webhookEvents().updateOne(
    {
      id: event.id,
      status: 'processing',
      updatedAt: { $lt: staleBefore },
    },
    {
      $set: {
        type: event.type,
        status: 'processing',
        updatedAt: now,
      },
    },
  );

  return reclaim.modifiedCount === 1;
}

/**
 * Handle verified Stripe webhook events.
 */
export async function handleStripeEvent(
  event: Stripe.Event,
): Promise<void> {
  const claimed = await claimWebhookEvent(event);

  if (!claimed) {
    return;
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session =
          event.data.object as Stripe.Checkout.Session;

        if (session.payment_status === 'paid') {
          await markPaid(session);
        }

        break;
      }

      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed': {
        const session =
          event.data.object as Stripe.Checkout.Session;

        await markCancelled(session);
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;

        await markRefundedFromCharge(charge);
        break;
      }

      default: {
        // Unknown events are retained for audit purposes.
        break;
      }
    }

    await webhookEvents().updateOne(
      {
        id: event.id,
        status: 'processing',
      },
      {
        $set: {
          status: 'processed',
          processedAt: new Date(),
          updatedAt: new Date(),
        },
      },
    );
  } catch (error) {
    // Allow Stripe to retry a failed webhook.
    await webhookEvents().deleteOne({
      id: event.id,
      status: 'processing',
    });

    throw error;
  }
}
