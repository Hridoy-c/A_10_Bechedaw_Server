
import { ObjectId } from 'mongodb';
import type Stripe from 'stripe';

import { db } from '../../config/db.ts';
import { ServiceError } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';
import { notifyOrderRefunded } from '../notification/notification.events.ts';

const payments = () => db.collection('payments');
const orders = () => db.collection('order');
const users = () => db.collection('user');
const listings = () => db.collection('listing');

type Query = Record<string, unknown>;

type RefundBody = {
  reason?: string;
};

const REFUNDABLE_ORDER_STATUSES = [
  'pending',
  'confirmed',
  'shipped',
  'delivered',
];

function toId(value: unknown): ObjectId | null {
  if (value instanceof ObjectId) return value;

  if (typeof value !== 'string' || !ObjectId.isValid(value)) {
    return null;
  }

  return new ObjectId(value);
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();

  if (typeof value === 'number') return String(value);

  return '';
}

function amount(value: unknown): number {
  const result = Number(value);

  return Number.isFinite(result) ? result : 0;
}

function getPage(value: unknown, fallback: number): number {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }

  return Math.floor(parsed);
}

function getDate(value: unknown): Date | null {
  const text = stringValue(value);

  if (!text) return null;

  const date = new Date(text);

  return Number.isNaN(date.getTime()) ? null : date;
}

function getDateFilter(query: Query): Record<string, unknown> {
  const createdAt: Record<string, Date> = {};

  const startDate = getDate(query.startDate ?? query.from);
  const endDate = getDate(query.endDate ?? query.to);

  if (startDate) {
    createdAt.$gte = startDate;
  }

  if (endDate) {
    endDate.setHours(23, 59, 59, 999);
    createdAt.$lte = endDate;
  }

  return Object.keys(createdAt).length
    ? { createdAt }
    : {};
}

function buildTransactionFilter(query: Query): Record<string, unknown> {
  const filter: Record<string, unknown> = {
    ...getDateFilter(query),
  };

  const status = stringValue(query.status);
  const method = stringValue(query.method);
  const search = stringValue(query.search);

  if (status && status !== 'all') {
    filter.status = status;
  }

  if (method && method !== 'all') {
    filter.method = method;
  }

  const buyerId = toId(query.buyerId);
  const sellerId = toId(query.sellerId);
  const orderId = toId(query.orderId);

  if (buyerId) filter.buyerId = buyerId;
  if (sellerId) filter.sellerId = sellerId;
  if (orderId) filter.orderId = orderId;

  if (search) {
    const regex = new RegExp(
      search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      'i',
    );

    filter.$or = [
      { transactionId: regex },
      { method: regex },
      { currency: regex },
      { refundId: regex },
    ];
  }

  return filter;
}

function formatTransaction(payment: Record<string, any>) {
  const gatewayResponse = payment.gatewayResponse ?? {};

  return {
    id: String(payment._id),
    _id: String(payment._id),

    transactionId: payment.transactionId ?? null,
    orderId: payment.orderId
      ? String(payment.orderId)
      : null,

    listingId: payment.listingId
      ? String(payment.listingId)
      : null,

    buyerId: payment.buyerId
      ? String(payment.buyerId)
      : null,

    sellerId: payment.sellerId
      ? String(payment.sellerId)
      : null,

    amount: amount(payment.amount),
    currency: payment.currency ?? 'bdt',
    method: payment.method ?? 'stripe',
    status: payment.status ?? 'pending',

    refundedAmount: amount(payment.refundedAmount),
    refundStatus: payment.refundStatus ?? null,
    refundReason: payment.refundReason ?? null,
    refundId: payment.refundId ?? gatewayResponse.refundId ?? null,

    gatewayResponse,

    sessionId:
      gatewayResponse.sessionId ??
      payment.sessionId ??
      null,

    paymentIntentId:
      gatewayResponse.paymentIntentId ??
      payment.paymentIntentId ??
      (typeof payment.transactionId === 'string' &&
      payment.transactionId.startsWith('pi_')
        ? payment.transactionId
        : null),

    paidAt: payment.paidAt ?? null,
    refundedAt: payment.refundedAt ?? null,
    createdAt: payment.createdAt ?? null,
    updatedAt: payment.updatedAt ?? null,
  };
}

