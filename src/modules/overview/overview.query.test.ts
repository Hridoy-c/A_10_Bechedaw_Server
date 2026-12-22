import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ORDER_STATUSES,
  buildAdminStats,
  buildBuyerStats,
  buildSellerSales,
  buildSellerStats,
  dailyOrderTrendsPipeline,
  listingCountsPipeline,
  makeDailyBuckets,
  makeMonthBuckets,
  makeRevenueBuckets,
  mapCountRows,
  mapDailyOrderTrends,
  mapListingCountsRows,
  mapMonthlyListingTrends,
  mapMonthlyOrderTrends,
  mapMonthlyUserSignups,
  mapOrderPaymentStatusRows,
  mapOrderStatusRows,
  mapPaymentTotals,
  mapPopularCategoriesRows,
  mapRevenueSeriesFacets,
  monthlyListingTrendsPipeline,
  monthlyOrderTrendsPipeline,
  monthlyUserSignupsPipeline,
  orderPaymentStatusCountsPipeline,
  orderStatusCountsPipeline,
  paymentTotalsPipeline,
  pendingShipmentsPipeline,
  popularCategoriesPipeline,
  revenueSeriesPipeline,
  revenueSeriesStart,
} from './overview.query.ts';

const NOW = new Date('2026-12-23T15:30:00.000Z');
const scope = { sellerId: { $in: ['seller-1'] } };

describe('payment revenue semantics', () => {
  it('sums successful paid payments into net revenue', () => {
    const totals = mapPaymentTotals({
      paidAmount: 1500.5,
      paidCount: 3,
      refundedGross: 0,
      refundedAmount: 0,
      refundedCount: 0,
    });

    assert.equal(totals.revenue, 1500.5);
    assert.equal(totals.paidAmount, 1500.5);
    assert.equal(totals.successfulPayments, 3);
    assert.equal(totals.refundedAmount, 0);
  });

  it('excludes fully refunded payments from revenue', () => {
    const totals = mapPaymentTotals({
      paidAmount: 1000,
      paidCount: 2,
      refundedGross: 500,
      refundedAmount: 500,
      refundedCount: 1,
    });

    assert.equal(totals.revenue, 1000);
    assert.equal(totals.refundedGross, 500);
    assert.equal(totals.refundedAmount, 500);
    assert.equal(totals.refundedCount, 1);
    assert.equal(totals.successfulPayments, 2);
  });

  it('keeps only the unrefunded remainder of partially refunded payments', () => {
    const totals = mapPaymentTotals({
      paidAmount: 0,
      paidCount: 0,
      refundedGross: 500,
      refundedAmount: 200,
      refundedCount: 1,
    });

    assert.equal(totals.revenue, 300);
    assert.equal(totals.refundedAmount, 200);
    assert.equal(totals.successfulPayments, 1);
  });

  it('treats a refunded payment with no refundedAmount as fully refunded', () => {
    const totals = mapPaymentTotals({
      paidAmount: 0,
      paidCount: 0,
      refundedGross: 400,
      refundedCount: 1,
    });

    assert.equal(totals.refundedAmount, 400);
    assert.equal(totals.revenue, 0);
    assert.equal(totals.successfulPayments, 0);
  });

  it('clamps over-refunded amounts and ignores negative totals', () => {
    const totals = mapPaymentTotals({
      paidAmount: -10,
      paidCount: -2,
      refundedGross: 300,
      refundedAmount: 900,
      refundedCount: 1,
    });

    assert.equal(totals.paidAmount, 0);
    assert.equal(totals.refundedAmount, 300);
    assert.equal(totals.revenue, 0);
    assert.equal(totals.successfulPayments, 0);
  });

  it('builds a payment pipeline that matches verified statuses and counts each payment once', () => {
    const pipeline = paymentTotalsPipeline(scope);

    assert.deepEqual(pipeline[0], {
      $match: { $and: [scope, { status: { $in: ['paid', 'refunded'] } }] },
    });
    const group = pipeline[1].$group as Record<string, unknown>;
    assert.ok(group.paidAmount);
    assert.ok(group.paidCount);
    assert.ok(group.refundedGross);
    assert.ok(group.refundedAmount);
    assert.ok(group.refundedCount);
    assert.equal((pipeline[2].$project as Record<string, unknown>)._id, 0);
  });

  it('matches an empty payment scope with only the status clause', () => {
    const pipeline = paymentTotalsPipeline({});
    assert.deepEqual(pipeline[0], { $match: { status: { $in: ['paid', 'refunded'] } } });
  });
});

