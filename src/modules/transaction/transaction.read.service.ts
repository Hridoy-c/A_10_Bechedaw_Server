import { ObjectId } from 'mongodb';
import type Stripe from 'stripe';

import { db } from '../../config/db.ts';
import { ServiceError } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';

type Doc = Record<string, any>;
type Query = Record<string, unknown>;
type Status = 'paid' | 'pending' | 'failed' | 'refunded';

const payments = () => db.collection('payments');
const orders = () => db.collection('order');
const users = () => db.collection('user');
const listings = () => db.collection('listing');

/** Raw DB status values behind each status shown in the UI. */
const STATUS_VALUES: Record<Status, string[]> = {
  paid: ['paid', 'succeeded'],
  pending: ['pending', 'processing'],
  failed: ['failed', 'canceled', 'cancelled', 'expired'],
  refunded: ['refunded'],
};

const REFUNDABLE_ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered'];
const DHAKA_OFFSET = 6 * 60 * 60 * 1000;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (v: unknown) => {
  if (!v) return null;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const toId = (v: unknown) => {
  if (v instanceof ObjectId) return v;
  return typeof v === 'string' && ObjectId.isValid(v) ? new ObjectId(v) : null;
};
const toStatus = (v: unknown): Status =>
  (Object.keys(STATUS_VALUES) as Status[]).find((s) => STATUS_VALUES[s].includes(String(v))) ??
  'pending';

function paymentIntentOf(p: Doc): string | null {
  const id =
    p.gatewayResponse?.paymentIntentId ??
    p.paymentIntentId ??
    (text(p.transactionId).startsWith('pi_') ? p.transactionId : null);
  return typeof id === 'string' ? id : null;
}

async function findByIds(collection: ReturnType<typeof users>, ids: unknown[]) {
  const objectIds = ids.map(toId).filter((id): id is ObjectId => id !== null);
  const docs = objectIds.length
    ? await collection.find({ _id: { $in: objectIds } }).toArray()
    : [];
  return new Map<string, Doc>(docs.map((d) => [String(d._id), d]));
}

function party(id: unknown, user: Doc | undefined) {
  return {
    id: id ? String(id) : '',
    name: user?.name || user?.fullName || 'Unknown user',
    email: user?.email ?? null,
    image: user?.image ?? user?.imageUrl ?? null,
    phone: user?.phone ?? null,
  };
}

/** Joins orders, users and listings in batches (no per-row queries). */
async function toTransactions(records: Doc[]) {
  const orderMap = await findByIds(orders(), records.map((p) => p.orderId));

  const rows = records.map((p) => {
    const order = orderMap.get(String(p.orderId));
    return {
      p,
      order,
      buyerId: p.buyerId ?? order?.buyerId,
      sellerId: p.sellerId ?? order?.sellerId,
      listingId: p.listingId ?? order?.listingId,
    };
  });

  const [userMap, listingMap] = await Promise.all([
    findByIds(users(), rows.flatMap((r) => [r.buyerId, r.sellerId])),
    findByIds(listings(), rows.map((r) => r.listingId)),
  ]);

  return rows.map(({ p, order, buyerId, sellerId, listingId }) => {
    const listing = listingMap.get(String(listingId));
    const image = listing?.images?.[0];
    const status = toStatus(p.status);

    return {
      order,
      transaction: {
        id: String(p._id),
        transactionId: p.transactionId ?? String(p._id),
        orderId: p.orderId ? String(p.orderId) : '',
        orderNumber: order?.orderNumber ?? (p.orderId ? String(p.orderId) : '—'),
        listingId: listingId ? String(listingId) : '',
        productName: listing?.title ?? order?.listingTitle ?? 'Deleted listing',
        productImage: (typeof image === 'string' ? image : image?.url) ?? null,
        amount: num(p.amount),
        currency: p.currency ?? 'bdt',
        method: 'stripe' as const,
        status,
        orderStatus: order?.status ?? '',
        buyer: party(buyerId, userMap.get(String(buyerId))),
        seller: party(sellerId, userMap.get(String(sellerId))),
        createdAt: iso(p.createdAt),
        paidAt: iso(p.paidAt),
        gateway: {
          sessionId: p.gatewayResponse?.sessionId ?? p.sessionId ?? null,
          paymentIntentId: paymentIntentOf(p),
        },
        refund:
          status === 'refunded' || p.refundStatus
            ? {
                amount: num(p.refundedAmount ?? p.refundAmount),
                refundId: p.refundId ?? p.gatewayResponse?.refundId ?? null,
                status: p.refundStatus ?? null,
                reason: p.refundReason || null,
                refundedAt: iso(p.refundedAt),
              }
            : null,
      },
    };
  });
}

async function buildFilter(query: Query) {
  const and: Doc[] = [];

  const status = text(query.status) as Status;
  if (STATUS_VALUES[status]) and.push({ status: { $in: STATUS_VALUES[status] } });
  if (text(query.method)) and.push({ method: text(query.method) });

  const createdAt: Doc = {};
  const from = text(query.from);
  const to = text(query.to);
  if (iso(from)) createdAt.$gte = new Date(`${from}T00:00:00+06:00`);
  if (iso(to)) createdAt.$lte = new Date(`${to}T23:59:59.999+06:00`);
  if (Object.keys(createdAt).length) and.push({ createdAt });

  const search = text(query.search);
  if (search) {
    const pattern = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(pattern, 'i');

    const [matchedUsers, matchedOrders] = await Promise.all([
      users().find({ $or: [{ name: regex }, { email: regex }] }).project({ _id: 1 }).toArray(),
      orders().find({ orderNumber: regex }).project({ _id: 1 }).toArray(),
    ]);
    // IDs may be stored as ObjectId or string
    const both = (docs: Doc[]) => docs.flatMap((d) => [d._id, String(d._id)]);

    and.push({
      $or: [
        { transactionId: regex },
        { buyerId: { $in: both(matchedUsers) } },
        { sellerId: { $in: both(matchedUsers) } },
        { orderId: { $in: both(matchedOrders) } },
        {
          $expr: {
            $regexMatch: {
              input: { $toString: { $ifNull: ['$orderId', ''] } },
              regex: pattern,
              options: 'i',
            },
          },
        },
      ],
    });
  }

  return and.length ? { $and: and } : {};
}

async function getStats() {
  const groups = await payments()
    .aggregate([
      { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } },
    ])
    .toArray();

  const stats = {
    total: 0,
    paid: 0,
    pending: 0,
    failed: 0,
    refunded: 0,
    totalRevenue: 0,
    pendingAmount: 0,
    refundedAmount: 0,
    successRate: 0,
  };

  for (const group of groups) {
    const status = toStatus(group._id);
    stats.total += group.count;
    stats[status] += group.count;
    if (status === 'paid') stats.totalRevenue += num(group.amount);
    if (status === 'pending') stats.pendingAmount += num(group.amount);
    if (status === 'refunded') stats.refundedAmount += num(group.amount);
  }

  if (stats.total) {
    stats.successRate = Math.round(((stats.paid + stats.refunded) / stats.total) * 100);
  }

  return stats;
}

