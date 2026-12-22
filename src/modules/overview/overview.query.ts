import type { Document } from 'mongodb';

import { ORDER_STATUSES, type OrderStatus } from '../order/order.query.ts';

export { ORDER_STATUSES };
export type { OrderStatus };

export const PAYMENT_STATUSES = ['unpaid', 'paid', 'failed', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REVENUE_RANGES = ['daily', 'weekly', 'monthly'] as const;
export type RevenueRange = (typeof REVENUE_RANGES)[number];

const ACTIVE_ORDER_STATUSES = ['pending', 'confirmed', 'shipped'] as const;
const CLOSED_ORDER_STATUSES = ['cancelled', 'refunded'] as const;
const DAY_MS = 86_400_000;

export type PaymentTotalRow = {
  paidAmount?: unknown;
  paidCount?: unknown;
  refundedGross?: unknown;
  refundedAmount?: unknown;
  refundedCount?: unknown;
};

export type PaymentTotals = {
  revenue: number;
  paidAmount: number;
  paidCount: number;
  refundedGross: number;
  refundedAmount: number;
  refundedCount: number;
  successfulPayments: number;
};

export type RevenueSeriesFacets = Partial<Record<RevenueRange, PaymentBucketRow[]>>;

export type PaymentBucketRow = PaymentTotalRow & { key?: unknown };

export type RevenuePoint = { label: string; revenue: number; payments: number };
export type RevenueSeries = Record<RevenueRange, RevenuePoint[]>;

export type OrderStatusCounts = Record<OrderStatus, number>;
export type OrderStatusAggregate = { counts: OrderStatusCounts; total: number };
export type PaymentStatusCounts = Record<PaymentStatus, number>;

export type ListingCounts = {
  total: number;
  approved: number;
  pending: number;
  rejected: number;
  sold: number;
};

export type OrderTrendPoint = {
  label: string;
  orders: number;
  active: number;
  delivered: number;
  inactive: number;
};

export type ListingTrendPoint = {
  label: string;
  listings: number;
  approved: number;
  pending: number;
  rejected: number;
  sold: number;
};

export type PopularCategory = {
  id: string;
  name: string;
  slug: string;
  count: number;
};

export type TimeBucket = { key: string; label: string; start: Date };

export type BuyerStats = {
  totalOrders: number;
  totalSpent: number;
  activeOrders: number;
  completedOrders: number;
  wishlistItems: number;
};

export type SellerStats = {
  totalListings: number;
  activeListings: number;
  pendingListings: number;
  soldListings: number;
  totalOrders: number;
  totalRevenue: number;
  pendingShipments: number;
  totalReviews: number;
};

export type SellerSalesSummary = {
  totalSales: number;
  completed: number;
  pendingShipments: number;
  cancelled: number;
  refunded: number;
};

export type AdminStats = {
  totalUsers: number;
  totalSellers: number;
  totalListings: number;
  totalOrders: number;
  totalRevenue: number;
  pendingSellerApplications: number;
};

/* --------------------------------- values --------------------------------- */

export function toNumber(value: unknown): number {
  const result = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(result) ? result : 0;
}

export function roundAmount(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function nonNegativeInt(value: unknown): number {
  return Math.max(0, Math.trunc(toNumber(value)));
}

/* ------------------------------ payment ledger ----------------------------- */

function paymentSumAccumulators(): Document {
  const amount = { $ifNull: ['$amount', 0] };
  const refundedAmount = {
    $min: [
      { $ifNull: ['$refundedAmount', { $ifNull: ['$amount', 0] }] },
      { $ifNull: ['$amount', 0] },
    ],
  };
  const isPaid = { $eq: ['$status', 'paid'] };
  const isRefunded = { $eq: ['$status', 'refunded'] };

  return {
    paidAmount: { $sum: { $cond: [isPaid, amount, 0] } },
    paidCount: { $sum: { $cond: [isPaid, 1, 0] } },
    refundedGross: { $sum: { $cond: [isRefunded, amount, 0] } },
    refundedAmount: { $sum: { $cond: [isRefunded, refundedAmount, 0] } },
    refundedCount: { $sum: { $cond: [isRefunded, 1, 0] } },
  };
}

function paymentProjection(): Document {
  return {
    _id: 0,
    paidAmount: 1,
    paidCount: 1,
    refundedGross: 1,
    refundedAmount: 1,
    refundedCount: 1,
  };
}

function combineScope(scope: Document, clause: Document): Document {
  return Object.keys(scope).length > 0 ? { $and: [scope, clause] } : clause;
}

/**
 * Net revenue recognizes successful `paid` payments and keeps only the
 * unrefunded remainder of `refunded` payments. Each payment document is counted
 * exactly once, so repeated order/payment reads never double-count revenue.
 */
export function mapPaymentTotals(row?: PaymentTotalRow | null): PaymentTotals {
  const paidAmount = roundAmount(Math.max(0, toNumber(row?.paidAmount)));
  const paidCount = nonNegativeInt(row?.paidCount);
  const refundedGross = roundAmount(Math.max(0, toNumber(row?.refundedGross)));
  const rawRefunded = row?.refundedAmount;
  const refundedAmount = roundAmount(
    rawRefunded == null
      ? refundedGross
      : Math.min(refundedGross, Math.max(0, toNumber(rawRefunded))),
  );
  const refundedRemainder = roundAmount(Math.max(0, refundedGross - refundedAmount));
  const refundedCount = nonNegativeInt(row?.refundedCount);

  return {
    revenue: roundAmount(paidAmount + refundedRemainder),
    paidAmount,
    paidCount,
    refundedGross,
    refundedAmount,
    refundedCount,
    successfulPayments: paidCount + (refundedRemainder > 0 ? refundedCount : 0),
  };
}

export function paymentTotalsPipeline(scope: Document): Document[] {
  return [
    { $match: combineScope(scope, { status: { $in: ['paid', 'refunded'] } }) },
    { $group: { _id: null, ...paymentSumAccumulators() } },
    { $project: paymentProjection() },
  ];
}

/* ------------------------------- date buckets ------------------------------ */

const pad2 = (value: number) => String(value).padStart(2, '0');

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export const utcDayKey = (date: Date) => date.toISOString().slice(0, 10);

export const utcMonthKey = (date: Date) =>
  `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;

function dayLabel(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function monthLabel(date: Date): string {
  return date.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
}

export function makeDailyBuckets(days: number, now = new Date()): TimeBucket[] {
  const count = Math.max(1, Math.trunc(days));
  const today = startOfUtcDay(now);

  return Array.from({ length: count }, (_, index) => {
    const start = new Date(today.getTime() - (count - 1 - index) * DAY_MS);
    return { key: utcDayKey(start), label: dayLabel(start), start };
  });
}

export function makeMonthBuckets(months: number, now = new Date()): { start: Date; buckets: TimeBucket[] } {
  const count = Math.max(1, Math.trunc(months));
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const start = new Date(Date.UTC(year, month - (count - 1), 1));

  const buckets = Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - (count - 1) + index, 1));
    return { key: utcMonthKey(date), label: monthLabel(date), start: date };
  });

  return { start, buckets };
}

export function makeRevenueBuckets(range: RevenueRange, now = new Date()): TimeBucket[] {
  if (range === 'daily') {
    return makeDailyBuckets(30, now);
  }

  if (range === 'weekly') {
    const today = startOfUtcDay(now);
    const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS);

    return Array.from({ length: 12 }, (_, index) => {
      const start = new Date(monday.getTime() - (11 - index) * 7 * DAY_MS);
      return { key: utcDayKey(start), label: dayLabel(start), start };
    });
  }

  return makeMonthBuckets(12, now).buckets;
}

export function revenueSeriesStart(now = new Date()): Date {
  const starts = REVENUE_RANGES.map((range) => makeRevenueBuckets(range, now)[0]?.start.getTime() ?? 0);
  return new Date(Math.min(...starts));
}

/* ------------------------------ revenue series ----------------------------- */

function revenueFacetBranch(unit: 'day' | 'week' | 'month', format: string, startOfWeek?: string): Document[] {
  const dateTrunc: Document = { date: '$effectiveAt', unit, timezone: 'UTC' };
  if (startOfWeek) dateTrunc.startOfWeek = startOfWeek;

  return [
    { $group: { _id: { $dateTrunc: dateTrunc }, ...paymentSumAccumulators() } },
    { $sort: { _id: 1 } },
    {
      $project: {
        ...paymentProjection(),
        key: { $dateToString: { format, date: '$_id', timezone: 'UTC' } },
      },
    },
  ];
}

export function revenueSeriesPipeline(scope: Document, first: Date): Document[] {
  return [
    { $match: combineScope(scope, { status: { $in: ['paid', 'refunded'] } }) },
    { $addFields: { effectiveAt: { $ifNull: ['$paidAt', '$createdAt'] } } },
    { $match: { effectiveAt: { $type: 'date', $gte: first } } },
    {
      $facet: {
        daily: revenueFacetBranch('day', '%Y-%m-%d'),
        weekly: revenueFacetBranch('week', '%Y-%m-%d', 'monday'),
        monthly: revenueFacetBranch('month', '%Y-%m'),
      },
    },
  ];
}

export function mapRevenueSeriesFacets(
  facets: RevenueSeriesFacets | null | undefined,
  now = new Date(),
): RevenueSeries {
  const mapRange = (range: RevenueRange): RevenuePoint[] => {
    const buckets = makeRevenueBuckets(range, now);
    const rows = Array.isArray(facets?.[range]) ? facets[range] ?? [] : [];
    const byKey = new Map<string, PaymentTotals>();

    for (const row of rows) {
      if (typeof row.key === 'string' && row.key) {
        byKey.set(row.key, mapPaymentTotals(row));
      }
    }

    return buckets.map((bucket) => {
      const totals = byKey.get(bucket.key);
      return {
        label: bucket.label,
        revenue: totals?.revenue ?? 0,
        payments: totals?.successfulPayments ?? 0,
      };
    });
  };

  return {
    daily: mapRange('daily'),
    weekly: mapRange('weekly'),
    monthly: mapRange('monthly'),
  };
}

/* ------------------------------- order status ------------------------------ */

export function orderStatusCountsPipeline(scope: Document): Document[] {
  return [
    { $match: scope },
    {
      $group: {
        _id: { $ifNull: ['$status', 'pending'] },
        count: { $sum: 1 },
      },
    },
    { $project: { _id: 0, status: '$_id', count: 1 } },
  ];
}

export function mapOrderStatusRows(
  rows: readonly { status?: unknown; count?: unknown }[] | null | undefined,
): OrderStatusAggregate {
  const counts = Object.fromEntries(ORDER_STATUSES.map((status) => [status, 0])) as OrderStatusCounts;
  let total = 0;

  for (const row of rows ?? []) {
    const count = nonNegativeInt(row.count);
    total += count;
    const status = typeof row.status === 'string' ? row.status : '';
    if ((ORDER_STATUSES as readonly string[]).includes(status)) {
      counts[status as OrderStatus] += count;
    }
  }

  return { counts, total };
}

export function orderPaymentStatusCountsPipeline(scope: Document): Document[] {
  return [
    { $match: scope },
    {
      $group: {
        _id: { $ifNull: ['$paymentStatus', 'unpaid'] },
        count: { $sum: 1 },
      },
    },
    { $project: { _id: 0, status: '$_id', count: 1 } },
  ];
}

/**
 * Paid orders that still need seller action: awaiting seller confirmation
 * (`pending` + paid) or awaiting shipment (`confirmed` + paid).
 */
export function pendingShipmentsPipeline(scope: Document): Document[] {
  return [
    {
      $match: combineScope(scope, {
        status: { $in: ['pending', 'confirmed'] },
        paymentStatus: 'paid',
      }),
    },
    { $count: 'count' },
  ];
}

export function mapCountRows(rows: readonly { count?: unknown }[] | null | undefined): number {
  return nonNegativeInt(rows?.[0]?.count);
}

export function mapOrderPaymentStatusRows(
  rows: readonly { status?: unknown; count?: unknown }[] | null | undefined,
): PaymentStatusCounts {
  const counts = Object.fromEntries(PAYMENT_STATUSES.map((status) => [status, 0])) as PaymentStatusCounts;

  for (const row of rows ?? []) {
    const status = typeof row.status === 'string' ? row.status : '';
    const key: PaymentStatus =
      status === 'paid' || status === 'failed' || status === 'refunded' ? status : 'unpaid';
    counts[key] += nonNegativeInt(row.count);
  }

  return counts;
}

/* --------------------------------- listings -------------------------------- */

export function listingCountsPipeline(scope: Document): Document[] {
  return [
    { $match: scope },
    { $group: { _id: '$status', count: { $sum: 1 } } },
    { $project: { _id: 0, status: '$_id', count: 1 } },
  ];
}

export function mapListingCountsRows(
  rows: readonly { status?: unknown; count?: unknown }[] | null | undefined,
): ListingCounts {
  const counts: ListingCounts = { total: 0, approved: 0, pending: 0, rejected: 0, sold: 0 };

  for (const row of rows ?? []) {
    const count = nonNegativeInt(row.count);
    counts.total += count;
    const status = typeof row.status === 'string' ? row.status : '';
    if (status === 'approved' || status === 'pending' || status === 'rejected' || status === 'sold') {
      counts[status] += count;
    }
  }

  return counts;
}

/* ------------------------------ monthly trends ----------------------------- */

export function monthlyUserSignupsPipeline(start: Date): Document[] {
  return [
    { $match: { role: { $ne: 'admin' }, createdAt: { $type: 'date', $gte: start } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$createdAt', unit: 'month', timezone: 'UTC' } },
        users: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        _id: 0,
        key: { $dateToString: { format: '%Y-%m', date: '$_id', timezone: 'UTC' } },
        users: 1,
      },
    },
  ];
}

export function mapMonthlyUserSignups(
  rows: readonly { key?: unknown; users?: unknown }[] | null | undefined,
  months = 6,
  now = new Date(),
): { label: string; users: number }[] {
  const { buckets } = makeMonthBuckets(months, now);
  const byKey = new Map(
    (rows ?? []).map((row) => [String(row.key ?? ''), nonNegativeInt(row.users)]),
  );

  return buckets.map((bucket) => ({
    label: bucket.label,
    users: byKey.get(bucket.key) ?? 0,
  }));
}

export function monthlyListingTrendsPipeline(start: Date): Document[] {
  return [
    { $match: { createdAt: { $type: 'date', $gte: start } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$createdAt', unit: 'month', timezone: 'UTC' } },
        listings: { $sum: 1 },
        approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
        pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
        rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
        sold: { $sum: { $cond: [{ $eq: ['$status', 'sold'] }, 1, 0] } },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        _id: 0,
        key: { $dateToString: { format: '%Y-%m', date: '$_id', timezone: 'UTC' } },
        listings: 1,
        approved: 1,
        pending: 1,
        rejected: 1,
        sold: 1,
      },
    },
  ];
}

export function mapMonthlyListingTrends(
  rows: readonly {
    key?: unknown;
    listings?: unknown;
    approved?: unknown;
    pending?: unknown;
    rejected?: unknown;
    sold?: unknown;
  }[] | null | undefined,
  months = 6,
  now = new Date(),
): ListingTrendPoint[] {
  const { buckets } = makeMonthBuckets(months, now);
  const byKey = new Map((rows ?? []).map((row) => [String(row.key ?? ''), row]));

  return buckets.map((bucket) => {
    const row = byKey.get(bucket.key);
    return {
      label: bucket.label,
      listings: nonNegativeInt(row?.listings),
      approved: nonNegativeInt(row?.approved),
      pending: nonNegativeInt(row?.pending),
      rejected: nonNegativeInt(row?.rejected),
      sold: nonNegativeInt(row?.sold),
    };
  });
}

function orderTrendAccumulators(): Document {
  return {
    orders: { $sum: 1 },
    active: { $sum: { $cond: [{ $in: ['$status', ACTIVE_ORDER_STATUSES] }, 1, 0] } },
    delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
    inactive: { $sum: { $cond: [{ $in: ['$status', CLOSED_ORDER_STATUSES] }, 1, 0] } },
  };
}

function orderTrendProjection(format: string): Document {
  return {
    _id: 0,
    key: { $dateToString: { format, date: '$_id', timezone: 'UTC' } },
    orders: 1,
    active: 1,
    delivered: 1,
    inactive: 1,
  };
}

function orderTrendPipeline(start: Date, unit: 'day' | 'month', format: string): Document[] {
  return [
    { $match: { createdAt: { $type: 'date', $gte: start } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$createdAt', unit, timezone: 'UTC' } },
        ...orderTrendAccumulators(),
      },
    },
    { $sort: { _id: 1 } },
    { $project: orderTrendProjection(format) },
  ];
}

export function dailyOrderTrendsPipeline(start: Date): Document[] {
  return orderTrendPipeline(start, 'day', '%Y-%m-%d');
}

export function monthlyOrderTrendsPipeline(start: Date): Document[] {
  return orderTrendPipeline(start, 'month', '%Y-%m');
}

export function mapOrderTrendRows(
  rows: readonly {
    key?: unknown;
    orders?: unknown;
    active?: unknown;
    delivered?: unknown;
    inactive?: unknown;
  }[] | null | undefined,
  buckets: readonly TimeBucket[],
): OrderTrendPoint[] {
  const byKey = new Map((rows ?? []).map((row) => [String(row.key ?? ''), row]));

  return buckets.map((bucket) => {
    const row = byKey.get(bucket.key);
    return {
      label: bucket.label,
      orders: nonNegativeInt(row?.orders),
      active: nonNegativeInt(row?.active),
      delivered: nonNegativeInt(row?.delivered),
      inactive: nonNegativeInt(row?.inactive),
    };
  });
}

export function mapDailyOrderTrends(
  rows: readonly {
    key?: unknown;
    orders?: unknown;
    active?: unknown;
    delivered?: unknown;
    inactive?: unknown;
  }[] | null | undefined,
  days = 14,
  now = new Date(),
): OrderTrendPoint[] {
  return mapOrderTrendRows(rows, makeDailyBuckets(days, now));
}

export function mapMonthlyOrderTrends(
  rows: readonly {
    key?: unknown;
    orders?: unknown;
    active?: unknown;
    delivered?: unknown;
    inactive?: unknown;
  }[] | null | undefined,
  months = 6,
  now = new Date(),
): OrderTrendPoint[] {
  return mapOrderTrendRows(rows, makeMonthBuckets(months, now).buckets);
}

/* ----------------------------- popular categories -------------------------- */

export function popularCategoriesPipeline(limit = 8): Document[] {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));

  return [
    { $match: { status: 'approved', categoryId: { $exists: true, $ne: null } } },
    { $group: { _id: { $toString: '$categoryId' }, count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: safeLimit },
    {
      $lookup: {
        from: 'category',
        let: { categoryId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: [{ $toString: '$_id' }, '$$categoryId'] },
                  { $ne: ['$active', false] },
                ],
              },
            },
          },
          { $project: { _id: 1, name: 1, slug: 1 } },
        ],
        as: 'category',
      },
    },
    { $unwind: '$category' },
    {
      $project: {
        _id: 0,
        id: { $toString: '$category._id' },
        name: { $ifNull: ['$category.name', ''] },
        slug: { $ifNull: ['$category.slug', ''] },
        count: 1,
      },
    },
  ];
}

export function mapPopularCategoriesRows(
  rows: readonly { id?: unknown; name?: unknown; slug?: unknown; count?: unknown }[] | null | undefined,
): PopularCategory[] {
  return (rows ?? []).flatMap((row) => {
    const id = typeof row.id === 'string' ? row.id : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!id || !name) return [];
    return [
      {
        id,
        name,
        slug: typeof row.slug === 'string' ? row.slug : '',
        count: nonNegativeInt(row.count),
      },
    ];
  });
}

/* ------------------------------- stat builders ----------------------------- */

export function buildBuyerStats(
  orderStats: OrderStatusAggregate,
  totals: PaymentTotals,
  wishlistItems: number,
): BuyerStats {
  const counts = orderStats.counts;

  return {
    totalOrders: orderStats.total,
    totalSpent: totals.revenue,
    activeOrders: counts.pending + counts.confirmed + counts.shipped,
    completedOrders: counts.delivered,
    wishlistItems: nonNegativeInt(wishlistItems),
  };
}

export function buildSellerStats(
  listingStats: ListingCounts,
  orderStats: OrderStatusAggregate,
  totals: PaymentTotals,
  pendingShipments: number,
  totalReviews: number,
): SellerStats {
  return {
    totalListings: listingStats.total,
    activeListings: listingStats.approved,
    pendingListings: listingStats.pending,
    soldListings: listingStats.sold,
    totalOrders: orderStats.total,
    totalRevenue: totals.revenue,
    pendingShipments: nonNegativeInt(pendingShipments),
    totalReviews: nonNegativeInt(totalReviews),
  };
}

export function buildSellerSales(
  orderStats: OrderStatusAggregate,
  totals: PaymentTotals,
  pendingShipments: number,
): SellerSalesSummary {
  return {
    totalSales: totals.successfulPayments,
    completed: orderStats.counts.delivered,
    pendingShipments: nonNegativeInt(pendingShipments),
    cancelled: orderStats.counts.cancelled,
    refunded: orderStats.counts.refunded,
  };
}

export function buildAdminStats(input: {
  totalUsers: number;
  totalSellers: number;
  listingStats: ListingCounts;
  orderStats: OrderStatusAggregate;
  paymentTotals: PaymentTotals;
  pendingSellerApplications: number;
}): AdminStats {
  return {
    totalUsers: nonNegativeInt(input.totalUsers),
    totalSellers: nonNegativeInt(input.totalSellers),
    totalListings: input.listingStats.total,
    totalOrders: input.orderStats.total,
    totalRevenue: input.paymentTotals.revenue,
    pendingSellerApplications: nonNegativeInt(input.pendingSellerApplications),
  };
}
