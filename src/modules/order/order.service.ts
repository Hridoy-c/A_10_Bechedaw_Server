import { ObjectId, type Document, type WithId } from 'mongodb';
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
import type { Request } from 'express';
import { syncCheckoutSession } from '../payment/payment.service.ts';
import { formatReview, reviews } from '../review/review.service.ts';

export const orders = () => db.collection('order');
const users = () => db.collection('user');

const ORDER_STATUSES = ['pending', 'paid', 'delivered', 'cancelled', 'refunded'] as const;
const SALE_STATUSES = ['paid', 'delivered', 'refunded'] as const;

export function toOrder(doc: WithId<Document>) {
  return {
    id: String(doc._id),
    listingId: String(doc.listingId ?? ''),
    title: String(doc.title ?? 'Order'),
    image: typeof doc.image === 'string' ? doc.image : null,
    total: Number(doc.total ?? 0),
    currency: String(doc.currency ?? 'bdt'),
    status: String(doc.status ?? 'pending'),
    delivery: doc.delivery ?? null,
    createdAt: doc.createdAt ?? null,
    paidAt: doc.paidAt ?? null,
    deliveredAt: doc.deliveredAt ?? null,
  };
}

async function loadUserNames(ids: unknown[]) {
  const validIds = Array.from(
    new Set(ids.map((v) => String(v ?? '')).filter((id) => ObjectId.isValid(id))),
  ).map((id) => new ObjectId(id));

  if (validIds.length === 0) return new Map<string, string>();

  const docs = await users()
    .find({ _id: { $in: validIds } }, { projection: { name: 1 } })
    .toArray();

  return new Map(
    docs.map((u) => [String(u._id), typeof u.name === 'string' && u.name.trim() ? u.name.trim() : 'User']),
  );
}

async function syncPendingOrders(ownerQuery: Document) {
  const pendingDocs = await orders()
    .find({
      ...ownerQuery,
      status: 'pending',
      stripeSessionId: { $type: 'string' },
    })
    .sort({ createdAt: -1 })
    .limit(5)
    .project({ stripeSessionId: 1 })
    .toArray();

  if (pendingDocs.length === 0) return;

  await Promise.all(
    pendingDocs.map((d) =>
      typeof d.stripeSessionId === 'string' ? syncCheckoutSession(d.stripeSessionId) : Promise.resolve(),
    ),
  );
}

/** GET /api/orders/my  (orders I bought) */
export async function listMyOrders(userId: string, query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const owner = ownerFilter(userId, ['buyerId', 'userId']);
  await syncPendingOrders(owner);

  // Pending orders are unpaid checkout attempts, so hide them.
  const filter: Document = { ...owner, status: { $ne: 'pending' } };

  const [docs, total] = await Promise.all([
    orders().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders().countDocuments(filter),
  ]);

  const orderIds = docs.map((d) => d._id);
  const reviewDocs = orderIds.length
    ? await reviews()
        .find({ orderId: { $in: orderIds } })
        .toArray()
    : [];
  const reviewByOrderId = new Map(reviewDocs.map((r) => [String(r.orderId), formatReview(r)]));

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),
      review: reviewByOrderId.get(String(doc._id)) ?? null,
    })),
    ...pageMeta(total, page, limit),
  };
}

/** GET /api/orders/sales  (orders for my listings) */
export async function listMySales(userId: string, query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const status = oneOf(query.status, SALE_STATUSES, 'status');
  const owner = ownerFilter(userId, ['sellerId']);
  await syncPendingOrders(owner);

  const filter: Document = {
    ...owner,
    status: status ?? { $nin: ['pending', 'cancelled'] },
  };

  const [docs, total] = await Promise.all([
    orders().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders().countDocuments(filter),
  ]);

  const buyerNames = await loadUserNames(docs.map((d) => d.buyerId));

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),
      buyerName: buyerNames.get(String(doc.buyerId ?? '')) ?? 'Buyer',
    })),
    ...pageMeta(total, page, limit),
  };
}

