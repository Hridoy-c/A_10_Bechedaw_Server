
import { ObjectId, type Document, type WithId } from 'mongodb';
import type { Request } from 'express';

import { db } from '../../config/db.ts';
import {
  getPage,
  oneOf,
  ownerFilter,
  pageMeta,
  searchFilter,
  ServiceError,
  str,
  toObjectId,
} from '../../lib/admin-helpers.ts';

import { syncCheckoutSession } from '../payment/payment.service.ts';
import { formatReview, reviews } from '../review/review.service.ts';

export const orders = () => db.collection('order');

const users = () => db.collection('user');

const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;

const SALE_STATUSES = [
  'pending',
  'confirmed',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;

function isPaidOrder(doc: Document): boolean {
  return doc.paymentStatus === 'paid';
}

function visiblePaidOrdersFilter(): Document {
  return {
    $or: [
      { status: { $ne: 'pending' } },
      { status: 'pending', paymentStatus: 'paid' },
    ],
  };
}

export function toOrder(doc: WithId<Document>) {
  return {
    id: String(doc._id),
    listingId: String(doc.listingId ?? ''),
    buyerId: String(doc.buyerId ?? ''),
    sellerId: String(doc.sellerId ?? ''),
    title: String(doc.title ?? 'Order'),
    image: typeof doc.image === 'string' ? doc.image : null,
    total: Number(doc.total ?? 0),
    currency: String(doc.currency ?? 'bdt'),
    status: String(doc.status ?? 'pending'),
    paymentStatus: String(doc.paymentStatus ?? 'unpaid'),
    method: String(doc.method ?? 'stripe'),
    delivery: doc.delivery ?? null,
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
    paidAt: doc.paidAt ?? null,
    confirmedAt: doc.confirmedAt ?? null,
    shippedAt: doc.shippedAt ?? null,
    deliveredAt: doc.deliveredAt ?? null,
    cancelledAt: doc.cancelledAt ?? null,
    refundedAt: doc.refundedAt ?? null,
  };
}

async function loadUserNames(ids: unknown[]) {
  const validIds = Array.from(
    new Set(
      ids
        .map((value) => String(value ?? ''))
        .filter((id) => ObjectId.isValid(id)),
    ),
  ).map((id) => new ObjectId(id));

  if (validIds.length === 0) {
    return new Map<string, string>();
  }

  const docs = await users()
    .find(
      { _id: { $in: validIds } },
      { projection: { name: 1, email: 1 } },
    )
    .toArray();

  return new Map(
    docs.map((user) => [
      String(user._id),
      typeof user.name === 'string' && user.name.trim()
        ? user.name.trim()
        : 'User',
    ]),
  );
}

async function syncPendingOrders(ownerQuery: Document) {
  const pendingDocs = await orders()
    .find({
      ...ownerQuery,
      status: 'pending',
      paymentStatus: 'unpaid',
      stripeSessionId: { $type: 'string' },
    })
    .sort({ createdAt: -1 })
    .limit(5)
    .project({ stripeSessionId: 1 })
    .toArray();

  if (pendingDocs.length === 0) return;

  await Promise.all(
    pendingDocs.map((doc) =>
      typeof doc.stripeSessionId === 'string'
        ? syncCheckoutSession(doc.stripeSessionId).catch((error: unknown) => {
            // A temporary Stripe/network failure should not break order listing.
            console.error('[orders] Could not sync checkout session:', error);
          })
        : Promise.resolve(),
    ),
  );
}

/**
 * GET /api/orders/my
 * Orders purchased by the authenticated buyer.
 */
export async function listMyOrders(
  userId: string,
  query: Request['query'],
) {
  const { page, limit, skip } = getPage(query);

  const owner = ownerFilter(userId, ['buyerId', 'userId']);

  await syncPendingOrders(owner);

  const filter: Document = {
    ...owner,
    ...visiblePaidOrdersFilter(),
  };

  const [docs, total] = await Promise.all([
    orders()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    orders().countDocuments(filter),
  ]);

  const orderIds = docs.map((doc) => doc._id);

  const reviewDocs = orderIds.length
    ? await reviews()
        .find({ orderId: { $in: orderIds } })
        .toArray()
    : [];

  const reviewByOrderId = new Map(
    reviewDocs.map((review) => [
      String(review.orderId),
      formatReview(review),
    ]),
  );

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),
      review: reviewByOrderId.get(String(doc._id)) ?? null,
    })),
    ...pageMeta(total, page, limit),
  };
}

/**
 * GET /api/orders/sales
 * Orders received by the authenticated seller.
 */
