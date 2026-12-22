import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { ownerFilter, ServiceError } from '../../lib/admin-helpers.ts';
import { toOrder } from '../order/order.service.ts';
import { hydrateReviewAuthors, reviews } from '../review/review.service.ts';
import { listWishlist } from '../wishlist/wishlist.service.ts';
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
  type OrderStatus,
  type PaymentStatus,
  type RevenueSeriesFacets,
} from './overview.query.ts';

const orders = () => db.collection('order');
const users = () => db.collection('user');
const listings = () => db.collection('listing');
const payments = () => db.collection('payments');

/* -------------------------------- helpers -------------------------------- */

const num = (v: unknown) => Number(v ?? 0) || 0;
const text = (v: unknown, fallback = '') => (typeof v === 'string' && v.trim() ? v.trim() : fallback);
const asDate = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null;

function orderStatusOf(value: unknown): OrderStatus {
  return typeof value === 'string' && (ORDER_STATUSES as readonly string[]).includes(value)
    ? (value as OrderStatus)
    : 'pending';
}

function paymentStatusOf(value: unknown): PaymentStatus {
  return value === 'paid' || value === 'failed' || value === 'refunded' ? value : 'unpaid';
}

async function loadOrderStatusCounts(scope: Document) {
  const rows = await orders().aggregate(orderStatusCountsPipeline(scope)).toArray();
  return mapOrderStatusRows(rows as { status?: unknown; count?: unknown }[]);
}

async function loadPaymentStatusCounts(scope: Document) {
  const rows = await orders().aggregate(orderPaymentStatusCountsPipeline(scope)).toArray();
  return mapOrderPaymentStatusRows(rows as { status?: unknown; count?: unknown }[]);
}

async function loadListingCounts(scope: Document) {
  const rows = await listings().aggregate(listingCountsPipeline(scope)).toArray();
  return mapListingCountsRows(rows as { status?: unknown; count?: unknown }[]);
}

async function loadPaymentTotals(scope: Document) {
  const rows = await payments().aggregate(paymentTotalsPipeline(scope)).toArray();
  return mapPaymentTotals(rows[0] as Parameters<typeof mapPaymentTotals>[0]);
}

async function loadRevenueSeries(scope: Document, now: Date) {
  const rows = await payments()
    .aggregate(revenueSeriesPipeline(scope, revenueSeriesStart(now)))
    .toArray();
  return mapRevenueSeriesFacets(rows[0] as RevenueSeriesFacets | undefined, now);
}

async function loadMonthlyUserSignups(months: number, now: Date) {
  const start = makeMonthBuckets(months, now).start;
  const rows = await users().aggregate(monthlyUserSignupsPipeline(start)).toArray();
  return mapMonthlyUserSignups(rows as { key?: unknown; users?: unknown }[], months, now);
}

async function loadMonthlyListingTrends(months: number, now: Date) {
  const start = makeMonthBuckets(months, now).start;
  const rows = await listings().aggregate(monthlyListingTrendsPipeline(start)).toArray();
  return mapMonthlyListingTrends(rows, months, now);
}

async function loadDailyOrderTrends(days: number, now: Date) {
  const start = makeDailyBuckets(days, now)[0].start;
  const rows = await orders().aggregate(dailyOrderTrendsPipeline(start)).toArray();
  return mapDailyOrderTrends(rows, days, now);
}

async function loadMonthlyOrderTrends(months: number, now: Date) {
  const start = makeMonthBuckets(months, now).start;
  const rows = await orders().aggregate(monthlyOrderTrendsPipeline(start)).toArray();
  return mapMonthlyOrderTrends(rows, months, now);
}

async function loadPendingShipments(scope: Document) {
  const rows = await orders().aggregate(pendingShipmentsPipeline(scope)).toArray();
  return mapCountRows(rows as { count?: unknown }[]);
}

async function loadPopularCategories(limit: number) {
  const rows = await listings().aggregate(popularCategoriesPipeline(limit)).toArray();
  return mapPopularCategoriesRows(
    rows as { id?: unknown; name?: unknown; slug?: unknown; count?: unknown }[],
  );
}