/** PATCH /api/orders/sales/:id/deliver  (seller marks a paid order as delivered) */
export async function markOrderDeliveredBySeller(sellerId: string, orderIdText: string) {
  const orderId = toObjectId(orderIdText);
  const existing = await orders().findOne({ _id: orderId });
  if (!existing) throw new ServiceError('Order not found.', 404);

  if (String(existing.sellerId) !== sellerId) {
    throw new ServiceError('You can only update your own sales.', 403);
  }

  if (existing.status === 'delivered') {
    return { order: toOrder(existing) };
  }
  if (existing.status !== 'paid') {
    throw new ServiceError('Only paid orders can be marked as delivered.', 409);
  }

  const now = new Date();
  await orders().updateOne(
    { _id: orderId },
    { $set: { status: 'delivered', deliveredAt: now, updatedAt: now } },
  );

  return {
    order: toOrder({ ...existing, status: 'delivered', deliveredAt: now, updatedAt: now }),
  };
}

/** GET /api/admin/orders  (all orders across the platform) */
export async function listAdminOrders(query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const status = oneOf(query.status, ORDER_STATUSES, 'status');
  const search = searchFilter(str(query.search), [
    'title',
    'delivery.fullName',
    'delivery.district',
    'delivery.area',
  ]);

  const and: Document[] = [];
  if (status) {
    and.push({ status });
  } else {
    and.push({ status: { $ne: 'pending' } });
  }
  if (Object.keys(search).length > 0) {
    and.push(search);
  }

  const filter: Document = and.length === 1 ? and[0] : { $and: and };

  const [docs, total, paidCount, deliveredCount, refundedCount] = await Promise.all([
    orders().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders().countDocuments(filter),
    orders().countDocuments({ status: 'paid' }),
    orders().countDocuments({ status: 'delivered' }),
    orders().countDocuments({ status: 'refunded' }),
  ]);

  const userNames = await loadUserNames([
    ...docs.map((d) => d.buyerId),
    ...docs.map((d) => d.sellerId),
  ]);

  return {
    data: docs.map((doc) => ({
      ...toOrder(doc),
      buyerName: userNames.get(String(doc.buyerId ?? '')) ?? 'Buyer',
      sellerName: userNames.get(String(doc.sellerId ?? '')) ?? 'Seller',
    })),
    stats: {
      total: paidCount + deliveredCount + refundedCount,
      paid: paidCount,
      delivered: deliveredCount,
      refunded: refundedCount,
    },
    ...pageMeta(total, page, limit),
  };
}

/** PATCH /api/admin/orders/:id/deliver  (admin marks a paid order as delivered) */
export async function markOrderDeliveredByAdmin(orderIdText: string) {
  const orderId = toObjectId(orderIdText);
  const existing = await orders().findOne({ _id: orderId });
  if (!existing) throw new ServiceError('Order not found.', 404);

  if (existing.status === 'delivered') {
    return { order: toOrder(existing) };
  }
  if (existing.status !== 'paid') {
    throw new ServiceError('Only paid orders can be marked as delivered.', 409);
  }

  const now = new Date();
  await orders().updateOne(
    { _id: orderId },
    { $set: { status: 'delivered', deliveredAt: now, updatedAt: now } },
  );

  return {
    order: toOrder({ ...existing, status: 'delivered', deliveredAt: now, updatedAt: now }),
  };
}

/** GET /api/orders/by-session/:sessionId  (success page, buyer only) */
export async function getOrderBySession(userId: string, sessionId: string) {
  if (!sessionId.startsWith('cs_')) throw new ServiceError('Order not found.', 404);

  const filter: Document = {
    stripeSessionId: sessionId,
    ...ownerFilter(userId, ['buyerId', 'userId']),
  };

  let doc = await orders().findOne(filter);
  if (!doc) throw new ServiceError('Order not found.', 404);

  if (doc.status === 'pending') {
    await syncCheckoutSession(sessionId);
    doc = (await orders().findOne(filter)) ?? doc;
  }

  return { order: toOrder(doc) };
}
