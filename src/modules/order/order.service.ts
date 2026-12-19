import { ObjectId, type Document, type WithId } from 'mongodb';
import { db } from '../../config/db.ts';
import { getPage, pageMeta, ServiceError, toObjectId } from '../../lib/admin-helpers.ts';
import type { Request } from 'express';

export const orders = () => db.collection('order');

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
  };
}

/** GET /api/orders/my  (orders I bought) */
export async function listMyOrders(userId: string, query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  // Pending orders are unpaid checkout attempts, so hide them.
  const filter = { buyerId: toObjectId(userId), status: { $ne: 'pending' } };

  const [docs, total] = await Promise.all([
    orders().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders().countDocuments(filter),
  ]);
  return { data: docs.map(toOrder), ...pageMeta(total, page, limit) };
}

/** GET /api/orders/sales  (orders for my listings) */
export async function listMySales(userId: string, query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const filter = { sellerId: toObjectId(userId), status: { $nin: ['pending', 'cancelled'] } };

  const [docs, total] = await Promise.all([
    orders().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders().countDocuments(filter),
  ]);
  return { data: docs.map(toOrder), ...pageMeta(total, page, limit) };
}

/** GET /api/orders/by-session/:sessionId  (success page, buyer only) */
export async function getOrderBySession(userId: string, sessionId: string) {
  if (!sessionId.startsWith('cs_')) throw new ServiceError('Order not found.', 404);

  const doc = await orders().findOne({
    stripeSessionId: sessionId,
    buyerId: new ObjectId(userId),
  });
  if (!doc) throw new ServiceError('Order not found.', 404);
  return { order: toOrder(doc) };
}