export async function listMySales(
  userId: string,
  query: Request['query'],
) {
  const { page, limit, skip } = getPage(query);

  const status = oneOf(query.status, SALE_STATUSES, 'status');

  const owner = ownerFilter(userId, ['sellerId']);

  await syncPendingOrders(owner);

  const filter: Document = {
    ...owner,
    ...visiblePaidOrdersFilter(),
    ...(status ? { status } : {}),
  };

  const [docs, total] = await Promise.all([
    orders()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    orders().countDocuments(filter),
  ]);

  const buyerNames = await loadUserNames(
    docs.map((doc) => doc.buyerId),
  );

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),
      buyerName:
        buyerNames.get(String(doc.buyerId ?? '')) ?? 'Buyer',
    })),
    ...pageMeta(total, page, limit),
  };
}

/**
 * Seller confirms a paid pending order.
 *
 * PATCH /api/orders/sales/:id/confirm
 */
/**
 * Seller confirms a paid pending order.
 *
 * PATCH /api/orders/sales/:id/confirm
 */
export async function confirmOrderBySeller(
  sellerId: string,
  orderIdText: string,
) {
  const orderId = toObjectId(orderIdText);
  const now = new Date();

  // Support both string and ObjectId seller IDs.
  const sellerConditions: Document[] = [
    { sellerId },
  ];

  if (ObjectId.isValid(sellerId)) {
    sellerConditions.push({
      sellerId: new ObjectId(sellerId),
    });
  }

  const result = await orders().updateOne(
    {
      _id: orderId,
      status: 'pending',
      paymentStatus: 'paid',
      $or: sellerConditions,
    },
    {
      $set: {
        status: 'confirmed',
        confirmedAt: now,
        updatedAt: now,
      },
    },
  );

  if (result.modifiedCount !== 1) {
    const existing = await orders().findOne({
      _id: orderId,
    });

    if (!existing) {
      throw new ServiceError('Order not found.', 404);
    }

    if (String(existing.sellerId) !== sellerId) {
      throw new ServiceError(
        'You can only confirm your own sales.',
        403,
      );
    }

    if (existing.status === 'confirmed') {
      return {
        order: toOrder(existing),
      };
    }

    if (existing.paymentStatus !== 'paid') {
      throw new ServiceError(
        `This order cannot be confirmed because payment status is "${existing.paymentStatus ?? 'unpaid'}".`,
        409,
      );
    }

    if (existing.status !== 'pending') {
      throw new ServiceError(
        `This order cannot be confirmed because its current status is "${existing.status}". Only pending orders can be confirmed.`,
        409,
      );
    }

    throw new ServiceError(
      'Could not confirm this order. Please refresh and try again.',
      409,
    );
  }

  const updated = await orders().findOne({
    _id: orderId,
  });

  if (!updated) {
    throw new ServiceError('Order not found.', 404);
  }

  return {
    order: toOrder(updated),
  };
}
/**
 * Seller marks a confirmed order as shipped.
 *
 * PATCH /api/orders/sales/:id/ship
 */
export async function shipOrderBySeller(
  sellerId: string,
  orderIdText: string,
) {
  const orderId = toObjectId(orderIdText);

  const now = new Date();

  const result = await orders().updateOne(
    {
      _id: orderId,
      sellerId,
      status: 'confirmed',
      paymentStatus: 'paid',
    },
    {
      $set: {
        status: 'shipped',
        shippedAt: now,
        updatedAt: now,
      },
    },
  );

  if (result.modifiedCount !== 1) {
    const existing = await orders().findOne({
      _id: orderId,
    });

    if (!existing) {
      throw new ServiceError('Order not found.', 404);
    }

    if (String(existing.sellerId) !== sellerId) {
      throw new ServiceError(
        'You can only ship your own sales.',
        403,
      );
    }

    if (existing.status === 'shipped') {
      return { order: toOrder(existing) };
    }

    if (existing.status !== 'confirmed') {
      throw new ServiceError(
        'Only confirmed orders can be marked as shipped.',
        409,
      );
    }

    if (!isPaidOrder(existing)) {
      throw new ServiceError(
        'This order has not been paid.',
        409,
      );
    }

    throw new ServiceError(
      'Could not update the order.',
      409,
    );
  }

  const updated = await orders().findOne({ _id: orderId });

  if (!updated) {
    throw new ServiceError('Order not found.', 404);
  }

  return { order: toOrder(updated) };
}

/**
 * Buyer confirms that the shipped order has been delivered.
 *
 * PATCH /api/orders/my/:id/confirm-delivery
 */