export async function listTransactions(query: Query = {}) {
  const page = Math.max(Math.floor(num(query.page)) || 1, 1);
  const limit = Math.min(Math.max(Math.floor(num(query.limit)) || 10, 1), 500);
  const direction = query.sort === 'oldest' ? 1 : -1;
  const filter = await buildFilter(query);

  const [records, total, stats] = await Promise.all([
    payments()
      .find(filter)
      .sort({ createdAt: direction, _id: direction })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    payments().countDocuments(filter),
    getStats(),
  ]);

  const rows = await toTransactions(records);

  return {
    data: rows.map((r) => r.transaction),
    stats,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
}

export async function getAnalytics(query: Query = {}) {
  const range = query.range === 'daily' || query.range === 'weekly' ? query.range : 'monthly';
  const count = range === 'daily' ? 30 : 12;

  // Dates are shifted to Bangladesh time, then read with UTC methods
  const now = new Date(Date.now() + DHAKA_OFFSET);
  const [y, m, d] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];

  const starts = Array.from({ length: count }, (_, i) => {
    const back = count - 1 - i;
    if (range === 'monthly') return Date.UTC(y, m - back, 1);
    if (range === 'daily') return Date.UTC(y, m, d - back);
    return Date.UTC(y, m, d - back * 7 - 6);
  });

  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    ...(range === 'monthly'
      ? { month: 'short', year: '2-digit' }
      : { day: 'numeric', month: 'short' }),
  });

  const series = starts.map((start) => ({
    label: format.format(start),
    start: new Date(start - DHAKA_OFFSET).toISOString(),
    revenue: 0,
    payments: 0,
    refunded: 0,
  }));

  const since = new Date(starts[0]! - DHAKA_OFFSET);
  const records = await payments()
    .find({
      $or: [
        { createdAt: { $gte: since } },
        { paidAt: { $gte: since } },
        { refundedAt: { $gte: since } },
      ],
    })
    .toArray();

  const bucketOf = (value: unknown) => {
    const time = new Date(value as string).getTime() + DHAKA_OFFSET;
    if (!(time >= starts[0]!)) return undefined;
    return series[starts.filter((start) => time >= start).length - 1];
  };

  let refunds = 0;

  for (const p of records) {
    const status = toStatus(p.status);

    if (status === 'paid') {
      const bucket = bucketOf(p.paidAt ?? p.createdAt);
      if (bucket) {
        bucket.revenue += num(p.amount);
        bucket.payments += 1;
      }
    }

    if (status === 'refunded') {
      const bucket = bucketOf(p.refundedAt ?? p.createdAt);
      if (bucket) {
        bucket.refunded += num(p.refundedAmount ?? p.amount);
        refunds += 1;
      }
    }
  }

  const sum = (key: 'revenue' | 'payments' | 'refunded') =>
    series.reduce((total, item) => total + item[key], 0);
  const revenue = sum('revenue');
  const paymentCount = sum('payments');

  return {
    range,
    series,
    summary: {
      revenue,
      payments: paymentCount,
      averagePayment: paymentCount ? revenue / paymentCount : 0,
      refundedAmount: sum('refunded'),
      refunds,
    },
  };
}