async function getRelatedData(payment: Record<string, any>) {
  const buyerId = toId(payment.buyerId);
  const sellerId = toId(payment.sellerId);
  const listingId = toId(payment.listingId);
  const orderId = toId(payment.orderId);

  const [buyer, seller, listing, order] = await Promise.all([
    buyerId ? users().findOne({ _id: buyerId }) : null,
    sellerId ? users().findOne({ _id: sellerId }) : null,
    listingId ? listings().findOne({ _id: listingId }) : null,
    orderId ? orders().findOne({ _id: orderId }) : null,
  ]);

  return {
    buyer: buyer
      ? {
          id: String(buyer._id),
          name: buyer.name ?? buyer.fullName ?? '',
          email: buyer.email ?? '',
          image: buyer.image ?? buyer.imageUrl ?? '',
        }
      : null,

    seller: seller
      ? {
          id: String(seller._id),
          name: seller.name ?? seller.fullName ?? '',
          email: seller.email ?? '',
          image: seller.image ?? seller.imageUrl ?? '',
          businessName: seller.businessName ?? '',
        }
      : null,

    listing: listing
      ? {
          id: String(listing._id),
          title: listing.title ?? '',
          price: amount(listing.price),
          images: Array.isArray(listing.images)
            ? listing.images
            : [],
          status: listing.status ?? '',
        }
      : null,

    order: order
      ? {
          id: String(order._id),
          status: order.status ?? '',
          paymentStatus: order.paymentStatus ?? '',
          total: amount(order.total),
          currency: order.currency ?? 'bdt',
          createdAt: order.createdAt ?? null,
          delivery: order.delivery ?? null,
        }
      : null,
  };
}

/**
 * List transactions with pagination, search and filters.
 */
export async function listTransactions(query: Query = {}) {
  const page = getPage(query.page, 1);
  const limit = Math.min(getPage(query.limit, 10), 100);
  const skip = (page - 1) * limit;

  const filter = buildTransactionFilter(query);

  const [records, total] = await Promise.all([
    payments()
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    payments().countDocuments(filter),
  ]);

  const data = records.map((payment) =>
    formatTransaction(payment as Record<string, any>),
  );

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1,
    },
  };
}

/**
 * Admin transaction analytics.
 */
export async function getAnalytics(query: Query = {}) {
  const dateFilter = getDateFilter(query);

  const [statusStats, methodStats, totals, dailyStats] =
    await Promise.all([
      payments()
        .aggregate([
          { $match: dateFilter },
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
              amount: { $sum: '$amount' },
            },
          },
        ])
        .toArray(),

      payments()
        .aggregate([
          { $match: dateFilter },
          {
            $group: {
              _id: '$method',
              count: { $sum: 1 },
              amount: { $sum: '$amount' },
            },
          },
        ])
        .toArray(),

      payments()
        .aggregate([
          { $match: dateFilter },
          {
            $group: {
              _id: null,
              totalTransactions: { $sum: 1 },

              totalAmount: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'paid'] },
                    '$amount',
                    0,
                  ],
                },
              },

              totalRefunded: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'refunded'] },
                    {
                      $ifNull: [
                        '$refundedAmount',
                        '$amount',
                      ],
                    },
                    0,
                  ],
                },
              },

              paidCount: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'paid'] },
                    1,
                    0,
                  ],
                },
              },

              pendingCount: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'pending'] },
                    1,
                    0,
                  ],
                },
              },

              failedCount: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'failed'] },
                    1,
                    0,
                  ],
                },
              },

              refundedCount: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'refunded'] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ])
        .toArray(),

      payments()
        .aggregate([
          { $match: dateFilter },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$createdAt',
                },
              },
              transactions: { $sum: 1 },
              amount: {
                $sum: {
                  $cond: [
                    { $eq: ['$status', 'paid'] },
                    '$amount',
                    0,
                  ],
                },
              },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
    ]);

  const summary = totals[0] ?? {
    totalTransactions: 0,
    totalAmount: 0,
    totalRefunded: 0,
    paidCount: 0,
    pendingCount: 0,
    failedCount: 0,
    refundedCount: 0,
  };

  return {
    summary: {
      totalTransactions: summary.totalTransactions ?? 0,
      totalAmount: summary.totalAmount ?? 0,
      totalRefunded: summary.totalRefunded ?? 0,
      paidCount: summary.paidCount ?? 0,
      pendingCount: summary.pendingCount ?? 0,
      failedCount: summary.failedCount ?? 0,
      refundedCount: summary.refundedCount ?? 0,
    },

    statusStats: statusStats.map((item) => ({
      status: item._id ?? 'unknown',
      count: item.count ?? 0,
      amount: item.amount ?? 0,
    })),

    methodStats: methodStats.map((item) => ({
      method: item._id ?? 'unknown',
      count: item.count ?? 0,
      amount: item.amount ?? 0,
    })),

    dailyStats: dailyStats.map((item) => ({
      date: item._id,
      transactions: item.transactions ?? 0,
      amount: item.amount ?? 0,
    })),
  };
}