describe('revenue series and date buckets', () => {
  it('creates UTC daily buckets ending today', () => {
    const buckets = makeDailyBuckets(3, NOW);

    assert.deepEqual(
      buckets.map((b) => b.key),
      ['2026-12-21', '2026-12-22', '2026-12-23'],
    );
    assert.ok(buckets.every((b) => b.start.getUTCHours() === 0));
    assert.equal(buckets[2].start.toISOString(), '2026-12-23T00:00:00.000Z');
  });

  it('creates monthly buckets across a year boundary', () => {
    const { start, buckets } = makeMonthBuckets(3, new Date('2026-01-15T00:00:00.000Z'));

    assert.equal(start.toISOString(), '2025-11-01T00:00:00.000Z');
    assert.deepEqual(
      buckets.map((b) => b.key),
      ['2025-11', '2025-12', '2026-01'],
    );
  });

  it('creates 30 daily, 12 Monday-based weekly and 12 monthly revenue buckets', () => {
    const daily = makeRevenueBuckets('daily', NOW);
    const weekly = makeRevenueBuckets('weekly', NOW);
    const monthly = makeRevenueBuckets('monthly', NOW);

    assert.equal(daily.length, 30);
    assert.equal(daily[0].key, '2026-11-24');
    assert.equal(daily[29].key, '2026-12-23');

    assert.equal(weekly.length, 12);
    assert.equal(weekly[0].key, '2026-10-05');
    assert.equal(weekly[11].key, '2026-12-21');
    assert.equal(weekly[11].start.getUTCDay(), 1);

    assert.equal(monthly.length, 12);
    assert.equal(monthly[0].key, '2026-01');
    assert.equal(monthly[11].key, '2026-12');
  });

  it('uses the earliest bucket start across all revenue ranges', () => {
    assert.equal(revenueSeriesStart(NOW).toISOString(), '2026-01-01T00:00:00.000Z');
  });

  it('builds a faceted aggregation pipeline grouped by truncated day/week/month', () => {
    const first = revenueSeriesStart(NOW);
    const pipeline = revenueSeriesPipeline(scope, first);

    assert.deepEqual(pipeline[0], {
      $match: { $and: [scope, { status: { $in: ['paid', 'refunded'] } }] },
    });
    assert.deepEqual(pipeline[1], {
      $addFields: { effectiveAt: { $ifNull: ['$paidAt', '$createdAt'] } },
    });
    assert.deepEqual(pipeline[2], {
      $match: { effectiveAt: { $type: 'date', $gte: first } },
    });

    const facet = (pipeline[3].$facet ?? {}) as Record<string, Record<string, unknown>[]>;
    assert.ok(facet.daily && facet.weekly && facet.monthly);
    const groupOf = (branch: Record<string, unknown>[]) =>
      branch[0].$group as { _id: { $dateTrunc: { unit: string; startOfWeek?: string } } };
    assert.equal(groupOf(facet.daily)._id.$dateTrunc.unit, 'day');
    assert.equal(groupOf(facet.weekly)._id.$dateTrunc.unit, 'week');
    assert.equal(groupOf(facet.weekly)._id.$dateTrunc.startOfWeek, 'monday');
    assert.equal(groupOf(facet.monthly)._id.$dateTrunc.unit, 'month');
  });

  it('maps faceted payment rows onto the right buckets', () => {
    const series = mapRevenueSeriesFacets(
      {
        daily: [
          {
            key: '2026-12-23',
            paidAmount: 300,
            paidCount: 2,
            refundedGross: 100,
            refundedAmount: 40,
            refundedCount: 1,
          },
          { key: '2020-01-01', paidAmount: 9999, paidCount: 9 },
        ],
        weekly: [{ key: '2026-12-21', paidAmount: 500, paidCount: 1 }],
        monthly: [
          {
            key: '2026-12',
            paidAmount: 1000,
            paidCount: 3,
            refundedGross: 200,
            refundedAmount: 200,
            refundedCount: 1,
          },
        ],
      },
      NOW,
    );

    assert.equal(series.daily.length, 30);
    assert.equal(series.weekly.length, 12);
    assert.equal(series.monthly.length, 12);

    assert.deepEqual(series.daily[29], { label: '23 Dec', revenue: 360, payments: 3 });
    assert.deepEqual(series.daily[0], { label: '24 Nov', revenue: 0, payments: 0 });
    assert.deepEqual(series.weekly[11], { label: '21 Dec', revenue: 500, payments: 1 });
    assert.deepEqual(series.monthly[11], { label: 'Dec 26', revenue: 1000, payments: 3 });
  });

  it('returns zero-filled series for empty facets', () => {
    const series = mapRevenueSeriesFacets(undefined, NOW);

    assert.equal(series.daily.length, 30);
    assert.equal(series.weekly.length, 12);
    assert.equal(series.monthly.length, 12);
    for (const range of ['daily', 'weekly', 'monthly'] as const) {
      assert.ok(series[range].every((p) => p.revenue === 0 && p.payments === 0));
    }
  });
});

