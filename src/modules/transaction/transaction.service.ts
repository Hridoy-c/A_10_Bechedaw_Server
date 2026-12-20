import type { Request } from 'express';
import { ObjectId, type Document, type WithId } from 'mongodb';
import type Stripe from 'stripe';
import { db } from '../../config/db.ts';
import { oneOf, getPage, pageMeta, ServiceError, str, toObjectId } from '../../lib/admin-helpers.ts';
import { getStripe } from '../../lib/stripe.ts';

// No separate "payments" collection: every Stripe checkout lives on the existing
// "order" document, so a transaction is a view over an order.
const orders = () => db.collection('order');
const users = () => db.collection('user');

const STATUSES = ['paid', 'pending', 'failed', 'refunded'] as const;
const METHODS = ['stripe'] as const;
const SORTS = ['newest', 'oldest'] as const;
const RANGES = ['daily', 'weekly', 'monthly'] as const;

type PaymentStatus = (typeof STATUSES)[number];
const PAID_ORDER_STATUSES = ['paid', 'delivered'];

const STATUS_MATCH: Record<PaymentStatus, Document> = {
  paid: { status: { $in: PAID_ORDER_STATUSES } },
  pending: { status: 'pending' },
  failed: { status: 'cancelled' },
  refunded: { status: 'refunded' },
};

