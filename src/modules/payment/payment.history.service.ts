import type { Request } from 'express';
import { ObjectId, type Document } from 'mongodb';

import { db } from '../../config/db.ts';
import {
  getPage,
  ownerFilter,
  pageMeta,
  ServiceError,
} from '../../lib/admin-helpers.ts';
import {
  buyerPaidOrdersFilter,
  formatBuyerPayment,
  formatPaymentReceipt,
} from './payment.history.logic.ts';

const orders = () => db.collection('order');
const payments = () => db.collection('payments');

async function loadPaidPaymentRecords(
  userId: string,
  orderIds: Array<ObjectId | string>,
): Promise<Map<string, Document>> {
  if (orderIds.length === 0) return new Map();

  const variants = orderIds.flatMap((id) => [id, String(id)]);
  const docs = await payments()
    .find({
      $and: [
        ownerFilter(userId, ['buyerId']),
        { orderId: { $in: variants } },
        { status: 'paid' },
      ],
    })
    .toArray();

  return new Map(docs.map((doc) => [String(doc.orderId ?? ''), doc]));
}

/** GET /api/payments/my — paid-only, buyer-owned payment history. */
export async function listBuyerPayments(
  userId: string,
  query: Request['query'],
) {
  const { page, limit, skip } = getPage(query);
  const filter = buyerPaidOrdersFilter(userId);

  const [docs, total] = await Promise.all([
    orders()
      .find(filter)
      .sort({ paidAt: -1, createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    orders().countDocuments(filter),
  ]);

  const paymentByOrder = await loadPaidPaymentRecords(
    userId,
    docs.map((doc) => doc._id),
  );

  return {
    data: docs.map((doc) =>
      formatBuyerPayment(doc, paymentByOrder.get(String(doc._id)) ?? null),
    ),
    ...pageMeta(total, page, limit),
  };
}

/** GET /api/payments/my/:orderId/receipt — owner-scoped paid receipt summary. */
export async function getBuyerPaymentReceipt(
  userId: string,
  orderIdText: string,
) {
  if (!ObjectId.isValid(orderIdText)) {
    throw new ServiceError('Receipt not found.', 404);
  }

  const order = await orders().findOne({
    $and: [
      { _id: new ObjectId(orderIdText) },
      ownerFilter(userId, ['buyerId', 'userId']),
      { paymentStatus: 'paid' },
    ],
  });

  if (!order) {
    throw new ServiceError('Receipt not found.', 404);
  }

  const payment = await payments().findOne({
    $and: [
      ownerFilter(userId, ['buyerId']),
      { orderId: { $in: [order._id, String(order._id)] } },
      { status: 'paid' },
    ],
  });

  return { receipt: formatPaymentReceipt(order, payment ?? null) };
}