async function userNames(ids: unknown[]) {
  const objectIds = [...new Set(ids.map((v) => String(v ?? '')).filter((id) => ObjectId.isValid(id)))].map(
    (id) => new ObjectId(id),
  );
  if (objectIds.length === 0) return new Map<string, string>();

  const docs = await users()
    .find({ _id: { $in: objectIds } }, { projection: { name: 1 } })
    .toArray();
  return new Map(docs.map((u) => [String(u._id), text(u.name, 'User')]));
}

function orderRow(doc: Document, names: Map<string, string>) {
  return {
    id: String(doc._id),
    listingId: String(doc.listingId ?? ''),
    title: text(doc.title, 'Order'),
    image: typeof doc.image === 'string' ? doc.image : null,
    total: num(doc.total),
    status: orderStatusOf(doc.status),
    paymentStatus: paymentStatusOf(doc.paymentStatus),
    buyerName: names.get(String(doc.buyerId ?? '')) ?? 'Buyer',
    sellerName: names.get(String(doc.sellerId ?? '')) ?? 'Seller',
    createdAt: asDate(doc.createdAt),
  };
}

function listingCard(doc: Document) {
  const images = Array.isArray(doc.images) ? doc.images : [];
  return {
    id: String(doc._id),
    title: text(doc.title, 'Untitled listing'),
    price: num(doc.price),
    image: images.find((v): v is string => typeof v === 'string') ?? null,
    category: text(doc.categoryName),
    condition: text(doc.condition, 'used'),
    location: text(doc.location),
  };
}

/* --------------------------------- admin --------------------------------- */

type ActivityType = 'user' | 'seller_application' | 'listing' | 'order' | 'payment';
type Activity = {
  id: string;
  type: ActivityType;
  title: string;
  detail: string;
  amount: number | null;
  date: Date;
  href: string;
};