describe('order status distribution', () => {
  it('counts every real order status including confirmed and shipped', () => {
    const aggregate = mapOrderStatusRows([
      { status: 'pending', count: 2 },
      { status: 'confirmed', count: 1 },
      { status: 'shipped', count: 3 },
      { status: 'delivered', count: 4 },
      { status: 'cancelled', count: 1 },
      { status: 'refunded', count: 1 },
    ]);

    assert.deepEqual(Object.keys(aggregate.counts).sort(), [...ORDER_STATUSES].sort());
    assert.deepEqual(aggregate.counts, {
      pending: 2,
      confirmed: 1,
      shipped: 3,
      delivered: 4,
      cancelled: 1,
      refunded: 1,
    });
    assert.equal(aggregate.total, 12);
    assert.equal('paid' in aggregate.counts, false);
  });

  it('handles legacy orders without a status as pending', () => {
    const pipeline = orderStatusCountsPipeline(scope);
    assert.deepEqual(pipeline[0], { $match: scope });
    assert.deepEqual((pipeline[1].$group as Record<string, unknown>)._id, {
      $ifNull: ['$status', 'pending'],
    });
  });

  it('groups order payment status separately from order status', () => {
    const pipeline = orderPaymentStatusCountsPipeline(scope);
    assert.deepEqual((pipeline[1].$group as Record<string, unknown>)._id, {
      $ifNull: ['$paymentStatus', 'unpaid'],
    });

    assert.deepEqual(
      mapOrderPaymentStatusRows([
        { status: 'paid', count: 3 },
        { status: 'failed', count: 1 },
        { status: 'refunded', count: 1 },
        { status: 'unpaid', count: 2 },
        { status: 'mystery', count: 1 },
      ]),
      { unpaid: 3, paid: 3, failed: 1, refunded: 1 },
    );
  });

  it('returns all-zero counts for empty order datasets', () => {
    const orders = mapOrderStatusRows([]);
    assert.equal(orders.total, 0);
    assert.ok(ORDER_STATUSES.every((status) => orders.counts[status] === 0));

    assert.deepEqual(mapOrderPaymentStatusRows(undefined), {
      unpaid: 0,
      paid: 0,
      failed: 0,
      refunded: 0,
    });
  });
});

