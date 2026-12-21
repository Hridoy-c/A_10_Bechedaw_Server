
import { ObjectId } from 'mongodb';
import type Stripe from 'stripe';

import { db } from '../../config/db.ts';
import { ServiceError } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';

const payments = () => db.collection('payments');
const orders = () => db.collection('order');
const users = () => db.collection('user');
const listings = () => db.collection('listing');

type Query = Record<string, unknown>;

type TransactionStatus = 'paid' | 'pending' | 'failed' | 'refunded';

const VALID_STATUSES: TransactionStatus[] = [
  'paid',
  'pending',
  'failed',
  'refunded',
];

function toId(value: unknown): ObjectId | null {
  if (value instanceof ObjectId) return value;

  if (typeof value !== 'string' || !ObjectId.isValid(value)) {
    return null;
  }

  return new ObjectId(value);
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function amount(value: unknown): number {
  const number = Number(value ?? 0);

  return Number.isFinite(number) ? number : 0;
}

function getPagination(query: Query) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));

  const limit = Math.min(
    100,
    Math.max(1, Math.floor(Number(query.limit) || 10)),
  );

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

function getDateFilter(query: Query) {
  const filter: Record<string, Date> = {};

  const from = stringValue(query.from ?? query.startDate);
  const to = stringValue(query.to ?? query.endDate);

  if (from) {
    const date = new Date(from);

    if (Number.isNaN(date.getTime())) {
      throw new ServiceError('Invalid start date.', 400);
    }

    filter.$gte = date;
  }

  if (to) {
    const date = new Date(to);

    if (Number.isNaN(date.getTime())) {
      throw new ServiceError('Invalid end date.', 400);
    }

    date.setHours(23, 59, 59, 999);
    filter.$lte = date;
  }

  if (
    filter.$gte &&
    filter.$lte &&
    filter.$gte > filter.$lte
  ) {
    throw new ServiceError(
      'Start date cannot be after end date.',
      400,
    );
  }

  return Object.keys(filter).length ? filter : undefined;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFilter(query: Query) {
  const filter: Record<string, unknown> = {};

  const status = stringValue(query.status).toLowerCase();
  const method = stringValue(query.method).toLowerCase();

  const dateFilter = getDateFilter(query);

  if (status) {
    if (!VALID_STATUSES.includes(status as TransactionStatus)) {
      throw new ServiceError('Invalid transaction status.', 400);
    }

    filter.status = status;
  }

  if (method) {
    filter.method = method;
  }

  if (dateFilter) {
    filter.createdAt = dateFilter;
  }

  const search = stringValue(query.search);

  if (search) {
    const regex = new RegExp(escapeRegex(search), 'i');

    filter.$or = [
      { transactionId: regex },
      { method: regex },
      { refundId: regex },
    ];
  }

  return filter;
}

function formatTransaction(payment: Record<string, any>) {
  return {
    id: payment._id?.toString(),

    transactionId: payment.transactionId ?? '',

    orderId: payment.orderId?.toString() ?? null,

    listingId: payment.listingId?.toString() ?? null,

    buyerId: payment.buyerId?.toString() ?? null,

    sellerId: payment.sellerId?.toString() ?? null,

    amount: amount(payment.amount),

    currency: String(payment.currency ?? 'bdt').toUpperCase(),

    method: payment.method ?? 'stripe',

    status: payment.status ?? 'pending',

    refundedAmount: amount(payment.refundedAmount),

    gatewayResponse: {
      sessionId: payment.gatewayResponse?.sessionId ?? null,

      paymentIntentId:
        payment.gatewayResponse?.paymentIntentId ?? null,

      refundId:
        payment.gatewayResponse?.refundId ??
        payment.refundId ??
        null,
    },

    paidAt: payment.paidAt ?? null,

    refundedAt: payment.refundedAt ?? null,

    createdAt: payment.createdAt ?? null,

    updatedAt: payment.updatedAt ?? null,

    refundStatus: payment.refundStatus ?? null,

    refundReason: payment.refundReason ?? null,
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
          id: buyer._id.toString(),
          name: buyer.name ?? buyer.fullName ?? '',
          email: buyer.email ?? '',
          image: buyer.image ?? buyer.imageUrl ?? null,
        }
      : null,

    seller: seller
      ? {
          id: seller._id.toString(),
          name: seller.name ?? seller.fullName ?? '',
          email: seller.email ?? '',
          image: seller.image ?? seller.imageUrl ?? null,
        }
      : null,

    listing: listing
      ? {
          id: listing._id.toString(),
          title: listing.title ?? '',
          image: Array.isArray(listing.images)
            ? listing.images[0] ?? null
            : null,
          price: amount(listing.price),
          status: listing.status ?? '',
        }
      : null,

    order: order
      ? {
          id: order._id.toString(),
          status: order.status ?? '',
          paymentStatus: order.paymentStatus ?? '',
          delivery: order.delivery ?? null,
          createdAt: order.createdAt ?? null,
          paidAt: order.paidAt ?? null,
          deliveredAt: order.deliveredAt ?? null,
        }
      : null,
  };
}