export async function getAdminOverview() {
  const now = new Date();
  const months = 6;
  const days = 14;

  const [
    totalUsers,
    totalSellers,
    listingStats,
    orderStats,
    paymentTotals,
    paymentStatusCounts,
    pendingSellerApplications,
    lowRatedReviews,
    userGrowth,
    monthlyListings,
    ordersSeries,
    monthlyOrders,
    revenue,
    popularCategories,
    recentDocs,
    recentUsers,
    recentApps,
    recentListings,
    recentPaid,
  ] = await Promise.all([
    users().countDocuments({ role: { $ne: 'admin' } }),
    users().countDocuments({ role: 'seller', sellerStatus: 'approved' }),
    loadListingCounts({}),
    loadOrderStatusCounts({}),
    loadPaymentTotals({}),
    loadPaymentStatusCounts({}),
    users().countDocuments({ sellerStatus: 'pending', role: { $ne: 'admin' }, banned: { $ne: true } }),
    reviews().countDocuments({ rating: { $lte: 2 } }),
    loadMonthlyUserSignups(months, now),
    loadMonthlyListingTrends(months, now),
    loadDailyOrderTrends(days, now),
    loadMonthlyOrderTrends(months, now),
    loadRevenueSeries({}, now),
    loadPopularCategories(8),
    orders().find({}).sort({ createdAt: -1, _id: -1 }).limit(8).toArray(),
    users()
      .find({ role: { $ne: 'admin' }, createdAt: { $type: 'date' } }, { projection: { name: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray(),
    users()
      .find(
        { role: { $ne: 'admin' }, sellerAppliedAt: { $type: 'date' } },
        { projection: { name: 1, businessName: 1, sellerAppliedAt: 1 } },
      )
      .sort({ sellerAppliedAt: -1 })
      .limit(5)
      .toArray(),
    listings()
      .find({}, { projection: { title: 1, categoryName: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray(),
    orders()
      .find(
        { paymentStatus: 'paid', paidAt: { $type: 'date' } },
        { projection: { title: 1, total: 1, paidAt: 1 } },
      )
      .sort({ paidAt: -1 })
      .limit(5)
      .toArray(),
  ]);

  const names = await userNames(recentDocs.flatMap((d) => [d.buyerId, d.sellerId]));
  const recentOrders = recentDocs.map((d) => orderRow(d, names));

  const activities: Activity[] = [];
  const push = (a: Omit<Activity, 'date'> & { date: unknown }) => {
    const date = asDate(a.date);
    if (date) activities.push({ ...a, date });
  };

  recentUsers.forEach((u) =>
    push({
      id: `user-${u._id}`,
      type: 'user',
      title: `${text(u.name, 'A new user')} registered`,
      detail: 'New account created',
      amount: null,
      date: u.createdAt,
      href: '/dashboard/admin/users',
    }),
  );
  recentApps.forEach((u) =>
    push({
      id: `app-${u._id}`,
      type: 'seller_application',
      title: `${text(u.businessName, text(u.name, 'A user'))} applied to sell`,
      detail: 'Seller application submitted',
      amount: null,
      date: u.sellerAppliedAt,
      href: '/dashboard/admin/sellers',
    }),
  );
  recentListings.forEach((l) =>
    push({
      id: `listing-${l._id}`,
      type: 'listing',
      title: `New listing: ${text(l.title, 'Untitled')}`,
      detail: text(l.categoryName, 'Uncategorized'),
      amount: null,
      date: l.createdAt,
      href: '/dashboard/admin/listings',
    }),
  );
  recentDocs.slice(0, 5).forEach((o) =>
    push({
      id: `order-${o._id}`,
      type: 'order',
      title: `${names.get(String(o.buyerId ?? '')) ?? 'A buyer'} placed an order`,
      detail: text(o.title, 'Order'),
      amount: num(o.total),
      date: o.createdAt,
      href: '/dashboard/admin/orders',
    }),
  );
  recentPaid.forEach((o) =>
    push({
      id: `payment-${o._id}`,
      type: 'payment',
      title: 'Payment completed',
      detail: text(o.title, 'Order'),
      amount: num(o.total),
      date: o.paidAt,
      href: '/dashboard/admin/transactions',
    }),
  );
  activities.sort((a, b) => b.date.getTime() - a.date.getTime());

  return {
    stats: buildAdminStats({
      totalUsers,
      totalSellers,
      listingStats,
      orderStats,
      paymentTotals,
      pendingSellerApplications,
    }),
    paymentSummary: paymentTotals,
    revenue,
    ordersSeries,
    monthlyOrders,
    monthlyListings,
    userGrowth,
    listingStatus: {
      approved: listingStats.approved,
      pending: listingStats.pending,
      rejected: listingStats.rejected,
      sold: listingStats.sold,
    },
    orderStatus: orderStats.counts,
    paymentStatus: paymentStatusCounts,
    popularCategories,
    pending: {
      sellerApplications: pendingSellerApplications,
      listings: listingStats.pending,
      lowRatedReviews,
      failedPayments: paymentStatusCounts.failed,
    },
    recentOrders,
    activities: activities.slice(0, 10),
  };
}

/* --------------------------------- seller -------------------------------- */

async function sellerReviewStats(sellerId: string) {
  const scope = ownerFilter(sellerId, ['sellerId']);
  const stars = [1, 2, 3, 4, 5];

  const [row, latestDocs] = await Promise.all([
    reviews()
      .aggregate([
        { $match: scope },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            ratingSum: { $sum: '$rating' },
            ...Object.fromEntries(
              stars.map((n) => [`s${n}`, { $sum: { $cond: [{ $eq: ['$rating', n] }, 1, 0] } }]),
            ),
          },
        },
      ])
      .toArray()
      .then((rows) => rows[0] ?? {}),
    reviews().find(scope).sort({ createdAt: -1, _id: -1 }).limit(4).toArray(),
  ]);

  const total = num(row.total);
  return {
    total,
    average: total ? Math.round((num(row.ratingSum) / total) * 10) / 10 : 0,
    distribution: Object.fromEntries(stars.map((n) => [n, num(row[`s${n}`])])) as Record<number, number>,
    latest: await hydrateReviewAuthors(latestDocs),
  };
}

export async function getSellerOverview(sellerId: string) {
  const scope = ownerFilter(sellerId, ['sellerId']);
  const now = new Date();

  const [
    seller,
    listingStats,
    orderStats,
    totals,
    pendingShipments,
    revenue,
    reviewStats,
    listingDocs,
    orderDocs,
  ] = await Promise.all([
    users().findOne(
      { _id: new ObjectId(sellerId) },
      { projection: { name: 1, businessName: 1, image: 1, sellerStatus: 1, sellerSuspended: 1, banned: 1 } },
    ),
    loadListingCounts(scope),
    loadOrderStatusCounts(scope),
    loadPaymentTotals(scope),
    loadPendingShipments(scope),
    loadRevenueSeries(scope, now),
    sellerReviewStats(sellerId),
    listings().find(scope).sort({ createdAt: -1 }).limit(5).toArray(),
    orders().find(scope).sort({ createdAt: -1, _id: -1 }).limit(6).toArray(),
  ]);

  if (!seller) throw new ServiceError('Seller not found.', 404);

  const names = await userNames(orderDocs.map((d) => d.buyerId));

  return {
    profile: {
      name: text(seller.name, 'Seller'),
      businessName: text(seller.businessName) || null,
      image: typeof seller.image === 'string' ? seller.image : null,
      sellerStatus: text(seller.sellerStatus, 'none'),
      suspended: Boolean(seller.sellerSuspended),
      banned: Boolean(seller.banned),
    },
    stats: buildSellerStats(listingStats, orderStats, totals, pendingShipments, reviewStats.total),
    sales: buildSellerSales(orderStats, totals, pendingShipments),
    orderStatus: orderStats.counts,
    revenue,
    recentListings: listingDocs.map((l) => ({
      ...listingCard(l),
      views: num(l.views),
      status: text(l.status, 'pending'),
      createdAt: asDate(l.createdAt),
    })),
    recentOrders: orderDocs.map((d) => orderRow(d, names)),
    reviews: reviewStats,
  };
}

/* --------------------------------- buyer --------------------------------- */

export async function getBuyerOverview(userId: string) {
  const owner = ownerFilter(userId, ['buyerId', 'userId']);
  const paymentScope = ownerFilter(userId, ['buyerId']);
  const reviewScope = ownerFilter(userId, ['buyerId']);
  const notOwn = { sellerId: { $nin: [userId, new ObjectId(userId)] } };

  const [
    orderStats,
    totals,
    recentDocs,
    deliveredDocs,
    wishlist,
    featured,
    recent,
    popularCategories,
    recentReviews,
  ] = await Promise.all([
    loadOrderStatusCounts(owner),
    loadPaymentTotals(paymentScope),
    orders().find(owner).sort({ createdAt: -1, _id: -1 }).limit(6).toArray(),
    orders()
      .find({ ...owner, status: 'delivered' })
      .sort({ deliveredAt: -1, createdAt: -1 })
      .limit(50)
      .toArray(),
    listWishlist(userId),
    listings().find({ status: 'approved', isFeatured: true, ...notOwn }).sort({ createdAt: -1 }).limit(4).toArray(),
    listings().find({ status: 'approved', ...notOwn }).sort({ createdAt: -1 }).limit(4).toArray(),
    loadPopularCategories(6),
    reviews()
      .find(reviewScope)
      .sort({ createdAt: -1, _id: -1 })
      .limit(4)
      .toArray()
      .then((docs) => hydrateReviewAuthors(docs)),
  ]);

  const names = await userNames(recentDocs.map((d) => d.sellerId));

  // Delivered orders the buyer has not reviewed yet (one review per order is also enforced by a unique index).
  const reviewed = deliveredDocs.length
    ? await reviews()
        .find({ orderId: { $in: deliveredDocs.map((d) => d._id) } }, { projection: { orderId: 1 } })
        .toArray()
    : [];
  const reviewedIds = new Set(reviewed.map((r) => String(r.orderId)));
  const toReview = deliveredDocs.filter((d) => !reviewedIds.has(String(d._id)));

  return {
    stats: buildBuyerStats(orderStats, totals, wishlist.total),
    orderStatus: orderStats.counts,
    recentOrders: recentDocs.map((d) => orderRow(d, names)),
    recentReviews,
    wishlist: wishlist.data.filter((item) => item.listing).slice(0, 4),
    recommended: {
      featured: featured.map(listingCard),
      recent: recent.map(listingCard),
      categories: popularCategories,
    },
    reviewReminders: toReview.slice(0, 4).map((d) => ({ ...toOrder(d as never), review: null })),
    reviewReminderTotal: toReview.length,
  };
}