/**
 * Get one transaction with buyer, seller, listing and order details.
 */
export async function getTransaction(id: string) {
  const paymentId = toId(id);

  if (!paymentId) {
    throw new ServiceError('Invalid transaction ID.', 400);
  }

  const payment = await payments().findOne({
    _id: paymentId,
  });

  if (!payment) {
    throw new ServiceError('Transaction not found.', 404);
  }

  const formatted = formatTransaction(
    payment as Record<string, any>,
  );

  const related = await getRelatedData(
    payment as Record<string, any>,
  );

  let stripeDetails: Record<string, unknown> | null = null;

  const gatewayResponse = payment.gatewayResponse ?? {};

  const paymentIntentId =
    gatewayResponse.paymentIntentId ??
    payment.paymentIntentId ??
    (typeof payment.transactionId === 'string' &&
    payment.transactionId.startsWith('pi_')
      ? payment.transactionId
      : null);

  if (
    payment.method === 'stripe' &&
    typeof paymentIntentId === 'string' &&
    paymentIntentId.startsWith('pi_')
  ) {
    try {
      const stripe = getStripe();

      const intent = await stripe.paymentIntents.retrieve(
        paymentIntentId,
      );

      stripeDetails = {
        id: intent.id,
        status: intent.status,
        amount: intent.amount,
        currency: intent.currency,
        created: intent.created,
        receiptEmail: intent.receipt_email,
        latestCharge:
          typeof intent.latest_charge === 'string'
            ? intent.latest_charge
            : intent.latest_charge?.id ?? null,
      };
    } catch {
      // Keep the local transaction available if Stripe lookup fails.
      stripeDetails = null;
    }
  }

  return {
    ...formatted,
    ...related,
    stripeDetails,
  };
}

/**
 * Admin full refund.
 *
 * A paid order can still have status=pending.
 * Payment status is the source of truth for refund eligibility.
 */