describe('listing counts and trends', () => {
  it('maps listing status rows and totals unknown statuses', () => {
    const counts = mapListingCountsRows([
      { status: 'approved', count: 4 },
      { status: 'pending', count: 2 },
      { status: 'rejected', count: 1 },
      { status: 'sold', count: 3 },
      { status: 'archived', count: 2 },
    ]);

    assert.deepEqual(counts, { total: 12, approved: 4, pending: 2, rejected: 1, sold: 3 });
  });

  it('returns zero listing counts for an empty dataset', () => {
    assert.deepEqual(mapListingCountsRows(null), {
      total: 0,
      approved: 0,
      pending: 0,
      rejected: 0,
      sold: 0,
    });
    assert.deepEqual(listingCountsPipeline(scope)[0], { $match: scope });
  });

  it('builds monthly listing trend pipeline and zero-fills missing months', () => {
    const start = makeMonthBuckets(3, NOW).start;
    const pipeline = monthlyListingTrendsPipeline(start);
    assert.deepEqual(pipeline[0], { $match: { createdAt: { $type: 'date', $gte: start } } });
    const project = pipeline[3].$project as {
      key: { $dateToString: { format: string } }
    };
    assert.equal(project.key.$dateToString.format, '%Y-%m');

    const trends = mapMonthlyListingTrends(
      [
        {
          key: '2026-11',
          listings: 5,
          approved: 3,
          pending: 1,
          rejected: 1,
          sold: 0,
        },
      ],
      3,
      NOW,
    );

    assert.deepEqual(
      trends.map((t) => t.label),
      ['Oct 26', 'Nov 26', 'Dec 26'],
    );
    assert.deepEqual(trends[1], {
      label: 'Nov 26',
      listings: 5,
      approved: 3,
      pending: 1,
      rejected: 1,
      sold: 0,
    });
    assert.deepEqual(trends[2], {
      label: 'Dec 26',
      listings: 0,
      approved: 0,
      pending: 0,
      rejected: 0,
      sold: 0,
    });
  });

  it('maps monthly user signups and zero-fills missing months', () => {
    const start = makeMonthBuckets(3, NOW).start;
    const pipeline = monthlyUserSignupsPipeline(start);
    assert.deepEqual(pipeline[0], {
      $match: { role: { $ne: 'admin' }, createdAt: { $type: 'date', $gte: start } },
    });

    const signups = mapMonthlyUserSignups([{ key: '2026-12', users: 4 }], 3, NOW);
    assert.deepEqual(
      signups.map((row) => row.users),
      [0, 0, 4],
    );
  });
});

describe('order trends and pending shipments', () => {
  it('builds daily and monthly order trend pipelines', () => {
    const start = new Date('2026-12-10T00:00:00.000Z');
    const daily = dailyOrderTrendsPipeline(start);
    const monthly = monthlyOrderTrendsPipeline(start);

    assert.deepEqual(daily[0], { $match: { createdAt: { $type: 'date', $gte: start } } });
    const dailyGroup = daily[1].$group as Record<string, unknown>;
    assert.deepEqual((dailyGroup._id as Record<string, unknown>).$dateTrunc, {
      date: '$createdAt',
      unit: 'day',
      timezone: 'UTC',
    });
    assert.equal(
      (monthly[1].$group as { _id: { $dateTrunc: { unit: string } } })._id.$dateTrunc.unit,
      'month',
    );
  });

  it('maps rows into daily and monthly buckets with status groups', () => {
    const daily = mapDailyOrderTrends(
      [{ key: '2026-12-23', orders: 5, active: 2, delivered: 2, inactive: 1 }],
      3,
      NOW,
    );
    assert.equal(daily.length, 3);
    assert.deepEqual(daily[2], {
      label: '23 Dec',
      orders: 5,
      active: 2,
      delivered: 2,
      inactive: 1,
    });
    assert.deepEqual(daily[0], { label: '21 Dec', orders: 0, active: 0, delivered: 0, inactive: 0 });

    const monthly = mapMonthlyOrderTrends(
      [{ key: '2026-11', orders: 7, active: 3, delivered: 3, inactive: 1 }],
      3,
      NOW,
    );
    assert.equal(monthly.length, 3);
    assert.deepEqual(monthly[1], {
      label: 'Nov 26',
      orders: 7,
      active: 3,
      delivered: 3,
      inactive: 1,
    });
    assert.ok(mapDailyOrderTrends([], 14, NOW).every((p) => p.orders === 0));
    assert.ok(mapMonthlyOrderTrends(null, 6, NOW).every((p) => p.orders === 0));
  });

  it('counts paid orders awaiting seller confirmation or shipment as pending shipments', () => {
    const pipeline = pendingShipmentsPipeline(scope);
    assert.deepEqual(pipeline[0], {
      $match: {
        $and: [scope, { status: { $in: ['pending', 'confirmed'] }, paymentStatus: 'paid' }],
      },
    });
    assert.deepEqual(pipeline[1], { $count: 'count' });
    assert.equal(mapCountRows([{ count: 4 }]), 4);
    assert.equal(mapCountRows([]), 0);
    assert.equal(mapCountRows(undefined), 0);
  });
});

