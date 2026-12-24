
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
import {
  notifyOrderConfirmed,
  notifyOrderDelivered,
  notifyOrderShipped,
} from '../notification/notification.events.ts';
import { formatReview, reviews } from '../review/review.service.ts';
import {
  adminOrderStatsPipeline,
  buildAdminOrderFilter,
  getAdminDeliveryBlockReason,
  getOrderTransitionBlockReason,
  isOrderOwnedBy,
  isOrderTransitionIdempotent,
  mapAdminOrderStats,
  ORDER_STATUSES,
  visiblePaidOrdersFilter,
} from './order.query.ts';

export const orders = () => db.collection('order');

const users = () => db.collection('user');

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

async function loadSellerSummary(sellerId: unknown) {
  const id = String(sellerId ?? '');
  if (!ObjectId.isValid(id)) {
    return { id, name: 'Seller', businessName: null, image: null };
  }

  const seller = await users().findOne(
    { _id: new ObjectId(id) },
    { projection: { name: 1, businessName: 1, image: 1 } },
  );

  const name =
    typeof seller?.name === 'string' && seller.name.trim()
      ? seller.name.trim()
      : 'Seller';
  const businessName =
    typeof seller?.businessName === 'string' && seller.businessName.trim()
      ? seller.businessName.trim()
      : null;
  const image =
    typeof seller?.image === 'string' && seller.image.trim()
      ? seller.image
      : null;

  return { id, name, businessName, image };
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

const filter: Document = { $and: [owner, visiblePaidOrdersFilter()] };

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
 * GET /api/orders/my/:id
 * Buyer order detail. Ownership is enforced in the database query.
 */
export async function getMyOrder(userId: string, orderIdText: string) {
  const orderId = toObjectId(orderIdText);

  const filter: Document = { $and: [
  { _id: orderId },
  ownerFilter(userId, ['buyerId', 'userId']),
  visiblePaidOrdersFilter(),
] };

  const doc = await orders().findOne(filter);
  if (!doc) {
    throw new ServiceError('Order not found.', 404);
  }

  const [seller, review] = await Promise.all([
    loadSellerSummary(doc.sellerId),
    reviews().findOne({ orderId: doc._id }),
  ]);

  return {
    order: {
      ...toOrder(doc),
      sellerName: seller.businessName ?? seller.name,
      seller,
      review: review ? formatReview(review) : null,
    },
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

  const status = oneOf(query.status, ORDER_STATUSES, 'status');

  const owner = ownerFilter(userId, ['sellerId']);

  await syncPendingOrders(owner);

  const filter: Document = { $and: [
  owner, visiblePaidOrdersFilter(), ...(status ? [{ status }] : []),
] };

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
export async function confirmOrderBySeller(
  sellerId: string,
  orderIdText: string,
) {
  const orderId = toObjectId(orderIdText);
  const now = new Date();

  const result = await orders().updateOne(
    {
      _id: orderId,
      status: 'pending',
      paymentStatus: 'paid',
      ...ownerFilter(sellerId, ['sellerId']),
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

    if (!isOrderOwnedBy(existing, ['sellerId'], sellerId)) {
      throw new ServiceError(
        'You can only confirm your own sales.',
        403,
      );
    }

    if (isOrderTransitionIdempotent(existing, 'confirm-sale')) {
      return {
        order: toOrder(existing),
      };
    }

    const blockReason = getOrderTransitionBlockReason(existing, 'confirm-sale');
    if (blockReason) {
      throw new ServiceError(blockReason.message, blockReason.status);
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

  await notifyOrderConfirmed(updated);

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
      status: 'confirmed',
      paymentStatus: 'paid',
      ...ownerFilter(sellerId, ['sellerId']),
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

    if (!isOrderOwnedBy(existing, ['sellerId'], sellerId)) {
      throw new ServiceError(
        'You can only ship your own sales.',
        403,
      );
    }

    if (isOrderTransitionIdempotent(existing, 'ship-sale')) {
      return { order: toOrder(existing) };
    }

    const blockReason = getOrderTransitionBlockReason(existing, 'ship-sale');
    if (blockReason) {
      throw new ServiceError(blockReason.message, blockReason.status);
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

  await notifyOrderShipped(updated);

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
      status: 'shipped',
      paymentStatus: 'paid',
      ...ownerFilter(buyerId, ['buyerId', 'userId']),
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

    if (!isOrderOwnedBy(existing, ['buyerId', 'userId'], buyerId)) {
      throw new ServiceError(
        'You can only confirm delivery for your own orders.',
        403,
      );
    }

    if (isOrderTransitionIdempotent(existing, 'confirm-delivery')) {
      return { order: toOrder(existing) };
    }

    const blockReason = getOrderTransitionBlockReason(
      existing,
      'confirm-delivery',
    );
    if (blockReason) {
      throw new ServiceError(blockReason.message, blockReason.status);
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

  await notifyOrderDelivered(updated, 'seller', 'buyer');

  return { order: toOrder(updated) };
}

/**
 * Admin marks a paid order as delivered.
 *
 * PATCH /api/admin/orders/:id/deliver
 */
export async function deliverOrderByAdmin(orderIdText: string) {
  const orderId = toObjectId(orderIdText);

  const existing = await orders().findOne({ _id: orderId });

  if (!existing) {
    throw new ServiceError('Order not found.', 404);
  }

  if (existing.status === 'delivered') {
    return { order: toOrder(existing) };
  }

  const blockReason = getAdminDeliveryBlockReason(existing);

  if (blockReason) {
    throw new ServiceError(blockReason, 409);
  }

  const now = new Date();

  const result = await orders().updateOne(
    {
      _id: orderId,
      paymentStatus: 'paid',
      status: { $in: ['pending', 'confirmed', 'shipped'] },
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
    const latest = await orders().findOne({ _id: orderId });

    if (!latest) {
      throw new ServiceError('Order not found.', 404);
    }

    if (latest.status === 'delivered') {
      return { order: toOrder(latest) };
    }

    throw new ServiceError(
      getAdminDeliveryBlockReason(latest) ??
        'Could not mark this order as delivered.',
      409,
    );
  }

  const updated = await orders().findOne({ _id: orderId });

  if (!updated) {
    throw new ServiceError('Order not found.', 404);
  }

  await Promise.all([
    notifyOrderDelivered(updated, 'buyer', 'admin'),
    notifyOrderDelivered(updated, 'seller', 'admin'),
  ]);

  return { order: toOrder(updated) };
}

async function findUserIdsMatching(search: string): Promise<ObjectId[]> {
  const filter = searchFilter(search, ['name', 'email']);

  if (Object.keys(filter).length === 0) return [];

  const docs = await users()
    .find(filter, { projection: { _id: 1 } })
    .toArray();

  return docs
    .map((doc) => doc._id)
    .filter((id): id is ObjectId => id instanceof ObjectId);
}

/**
 * GET /api/admin/orders
 * Admin can filter orders by buyer, seller, status and search.
 * Statistics are scoped to the same active filters as the order list.
 */
export async function listAdminOrders(
  query: Request['query'],
) {
  const { page, limit, skip } = getPage(query);

  const status = oneOf(query.status, ORDER_STATUSES, 'status');
  const userId = str(query.userId);
  const sellerId = str(query.sellerId);
  const search = str(query.search);

  const matchedUserIds = search
    ? await findUserIdsMatching(search)
    : [];

  const filter = buildAdminOrderFilter({
    status,
    userId,
    sellerId,
    search,
    matchedUserIds,
  });

  const [docs, total, statsResults] = await Promise.all([
    orders()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    orders().countDocuments(filter),

    orders()
      .aggregate([
        { $match: filter },
        ...adminOrderStatsPipeline(),
      ])
      .toArray(),
  ]);

  const userNames = await loadUserNames([
    ...docs.map((doc) => doc.buyerId),
    ...docs.map((doc) => doc.sellerId),
  ]);

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),

      buyerName:
        userNames.get(String(doc.buyerId ?? '')) ?? 'Buyer',

      sellerName:
        userNames.get(String(doc.sellerId ?? '')) ?? 'Seller',
    })),

    stats: mapAdminOrderStats(statsResults[0]),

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