export async function confirmDeliveryByBuyer(
  buyerId: string,
  orderIdText: string,
) {
  const orderId = toObjectId(orderIdText);

  const now = new Date();

  const result = await orders().updateOne(
    {
      _id: orderId,
      buyerId,
      status: 'shipped',
      paymentStatus: 'paid',
    },
    {
      $set: {
        status: 'delivered',
        deliveredAt: now,
        updatedAt: now,
      },
    },
  );

  if (result.modifiedCount !== 1) {
    const existing = await orders().findOne({
      _id: orderId,
    });

    if (!existing) {
      throw new ServiceError('Order not found.', 404);
    }

    if (String(existing.buyerId) !== buyerId) {
      throw new ServiceError(
        'You can only confirm delivery for your own orders.',
        403,
      );
    }

    if (existing.status === 'delivered') {
      return { order: toOrder(existing) };
    }

    if (existing.status !== 'shipped') {
      throw new ServiceError(
        'Only shipped orders can be marked as delivered.',
        409,
      );
    }

    if (!isPaidOrder(existing)) {
      throw new ServiceError(
        'This order has not been paid.',
        409,
      );
    }

    throw new ServiceError(
      'Could not confirm delivery.',
      409,
    );
  }

  const updated = await orders().findOne({ _id: orderId });

  if (!updated) {
    throw new ServiceError('Order not found.', 404);
  }

  return { order: toOrder(updated) };
}

/**
 * GET /api/admin/orders
 * Admin can monitor all paid orders.
 */

/**
 * GET /api/admin/orders
 * Admin can filter orders by buyer, seller, status and search.
 */
export async function listAdminOrders(
  query: Request["query"],
) {
  const { page, limit, skip } = getPage(query);

  const status = oneOf(query.status, ORDER_STATUSES, "status");

  // View Orders: filter by buyer/user ID.
  const userId = str(query.userId);

  // View Sales: filter by seller ID.
  const sellerId = str(query.sellerId);

  const search = searchFilter(str(query.search), [
    "title",
    "delivery.name",
    "delivery.phone",
    "delivery.address",
    "delivery.city",
    "delivery.district",
    "delivery.area",
  ]);

  const conditions: Document[] = [
    visiblePaidOrdersFilter(),
  ];

  if (status) {
    conditions.push({ status });
  }

  if (userId) {
    conditions.push({
      $or: [
        { buyerId: userId },
        { userId },
      ],
    });
  }

  if (sellerId) {
    conditions.push({ sellerId });
  }

  if (Object.keys(search).length > 0) {
    conditions.push(search);
  }

  const filter: Document = { $and: conditions };

  const [
    docs,
    total,
    pendingCount,
    confirmedCount,
    shippedCount,
    deliveredCount,
    cancelledCount,
    refundedCount,
  ] = await Promise.all([
    orders()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    orders().countDocuments(filter),

    orders().countDocuments({
      status: "pending",
      paymentStatus: "paid",
    }),

    orders().countDocuments({ status: "confirmed" }),

    orders().countDocuments({ status: "shipped" }),

    orders().countDocuments({ status: "delivered" }),

    orders().countDocuments({
      status: "cancelled",
      paymentStatus: "paid",
    }),

    orders().countDocuments({ status: "refunded" }),
  ]);

  const userNames = await loadUserNames([
    ...docs.map((doc) => doc.buyerId),
    ...docs.map((doc) => doc.sellerId),
  ]);

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),

      buyerName:
        userNames.get(String(doc.buyerId ?? "")) ?? "Buyer",

      sellerName:
        userNames.get(String(doc.sellerId ?? "")) ?? "Seller",
    })),

    stats: {
      total:
        pendingCount +
        confirmedCount +
        shippedCount +
        deliveredCount +
        cancelledCount +
        refundedCount,

      pending: pendingCount,
      confirmed: confirmedCount,
      shipped: shippedCount,
      delivered: deliveredCount,
      cancelled: cancelledCount,
      refunded: refundedCount,
    },

    ...pageMeta(total, page, limit),
  };
}


/**
 * GET /api/orders/by-session/:sessionId
 * Checkout success page. Buyer ownership is required.
 */
export async function getOrderBySession(
  userId: string,
  sessionId: string,
) {
  if (!sessionId.startsWith('cs_')) {
    throw new ServiceError('Order not found.', 404);
  }

  const filter: Document = {
    stripeSessionId: sessionId,
    ...ownerFilter(userId, ['buyerId', 'userId']),
  };

  let doc = await orders().findOne(filter);

  if (!doc) {
    throw new ServiceError('Order not found.', 404);
  }

  if (
    doc.status === 'pending' &&
    doc.paymentStatus === 'unpaid'
  ) {
    await syncCheckoutSession(sessionId);
    doc = (await orders().findOne(filter)) ?? doc;
  }

  return { order: toOrder(doc) };
}