describe('popular categories', () => {
  it('aggregates approved listings by category and joins active categories', () => {
    const pipeline = popularCategoriesPipeline(8);

    assert.deepEqual(pipeline[0], {
      $match: { status: 'approved', categoryId: { $exists: true, $ne: null } },
    });
    assert.deepEqual(pipeline[1], {
      $group: { _id: { $toString: '$categoryId' }, count: { $sum: 1 } },
    });
    assert.deepEqual(pipeline[2], { $sort: { count: -1, _id: 1 } });
    assert.deepEqual(pipeline[3], { $limit: 8 });
    const lookup = pipeline[4].$lookup as { from: string; pipeline: unknown[] };
    assert.equal(lookup.from, 'category');
    assert.equal(lookup.pipeline.length, 2);
    assert.deepEqual(pipeline[5], { $unwind: '$category' });
  });

  it('clamps popular category limits and maps rows safely', () => {
    const pipeline = popularCategoriesPipeline(999);
    assert.deepEqual(pipeline[3], { $limit: 50 });
    assert.deepEqual(popularCategoriesPipeline(0)[3], { $limit: 1 });

    assert.deepEqual(
      mapPopularCategoriesRows([
        { id: 'c1', name: ' Phones ', slug: 'phones', count: 5 },
        { id: '', name: 'Broken', slug: 'broken', count: 9 },
        { id: 'c2', name: '', slug: 'blank', count: 4 },
        { id: 'c3', name: 'Cars', slug: 'cars', count: -2 },
      ]),
      [
        { id: 'c1', name: 'Phones', slug: 'phones', count: 5 },
        { id: 'c3', name: 'Cars', slug: 'cars', count: 0 },
      ],
    );
    assert.deepEqual(mapPopularCategoriesRows(null), []);
  });
});