function paymentStatusOf(orderStatus: unknown): PaymentStatus {
  switch (orderStatus) {
    case 'paid':
    case 'delivered':
      return 'paid';
    case 'refunded':
      return 'refunded';
    case 'cancelled':
      return 'failed';
    default:
      return 'pending';
  }
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null;
const txnId = (id: string) => `TXN-${id.slice(-8).toUpperCase()}`;
const ordId = (id: string) => `ORD-${id.slice(-8).toUpperCase()}`;

function mixedIds(values: unknown[]) {
  const out: Array<string | ObjectId> = [];
  for (const value of values) {
    const text = String(value ?? '');
    if (!text) continue;
    out.push(text);
    if (ObjectId.isValid(text)) out.push(new ObjectId(text));
  }
  return out;
}

async function loadUsers(ids: unknown[]) {
  const objectIds = [...new Set(ids.map((v) => String(v ?? '')).filter((id) => ObjectId.isValid(id)))].map(
    (id) => new ObjectId(id),
  );
  if (objectIds.length === 0) return new Map<string, Document>();

  const docs = await users()
    .find({ _id: { $in: objectIds } }, { projection: { name: 1, email: 1, image: 1, phone: 1 } })
    .toArray();
  return new Map(docs.map((doc) => [String(doc._id), doc as Document]));
}

function party(id: unknown, map: Map<string, Document>, fallback: string) {
  const key = String(id ?? '');
  const user = map.get(key);
  return {
    id: key,
    name: typeof user?.name === 'string' && user.name.trim() ? user.name.trim() : fallback,
    email: typeof user?.email === 'string' ? user.email : null,
    image: typeof user?.image === 'string' ? user.image : null,
    phone: typeof user?.phone === 'string' ? user.phone : null,
  };
}

function toTransaction(doc: WithId<Document>, userMap: Map<string, Document>) {
  const id = String(doc._id);
  const status = paymentStatusOf(doc.status);
  const total = Number(doc.total ?? 0);

  return {
    id,
    transactionId: txnId(id),
    orderId: id,
    orderNumber: ordId(id),
    listingId: String(doc.listingId ?? ''),
    productName: String(doc.title ?? 'Order'),
    productImage: typeof doc.image === 'string' ? doc.image : null,
    amount: total,
    currency: String(doc.currency ?? 'bdt'),
    method: 'stripe' as const,
    status,
    orderStatus: String(doc.status ?? 'pending'),
    buyer: party(doc.buyerId, userMap, 'Buyer'),
    seller: party(doc.sellerId, userMap, 'Seller'),
    createdAt: iso(doc.createdAt),
    paidAt: iso(doc.paidAt),
    gateway: {
      sessionId: typeof doc.stripeSessionId === 'string' ? doc.stripeSessionId : null,
      paymentIntentId: typeof doc.paymentIntent === 'string' ? doc.paymentIntent : null,
    },
    refund:
      status === 'refunded'
        ? {
            amount: Number(doc.refundAmount ?? total),
            refundId: typeof doc.refundId === 'string' ? doc.refundId : null,
            status: typeof doc.refundStatus === 'string' ? doc.refundStatus : 'succeeded',
            reason: typeof doc.refundReason === 'string' ? doc.refundReason : null,
            refundedAt: iso(doc.refundedAt) ?? iso(doc.updatedAt),
          }
        : null,
  };
}

/* --------------------------------- filters --------------------------------- */

function dateParam(value: unknown, name: string, endOfDay: boolean) {
  const text = str(value);
  if (!text) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00.000Z`))) {
    throw new ServiceError(`"${name}" must be a YYYY-MM-DD date.`, 400);
  }
  return new Date(`${text}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
}

async function searchClause(search: string): Promise<Document> {
  const rx = new RegExp(escapeRegex(search), 'i');
  const idPart = escapeRegex(search.replace(/^(txn|ord)-/i, ''));

  const matched = await users().find({ name: rx }, { projection: { _id: 1 } }).limit(200).toArray();
  const userIds = mixedIds(matched.map((u) => u._id));

  const or: Document[] = [
    { title: rx },
    { stripeSessionId: rx },
    { paymentIntent: rx },
    { $expr: { $regexMatch: { input: { $toString: '$_id' }, regex: idPart, options: 'i' } } },
  ];
  if (userIds.length) or.push({ buyerId: { $in: userIds } }, { sellerId: { $in: userIds } });
  return { $or: or };
}

async function buildFilter(query: Request['query']): Promise<Document> {
  const and: Document[] = [];

  const status = oneOf(query.status, STATUSES, 'status');
  if (status) and.push(STATUS_MATCH[status]);

  oneOf(query.method, METHODS, 'payment method'); // Stripe is the only gateway

  const from = dateParam(query.from, 'from', false);
  const to = dateParam(query.to, 'to', true);
  if (from && to && from > to) throw new ServiceError('"from" must be before "to".', 400);
  if (from || to) and.push({ createdAt: { ...(from && { $gte: from }), ...(to && { $lte: to }) } });

  const search = str(query.search)?.slice(0, 100);
  if (search) and.push(await searchClause(search));

  return and.length ? { $and: and } : {};
}

/* ---------------------------------- stats ---------------------------------- */

async function getStats() {
  const rows = await orders()
    .aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$total' } } }])
    .toArray();

  const sum = (statuses: string[], key: 'count' | 'amount') =>
    rows.filter((r) => statuses.includes(String(r._id))).reduce((acc, r) => acc + Number(r[key] ?? 0), 0);

  const paid = sum(PAID_ORDER_STATUSES, 'count');
  const pending = sum(['pending'], 'count');
  const failed = sum(['cancelled'], 'count');
  const refunded = sum(['refunded'], 'count');
  const attempts = paid + failed + refunded;

  return {
    total: paid + pending + failed + refunded,
    paid,
    pending,
    failed,
    refunded,
    totalRevenue: sum(PAID_ORDER_STATUSES, 'amount'),
    pendingAmount: sum(['pending'], 'amount'),
    refundedAmount: sum(['refunded'], 'amount'),
    successRate: attempts ? Math.round(((paid + refunded) / attempts) * 1000) / 10 : 0,
  };
}

/** GET /api/admin/transactions */
export async function listTransactions(query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const sort = oneOf(query.sort, SORTS, 'sort') ?? 'newest';
  const dir = sort === 'oldest' ? 1 : -1;
  const filter = await buildFilter(query);

  const [docs, total, stats] = await Promise.all([
    orders().find(filter).sort({ createdAt: dir, _id: dir }).skip(skip).limit(limit).toArray(),
    orders().countDocuments(filter),
    getStats(),
  ]);

  const userMap = await loadUsers(docs.flatMap((d) => [d.buyerId, d.sellerId]));
  return { data: docs.map((d) => toTransaction(d, userMap)), stats, ...pageMeta(total, page, limit) };
}

/* -------------------------------- analytics -------------------------------- */

const DAY = 86_400_000;
type Bucket = { label: string; start: Date; end: Date; revenue: number; payments: number; refunded: number; refunds: number };

const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const fmt = (d: Date, opts: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
const bucket = (label: string, start: Date, end: Date): Bucket => ({
  label, start, end, revenue: 0, payments: 0, refunded: 0, refunds: 0,
});

function makeBuckets(range: (typeof RANGES)[number]): Bucket[] {
  const today = startOfDay(new Date());
  const out: Bucket[] = [];

  if (range === 'daily') {
    for (let i = 29; i >= 0; i--) {
      const start = new Date(today.getTime() - i * DAY);
      out.push(bucket(fmt(start, { day: 'numeric', month: 'short' }), start, new Date(start.getTime() + DAY)));
    }
  } else if (range === 'weekly') {
    const thisWeek = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY); // Monday
    for (let i = 11; i >= 0; i--) {
      const start = new Date(thisWeek.getTime() - i * 7 * DAY);
      out.push(bucket(fmt(start, { day: 'numeric', month: 'short' }), start, new Date(start.getTime() + 7 * DAY)));
    }
  } else {
    const y = today.getUTCFullYear();
    const m = today.getUTCMonth();
    for (let i = 11; i >= 0; i--) {
      const start = new Date(Date.UTC(y, m - i, 1));
      out.push(bucket(fmt(start, { month: 'short', year: '2-digit' }), start, new Date(Date.UTC(y, m - i + 1, 1))));
    }
  }
  return out;
}

/** GET /api/admin/transactions/analytics?range=daily|weekly|monthly */
export async function getAnalytics(query: Request['query']) {
  const range = oneOf(query.range, RANGES, 'range') ?? 'monthly';
  const buckets = makeBuckets(range);
  const first = buckets[0].start;

  const docs = await orders()
    .find(
      {
        status: { $in: [...PAID_ORDER_STATUSES, 'refunded'] },
        $or: [{ paidAt: { $gte: first } }, { paidAt: { $exists: false }, createdAt: { $gte: first } }],
      },
      { projection: { status: 1, total: 1, paidAt: 1, createdAt: 1, refundAmount: 1 } },
    )
    .limit(50_000)
    .toArray();

  for (const doc of docs) {
    const date = (doc.paidAt ?? doc.createdAt) as Date | undefined;
    if (!(date instanceof Date)) continue;
    const slot = buckets.find((b) => date >= b.start && date < b.end);
    if (!slot) continue;

    const total = Number(doc.total ?? 0);
    if (doc.status === 'refunded') {
      slot.refunded += Number(doc.refundAmount ?? total);
      slot.refunds += 1;
    } else {
      slot.revenue += total;
      slot.payments += 1;
    }
  }

  const revenue = buckets.reduce((a, b) => a + b.revenue, 0);
  const payments = buckets.reduce((a, b) => a + b.payments, 0);

  return {
    range,
    series: buckets.map((b) => ({
      label: b.label,
      start: b.start.toISOString(),
      revenue: Math.round(b.revenue * 100) / 100,
      payments: b.payments,
      refunded: Math.round(b.refunded * 100) / 100,
    })),
    summary: {
      revenue,
      payments,
      averagePayment: payments ? Math.round((revenue / payments) * 100) / 100 : 0,
      refundedAmount: buckets.reduce((a, b) => a + b.refunded, 0),
      refunds: buckets.reduce((a, b) => a + b.refunds, 0),
    },
  };
}

/* --------------------------------- details --------------------------------- */

async function loadStripeInfo(doc: WithId<Document>) {
  const empty = {
    available: false,
    paymentIntentStatus: null as string | null,
    chargeId: null as string | null,
    receiptUrl: null as string | null,
    card: null as { brand: string; last4: string; expMonth: number; expYear: number } | null,
    outcome: null as { type: string | null; message: string | null; networkStatus: string | null } | null,
    failureMessage: null as string | null,
    refunds: [] as Array<{ id: string; amount: number; status: string | null; reason: string | null; createdAt: string }>,
  };

  const paymentIntent = typeof doc.paymentIntent === 'string' ? doc.paymentIntent : null;
  if (!paymentIntent) return empty;

  try {
    const stripe = getStripe();
    const [intent, refunds] = await Promise.all([
      stripe.paymentIntents.retrieve(paymentIntent, { expand: ['latest_charge'] }),
      stripe.refunds.list({ payment_intent: paymentIntent, limit: 10 }),
    ]);

    const charge =
      intent.latest_charge && typeof intent.latest_charge === 'object'
        ? (intent.latest_charge as Stripe.Charge)
        : null;
    const card = charge?.payment_method_details?.card;

    return {
      available: true,
      paymentIntentStatus: intent.status,
      chargeId: charge?.id ?? null,
      receiptUrl: charge?.receipt_url ?? null,
      card: card
        ? {
            brand: String(card.brand ?? 'card'),
            last4: String(card.last4 ?? ''),
            expMonth: Number(card.exp_month ?? 0),
            expYear: Number(card.exp_year ?? 0),
          }
        : null,
      outcome: charge?.outcome
        ? {
            type: charge.outcome.type ?? null,
            message: charge.outcome.seller_message ?? null,
            networkStatus: charge.outcome.network_status ?? null,
          }
        : null,
      failureMessage: charge?.failure_message ?? null,
      refunds: refunds.data.map((r) => ({
        id: r.id,
        amount: r.amount / 100,
        status: r.status ?? null,
        reason: r.reason ?? null,
        createdAt: new Date(r.created * 1000).toISOString(),
      })),
    };
  } catch (error) {
    console.error('[transactions] could not load Stripe details', error);
    return empty;
  }
}

/** GET /api/admin/transactions/:id */
export async function getTransaction(id: string) {
  const doc = await orders().findOne({ _id: toObjectId(id) });
  if (!doc) throw new ServiceError('Transaction not found.', 404);

  const userMap = await loadUsers([doc.buyerId, doc.sellerId]);
  const base = toTransaction(doc, userMap);
  const total = Number(doc.total ?? 0);
  // Checkout has no fee fields yet, so both default to 0.
  const platformFee = Number(doc.platformFee ?? 0);
  const shippingFee = Number(doc.shippingFee ?? 0);

  return {
    transaction: {
      ...base,
      subtotal: Math.max(0, total - platformFee - shippingFee),
      platformFee,
      shippingFee,
      delivery: doc.delivery ?? null,
      stripe: await loadStripeInfo(doc),
      canRefund:
        PAID_ORDER_STATUSES.includes(String(doc.status)) &&
        typeof doc.paymentIntent === 'string' &&
        doc.refundStatus !== 'processing',
    },
  };
}

/* ---------------------------------- refund ---------------------------------- */

async function finalizeRefund(
  doc: WithId<Document>,
  refund: { id: string; amount: number; status: string | null },
  adminId: string,
  reason: string | null,
) {
  const now = new Date();
  await orders().updateOne(
    { _id: doc._id },
    {
      $set: {
        status: 'refunded',
        previousStatus: doc.status,
        refundId: refund.id,
        refundAmount: refund.amount / 100,
        refundStatus: refund.status ?? 'succeeded',
        refundReason: reason,
        refundedAt: now,
        refundedBy: adminId,
        updatedAt: now,
      },
    },
  );
}

/** POST /api/admin/transactions/:id/refund  (full refund through Stripe) */
export async function refundTransaction(id: string, adminId: string, body: Record<string, unknown>) {
  const reasonText = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reasonText.length > 300) throw new ServiceError('Reason must be at most 300 characters.', 400);
  const reason = reasonText || null;

  const _id = toObjectId(id);
  const doc = await orders().findOne({ _id });
  if (!doc) throw new ServiceError('Transaction not found.', 404);

  if (doc.status === 'refunded') throw new ServiceError('This transaction is already refunded.', 409);
  if (!PAID_ORDER_STATUSES.includes(String(doc.status))) {
    throw new ServiceError('Only paid transactions can be refunded.', 409);
  }
  const paymentIntent = typeof doc.paymentIntent === 'string' ? doc.paymentIntent : null;
  if (!paymentIntent) throw new ServiceError('This transaction has no Stripe payment reference.', 409);

  // Atomic claim: only one request can refund this order at a time.
  const claimed = await orders().findOneAndUpdate(
    { _id, status: { $in: PAID_ORDER_STATUSES }, refundStatus: { $ne: 'processing' } },
    { $set: { refundStatus: 'processing', updatedAt: new Date() } },
  );
  if (!claimed) throw new ServiceError('A refund for this transaction is already being processed.', 409);

  const stripe = getStripe();
  try {
    const refund = await stripe.refunds.create({
      payment_intent: paymentIntent,
      reason: 'requested_by_customer',
      metadata: { orderId: id, adminId, ...(reason ? { note: reason } : {}) },
    });
    await finalizeRefund(doc, { id: refund.id, amount: refund.amount, status: refund.status ?? null }, adminId, reason);
  } catch (error) {
    // An earlier attempt may have reached Stripe before timing out: sync instead of failing.
    if ((error as { code?: string }).code === 'charge_already_refunded') {
      const existing = await stripe.refunds.list({ payment_intent: paymentIntent, limit: 1 });
      const refund = existing.data[0];
      if (refund) {
        await finalizeRefund(doc, { id: refund.id, amount: refund.amount, status: refund.status ?? null }, adminId, reason);
        return getTransaction(id);
      }
    }

    await orders().updateOne({ _id }, { $set: { refundStatus: null, updatedAt: new Date() } });
    console.error('[transactions] refund failed', error);
    const message = error instanceof Error && error.message ? error.message : 'Stripe could not process the refund.';
    throw new ServiceError(message, 502);
  }

  return getTransaction(id);
}