function getEmptyStats() {
  return {
    totalTransactions: 0,
    totalRevenue: 0,
    totalRefunded: 0,
    paidTransactions: 0,
    pendingTransactions: 0,
    failedTransactions: 0,
    refundedTransactions: 0,
  };
}

/**
 * GET /api/admin/transactions
 *
 * List real payment records with filters and pagination.
 */
export async function listTransactions(query: Query = {}) {
  const { page, limit, skip } = getPagination(query);

  const filter = buildFilter(query);

  const [documents, total, allStats] = await Promise.all([
    payments()
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    payments().countDocuments(filter),

    payments()
      .aggregate([
        { $match: filter },

        {
          $group: {
            _id: null,

            totalTransactions: { $sum: 1 },

            totalRevenue: {
              $sum: {
                $cond: [
                  { $eq: ['$status', 'paid'] },
                  { $ifNull: ['$amount', 0] },
                  0,
                ],
              },
            },

            totalRefunded: {
              $sum: { $ifNull: ['$refundedAmount', 0] },
            },

            paidTransactions: {
              $sum: {
                $cond: [{ $eq: ['$status', 'paid'] }, 1, 0],
              },
            },

            pendingTransactions: {
              $sum: {
                $cond: [{ $eq: ['$status', 'pending'] }, 1, 0],
              },
            },

            failedTransactions: {
              $sum: {
                $cond: [{ $eq: ['$status', 'failed'] }, 1, 0],
              },
            },

            refundedTransactions: {
              $sum: {
                $cond: [{ $eq: ['$status', 'refunded'] }, 1, 0],
              },
            },
          },
        },
      ])
      .toArray(),
  ]);

  const data = await Promise.all(
    documents.map(async (document) => {
      const transaction = formatTransaction(document);

      const related = await getRelatedData(document);

      return {
        ...transaction,
        buyer: related.buyer,
        seller: related.seller,
        listing: related.listing,
      };
    }),
  );

  const stats = allStats[0] ?? getEmptyStats();

  return {
    data,

    stats: {
      totalTransactions: stats.totalTransactions,
      totalRevenue: stats.totalRevenue,
      totalRefunded: stats.totalRefunded,
      paidTransactions: stats.paidTransactions,
      pendingTransactions: stats.pendingTransactions,
      failedTransactions: stats.failedTransactions,
      refundedTransactions: stats.refundedTransactions,
    },

    pageMeta: {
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
 * GET /api/admin/transactions/analytics
 *
 * Daily, weekly and monthly transaction analytics.
 */
export async function getAnalytics(query: Query = {}) {
  const period = stringValue(query.period).toLowerCase();

  if (
    period &&
    !['daily', 'weekly', 'monthly'].includes(period)
  ) {
    throw new ServiceError('Invalid analytics period.', 400);
  }

  const groupFormat =
    period === 'monthly'
      ? '%Y-%m'
      : period === 'weekly'
        ? '%G-W%V'
        : '%Y-%m-%d';

  const dateFilter = getDateFilter(query);

  const match: Record<string, unknown> = {};

  if (dateFilter) {
    match.createdAt = dateFilter;
  }

  const [series, summary] = await Promise.all([
    payments()
      .aggregate([
        { $match: match },

        {
          $match: {
            createdAt: { $type: 'date' },
          },
        },

        {
          $group: {
            _id: {
              $dateToString: {
                format: groupFormat,
                date: '$createdAt',
              },
            },

            transactions: { $sum: 1 },

            revenue: {
              $sum: {
                $cond: [
                  { $eq: ['$status', 'paid'] },
                  { $ifNull: ['$amount', 0] },
                  0,
                ],
              },
            },

            refunded: {
              $sum: { $ifNull: ['$refundedAmount', 0] },
            },
          },
        },

        { $sort: { _id: 1 } },
      ])
      .toArray(),

    payments()
      .aggregate([
        { $match: match },

        {
          $group: {
            _id: null,

            totalTransactions: { $sum: 1 },

            totalRevenue: {
              $sum: {
                $cond: [
                  { $eq: ['$status', 'paid'] },
                  { $ifNull: ['$amount', 0] },
                  0,
                ],
              },
            },

            totalRefunded: {
              $sum: { $ifNull: ['$refundedAmount', 0] },
            },

            successfulPayments: {
              $sum: {
                $cond: [{ $eq: ['$status', 'paid'] }, 1, 0],
              },
            },

            failedPayments: {
              $sum: {
                $cond: [{ $eq: ['$status', 'failed'] }, 1, 0],
              },
            },

            pendingPayments: {
              $sum: {
                $cond: [{ $eq: ['$status', 'pending'] }, 1, 0],
              },
            },

            refundedPayments: {
              $sum: {
                $cond: [{ $eq: ['$status', 'refunded'] }, 1, 0],
              },
            },
          },
        },
      ])
      .toArray(),
  ]);

  const totals = summary[0] ?? {
    totalTransactions: 0,
    totalRevenue: 0,
    totalRefunded: 0,
    successfulPayments: 0,
    failedPayments: 0,
    pendingPayments: 0,
    refundedPayments: 0,
  };

  return {
    series: series.map((item) => ({
      date: item._id,
      transactions: item.transactions,
      revenue: item.revenue,
      refunded: item.refunded,
    })),

    summary: totals,
  };
}

/**
 * GET /api/admin/transactions/:id
 *
 * Get transaction details and related records.
 */
export async function getTransaction(id: string) {
  const value = stringValue(id);

  if (!value) {
    throw new ServiceError('Transaction ID is required.', 400);
  }

  const objectId = toId(value);

  const filter: Record<string, unknown> = objectId
    ? {
        $or: [
          { _id: objectId },
          { transactionId: value },
        ],
      }
    : {
        transactionId: value,
      };

  const payment = await payments().findOne(filter);

  if (!payment) {
    throw new ServiceError('Transaction not found.', 404);
  }

  const transaction = formatTransaction(payment);

  const related = await getRelatedData(payment);

  let stripeDetails: Record<string, unknown> | null = null;

  const paymentIntentId =
    typeof payment.transactionId === 'string' &&
    payment.transactionId.startsWith('pi_')
      ? payment.transactionId
      : payment.gatewayResponse?.paymentIntentId;

  if (
    payment.method === 'stripe' &&
    typeof paymentIntentId === 'string' &&
    paymentIntentId.startsWith('pi_')
  ) {
    try {
      const stripe = getStripe();

      const intent = await stripe.paymentIntents.retrieve(
        paymentIntentId,
        {
          expand: ['latest_charge'],
        },
      );

      const latestCharge = intent.latest_charge;

      const charge =
        latestCharge && typeof latestCharge !== 'string'
          ? (latestCharge as Stripe.Charge)
          : null;

      stripeDetails = {
        paymentIntentId: intent.id,
        paymentIntentStatus: intent.status,
        paymentMethodTypes: intent.payment_method_types,
        receiptUrl: charge?.receipt_url ?? null,
        chargeId: charge?.id ?? null,
        amountReceived: intent.amount_received,
        currency: intent.currency,
      };
    } catch {
      stripeDetails = null;
    }
  }

  return {
    transaction: {
      ...transaction,
      ...related,
      stripeDetails,
    },
  };
}

/**
 * POST /api/admin/transactions/:id/refund
 *
 * Full Stripe refund with duplicate protection.
 */
export async function refundTransaction(
  id: string,
  adminId: string,
  body: Query = {},
) {
  if (!stringValue(adminId)) {
    throw new ServiceError('Admin authentication required.', 401);
  }

  const value = stringValue(id);

  if (!value) {
    throw new ServiceError('Transaction ID is required.', 400);
  }

  const objectId = toId(value);

  const filter: Record<string, unknown> = objectId
    ? {
        $or: [
          { _id: objectId },
          { transactionId: value },
        ],
      }
    : {
        transactionId: value,
      };

  const payment = await payments().findOne(filter);

  if (!payment) {
    throw new ServiceError('Transaction not found.', 404);
  }

  if (payment.status === 'refunded') {
    throw new ServiceError(
      'This transaction is already refunded.',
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
      'Refund is not supported for this payment method.',
      400,
    );
  }

  const paymentIntentId =
    typeof payment.transactionId === 'string' &&
    payment.transactionId.startsWith('pi_')
      ? payment.transactionId
      : payment.gatewayResponse?.paymentIntentId;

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
      'Linked order was not found.',
      404,
    );
  }

  const order = await orders().findOne({
    _id: orderId,
  });

  if (!order) {
    throw new ServiceError('Linked order was not found.', 404);
  }

  if (
    !['paid', 'confirmed', 'shipped', 'delivered'].includes(
      String(order.status),
    )
  ) {
    throw new ServiceError(
      'This order is not eligible for a refund.',
      400,
    );
  }

  const now = new Date();

  // Atomically claim the refund.
  const claim = await payments().updateOne(
    {
      _id: payment._id,
      status: 'paid',
      refundStatus: {
        $nin: ['processing', 'succeeded', 'pending'],
      },
    },
    {
      $set: {
        refundStatus: 'processing',
        refundRequestedAt: now,
        refundRequestedBy: adminId,
        updatedAt: now,
      },
    },
  );

  if (claim.modifiedCount !== 1) {
    throw new ServiceError(
      'A refund is already processing or has been completed.',
      409,
    );
  }

  const reason = stringValue(body.reason);

  let refund: Stripe.Refund;

  // Stripe request is kept separate from database updates.
  // A database error after Stripe succeeds must not mark
  // the refund as failed.
  try {
    const stripe = getStripe();

    refund = await stripe.refunds.create(
      {
        payment_intent: paymentIntentId,

        metadata: {
          adminId,
          orderId: orderId.toString(),
          adminReason: reason.slice(0, 500),
        },
      },
      {
        idempotencyKey:
          `bechedaw-admin-refund-${payment._id.toString()}`,
      },
    );
  } catch (error) {
    await payments().updateOne(
      {
        _id: payment._id,
        refundStatus: 'processing',
      },
      {
        $set: {
          refundStatus: 'failed',
          refundError: error instanceof Error
            ? error.message.slice(0, 500)
            : 'Stripe refund request failed.',
          updatedAt: new Date(),
        },
      },
    );

    throw new ServiceError(
      `Refund failed: ${
        error instanceof Error
          ? error.message
          : 'Unknown Stripe error.'
      }`,
      502,
    );
  }

  const completedAt = new Date();

  // Stripe can return pending or requires_action.
  // Keep the payment marked paid until Stripe confirms refund.
  if (refund.status !== 'succeeded') {
    await payments().updateOne(
      {
        _id: payment._id,
        refundStatus: 'processing',
      },
      {
        $set: {
          refundStatus: refund.status ?? 'pending',
          refundId: refund.id,
          updatedAt: completedAt,
          gatewayResponse: {
            ...(payment.gatewayResponse ?? {}),
            refundId: refund.id,
            paymentIntentId,
          },
        },
      },
    );

    return {
      success: false,
      message: 'Refund has been submitted and is awaiting confirmation.',
      refund: {
        id: refund.id,
        status: refund.status,
      },
    };
  }

  const refundedAmount = refund.amount / 100;

  // Update payment and preserve existing gateway response fields.
  await payments().updateOne(
    {
      _id: payment._id,
      refundStatus: 'processing',
    },
    {
      $set: {
        status: 'refunded',
        refundStatus: 'succeeded',
        refundId: refund.id,
        refundedAmount,
        refundedAt: completedAt,
        refundReason: reason || null,
        refundedBy: adminId,
        updatedAt: completedAt,
        gatewayResponse: {
          ...(payment.gatewayResponse ?? {}),
          refundId: refund.id,
          paymentIntentId,
        },
      },
    },
  );

  // Update the linked order as well.
  await orders().updateOne(
    {
      _id: orderId,
      status: {
        $in: ['paid', 'confirmed', 'shipped', 'delivered'],
      },
    },
    {
      $set: {
        status: 'refunded',
        paymentStatus: 'refunded',
        refundId: refund.id,
        refundAmount: refundedAmount,
        refundedAt: completedAt,
        refundedBy: adminId,
        updatedAt: completedAt,
      },
    },
  );

  return {
    success: true,
    message: 'Payment refunded successfully.',
    refund: {
      id: refund.id,
      status: refund.status,
      amount: refundedAmount,
      currency: refund.currency.toUpperCase(),
      createdAt: completedAt,
    },
  };
}