async function getStripeInfo(paymentIntentId: string | null) {
  const empty = {
    available: false,
    paymentIntentStatus: null as string | null,
    chargeId: null as string | null,
    receiptUrl: null as string | null,
    card: null as { brand: string; last4: string; expMonth: number; expYear: number } | null,
    outcome: null as {
      type: string | null;
      message: string | null;
      networkStatus: string | null;
    } | null,
    failureMessage: null as string | null,
    refunds: [] as {
      id: string;
      amount: number;
      status: string | null;
      reason: string | null;
      createdAt: string;
    }[],
  };

  if (!paymentIntentId?.startsWith('pi_')) return empty;

  try {
    const stripe = getStripe();
    const [intent, refunds] = await Promise.all([
      stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] }),
      stripe.refunds.list({ payment_intent: paymentIntentId }),
    ]);

    const charge =
      typeof intent.latest_charge === 'object'
        ? (intent.latest_charge as Stripe.Charge | null)
        : null;
    const card = charge?.payment_method_details?.card;

    return {
      available: true,
      paymentIntentStatus: intent.status,
      chargeId: charge?.id ?? null,
      receiptUrl: charge?.receipt_url ?? null,
      card: card
        ? {
            brand: card.brand ?? '',
            last4: card.last4 ?? '',
            expMonth: card.exp_month,
            expYear: card.exp_year,
          }
        : null,
      outcome: charge?.outcome
        ? {
            type: charge.outcome.type ?? null,
            message: charge.outcome.seller_message ?? null,
            networkStatus: charge.outcome.network_status ?? null,
          }
        : null,
      failureMessage:
        intent.last_payment_error?.message ?? charge?.failure_message ?? null,
      refunds: refunds.data.map((r) => ({
        id: r.id,
        amount: r.amount / 100,
        status: r.status ?? null,
        reason: r.reason ?? null,
        createdAt: new Date(r.created * 1000).toISOString(),
      })),
    };
  } catch {
    // Show local data even if Stripe lookup fails
    return empty;
  }
}

export async function getTransaction(id: string) {
  const paymentId = toId(id);
  if (!paymentId) throw new ServiceError('Invalid transaction ID.', 400);

  const payment = await payments().findOne({ _id: paymentId });
  if (!payment) throw new ServiceError('Transaction not found.', 404);

  const [row] = await toTransactions([payment]);
  const { transaction, order } = row!;
  const stripe = await getStripeInfo(transaction.gateway.paymentIntentId);

  return {
    transaction: {
      ...transaction,
      subtotal: num(order?.subtotal ?? transaction.amount),
      platformFee: num(order?.platformFee),
      shippingFee: num(order?.shippingFee ?? order?.deliveryFee),
      delivery: order?.delivery ?? null,
      stripe,
      // Same conditions as refundTransaction()
      canRefund:
        payment.status === 'paid' &&
        payment.method === 'stripe' &&
        Boolean(transaction.gateway.paymentIntentId?.startsWith('pi_')) &&
        order?.paymentStatus === 'paid' &&
        REFUNDABLE_ORDER_STATUSES.includes(String(order?.status)) &&
        !['processing', 'pending', 'succeeded'].includes(payment.refundStatus),
    },
  };
}