export async function refundTransaction(
  id: string,
  adminId: string,
  body: RefundBody = {},
) {
  const paymentId = toId(id);
  const adminObjectId = toId(adminId);

  if (!paymentId) {
    throw new ServiceError('Invalid transaction ID.', 400);
  }

  if (!adminObjectId) {
    throw new ServiceError('Invalid administrator account.', 401);
  }

  const admin = await users().findOne({
    _id: adminObjectId,
  });

  if (!admin || admin.role !== 'admin') {
    throw new ServiceError(
      'Only administrators can refund transactions.',
      403,
    );
  }

  const payment = await payments().findOne({
    _id: paymentId,
  });

  if (!payment) {
    throw new ServiceError('Transaction not found.', 404);
  }

  if (payment.status === 'refunded') {
    throw new ServiceError(
      'This transaction has already been refunded.',
      409,
    );
  }

  if (payment.status !== 'paid') {
    throw new ServiceError(
      'Only successful payments can be refunded.',
      400,
    );
  }

  if (payment.method !== 'stripe') {
    throw new ServiceError(
      'Refund is currently supported only for Stripe payments.',
      400,
    );
  }

  const gatewayResponse = payment.gatewayResponse ?? {};

  const paymentIntentId =
    gatewayResponse.paymentIntentId ??
    payment.paymentIntentId ??
    (typeof payment.transactionId === 'string' &&
    payment.transactionId.startsWith('pi_')
      ? payment.transactionId
      : null);

  if (
    typeof paymentIntentId !== 'string' ||
    !paymentIntentId.startsWith('pi_')
  ) {
    throw new ServiceError(
      'A valid Stripe PaymentIntent was not found.',
      400,
    );
  }

  const orderId = toId(payment.orderId);

  if (!orderId) {
    throw new ServiceError(
      'The order associated with this payment was not found.',
      404,
    );
  }

  const order = await orders().findOne({
    _id: orderId,
  });

  if (!order) {
    throw new ServiceError('Associated order not found.', 404);
  }

  if (
    !REFUNDABLE_ORDER_STATUSES.includes(
      String(order.status),
    ) ||
    order.paymentStatus !== 'paid'
  ) {
    throw new ServiceError(
      'This order is not eligible for a refund.',
      400,
    );
  }

  const reason = stringValue(body.reason).slice(0, 500);

  /*
   * Atomic refund claim prevents two administrators or
   * repeated requests from creating duplicate refunds.
   */
  const claim = await payments().updateOne(
    {
      _id: paymentId,
      status: 'paid',
      refundStatus: { $nin: ['processing', 'pending', 'succeeded'] },
    },
    {
      $set: {
        refundStatus: 'processing',
        refundReason: reason,
        refundRequestedBy: adminObjectId,
        refundRequestedAt: new Date(),
        updatedAt: new Date(),
      },
    },
  );

  if (claim.modifiedCount !== 1) {
    throw new ServiceError(
      'A refund is already being processed or this transaction is no longer refundable.',
      409,
    );
  }

  const stripe = getStripe();

  try {
    const refund: Stripe.Refund = await stripe.refunds.create(
      {
        payment_intent: paymentIntentId,
        reason: 'requested_by_customer',
        metadata: {
          paymentId: paymentId.toString(),
          orderId: orderId.toString(),
          adminId: adminObjectId.toString(),
          reason,
        },
      },
      {
        idempotencyKey:
          `bechedaw-admin-refund-${paymentId.toString()}`,
      },
    );

    const now = new Date();

    if (
      refund.status === 'pending' ||
      refund.status === 'requires_action'
    ) {
      await payments().updateOne(
        {
          _id: paymentId,
          refundStatus: 'processing',
        },
        {
          $set: {
            refundStatus: 'pending',
            refundId: refund.id,
            refundAmount: refund.amount / 100,
            updatedAt: now,
          },
        },
      );

      return {
        success: true,
        message: 'Refund request submitted and is pending.',
        refundStatus: refund.status,
        refundId: refund.id,
      };
    }

    if (refund.status !== 'succeeded') {
      await payments().updateOne(
        {
          _id: paymentId,
          refundStatus: 'processing',
        },
        {
          $set: {
            refundStatus: 'failed',
            refundId: refund.id,
            updatedAt: now,
          },
        },
      );

      throw new ServiceError(
        'Stripe did not complete the refund.',
        502,
      );
    }

    /*
     * Synchronize the payment record.
     */
    await payments().updateOne(
      {
        _id: paymentId,
        refundStatus: 'processing',
      },
      {
        $set: {
          status: 'refunded',
          refundStatus: 'succeeded',
          refundId: refund.id,
          refundedAmount: refund.amount / 100,
          refundReason: reason,
          refundedAt: now,
          refundedBy: adminObjectId,
          updatedAt: now,

          gatewayResponse: {
            ...gatewayResponse,
            refundId: refund.id,
            refundStatus: refund.status,
            paymentIntentId,
          },
        },
      },
    );

    /*
     * Synchronize the order.
     *
     * pending + paid is a valid successful-payment state.
     */
    const orderUpdate = await orders().updateOne(
      {
        _id: orderId,
        paymentStatus: 'paid',
        status: {
          $in: REFUNDABLE_ORDER_STATUSES,
        },
      },
      {
        $set: {
          status: 'refunded',
          paymentStatus: 'refunded',
          refundId: refund.id,
          refundAmount: refund.amount / 100,
          refundedAt: now,
          refundedBy: adminObjectId,
          updatedAt: now,
        },
      },
    );

    if (orderUpdate.modifiedCount !== 1) {
      const latestOrder = await orders().findOne({
        _id: orderId,
      });

      if (latestOrder?.paymentStatus !== 'refunded') {
        throw new ServiceError(
          'Stripe refund succeeded, but the order record could not be synchronized. Check the transaction before retrying.',
          500,
        );
      }
    }

    const refundedOrder = await orders().findOne({ _id: orderId });
    if (refundedOrder) {
      await notifyOrderRefunded(refundedOrder, 'admin');
    }

    return {
      success: true,
      message: 'Transaction refunded successfully.',
      refundStatus: refund.status,
      refundId: refund.id,
      refundedAmount: refund.amount / 100,
      transactionId: payment.transactionId,
      orderId: orderId.toString(),
    };
  } catch (error) {
    /*
     * Do not overwrite a successful or pending refund.
     * A Stripe refund may already have been submitted.
     */
    const latestPayment = await payments().findOne({
      _id: paymentId,
    });

    if (latestPayment?.refundStatus === 'processing') {
      await payments().updateOne(
        {
          _id: paymentId,
          refundStatus: 'processing',
        },
        {
          $set: {
            refundStatus: 'failed',
            refundError:
              error instanceof Error
                ? error.message
                : 'Unknown refund error',
            updatedAt: new Date(),
          },
        },
      );
    }

    throw error;
  }
}