describe('dashboard stat builders', () => {
  it('builds buyer stats with total spending and active/completed orders', () => {
    const orderStats = mapOrderStatusRows([
      { status: 'pending', count: 2 },
      { status: 'confirmed', count: 1 },
      { status: 'shipped', count: 1 },
      { status: 'delivered', count: 3 },
      { status: 'cancelled', count: 1 },
      { status: 'refunded', count: 1 },
    ]);
    const totals = mapPaymentTotals({
      paidAmount: 1200,
      paidCount: 2,
      refundedGross: 300,
      refundedAmount: 300,
      refundedCount: 1,
    });

    assert.deepEqual(buildBuyerStats(orderStats, totals, 2), {
      totalOrders: 9,
      totalSpent: 1200,
      activeOrders: 4,
      completedOrders: 3,
      wishlistItems: 2,
    });
  });

  it('builds seller stats and sales summary from payments and order statuses', () => {
    const listingStats = mapListingCountsRows([
      { status: 'approved', count: 4 },
      { status: 'pending', count: 2 },
      { status: 'sold', count: 3 },
      { status: 'rejected', count: 1 },
    ]);
    const orderStats = mapOrderStatusRows([
      { status: 'pending', count: 1 },
      { status: 'confirmed', count: 1 },
      { status: 'shipped', count: 1 },
      { status: 'delivered', count: 2 },
      { status: 'cancelled', count: 1 },
      { status: 'refunded', count: 1 },
    ]);
    const totals = mapPaymentTotals({
      paidAmount: 800,
      paidCount: 3,
      refundedGross: 100,
      refundedAmount: 100,
      refundedCount: 1,
    });

    assert.equal(totals.revenue, 800);
    assert.deepEqual(buildSellerStats(listingStats, orderStats, totals, 2, 5), {
      totalListings: 10,
      activeListings: 4,
      pendingListings: 2,
      soldListings: 3,
      totalOrders: 7,
      totalRevenue: 800,
      pendingShipments: 2,
      totalReviews: 5,
    });
    assert.deepEqual(buildSellerSales(orderStats, totals, 2), {
      totalSales: 3,
      completed: 2,
      pendingShipments: 2,
      cancelled: 1,
      refunded: 1,
    });
  });

  it('derives admin revenue from net payments rather than order totals', () => {
    const listingStats = mapListingCountsRows([
      { status: 'approved', count: 6 },
      { status: 'pending', count: 2 },
      { status: 'sold', count: 2 },
    ]);
    const orderStats = mapOrderStatusRows([
      { status: 'pending', count: 2 },
      { status: 'confirmed', count: 1 },
      { status: 'shipped', count: 1 },
      { status: 'delivered', count: 2 },
      { status: 'cancelled', count: 1 },
      { status: 'refunded', count: 1 },
    ]);
    const totals = mapPaymentTotals({
      paidAmount: 2500,
      paidCount: 4,
      refundedGross: 400,
      refundedAmount: 150,
      refundedCount: 1,
    });

    assert.equal(totals.revenue, 2750);
    assert.deepEqual(
      buildAdminStats({
        totalUsers: 12,
        totalSellers: 3,
        listingStats,
        orderStats,
        paymentTotals: totals,
        pendingSellerApplications: 2,
      }),
      {
        totalUsers: 12,
        totalSellers: 3,
        totalListings: 10,
        totalOrders: 8,
        totalRevenue: 2750,
        pendingSellerApplications: 2,
      },
    );
  });

  it('returns zeroed stats for empty datasets', () => {
    const emptyOrderStats = mapOrderStatusRows([]);
    const emptyListings = mapListingCountsRows([]);
    const emptyTotals = mapPaymentTotals(undefined);

    assert.deepEqual(buildBuyerStats(emptyOrderStats, emptyTotals, 0), {
      totalOrders: 0,
      totalSpent: 0,
      activeOrders: 0,
      completedOrders: 0,
      wishlistItems: 0,
    });
    assert.deepEqual(buildSellerSales(emptyOrderStats, emptyTotals, 0), {
      totalSales: 0,
      completed: 0,
      pendingShipments: 0,
      cancelled: 0,
      refunded: 0,
    });
    assert.deepEqual(buildSellerStats(emptyListings, emptyOrderStats, emptyTotals, 0, 0), {
      totalListings: 0,
      activeListings: 0,
      pendingListings: 0,
      soldListings: 0,
      totalOrders: 0,
      totalRevenue: 0,
      pendingShipments: 0,
      totalReviews: 0,
    });
    assert.deepEqual(
      buildAdminStats({
        totalUsers: 0,
        totalSellers: 0,
        listingStats: emptyListings,
        orderStats: emptyOrderStats,
        paymentTotals: emptyTotals,
        pendingSellerApplications: 0,
      }),
      {
        totalUsers: 0,
        totalSellers: 0,
        totalListings: 0,
        totalOrders: 0,
        totalRevenue: 0,
        pendingSellerApplications: 0,
      },
    );
  });
});
