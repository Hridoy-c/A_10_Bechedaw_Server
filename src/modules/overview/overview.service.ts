import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { ownerFilter, ServiceError } from '../../lib/admin-helpers.ts';
import { toOrder } from '../order/order.service.ts';
import { hydrateReviewAuthors, reviews } from '../review/review.service.ts';
import { listWishlist } from '../wishlist/wishlist.service.ts';

const orders = () => db.collection('order');
const users = () => db.collection('user');
const listings = () => db.collection('listing');
const categories = () => db.collection('category');

const PAID = ['paid', 'delivered'];
const DAY = 86_400_000;
const RANGES = ['daily', 'weekly', 'monthly'] as const;
type Range = (typeof RANGES)[number];

/* -------------------------------- helpers -------------------------------- */

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;
const text = (v: unknown, fallback = '') => (typeof v === 'string' && v.trim() ? v.trim() : fallback);
const asDate = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null;

const paymentOf = (status: unknown) =>
  status === 'paid' || status === 'delivered'
    ? 'paid'
    : status === 'refunded'
      ? 'refunded'
      : status === 'cancelled'
        ? 'failed'
        : 'pending';

const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const fmt = (d: Date, opts: Intl.DateTimeFormatOptions) =>
  d.toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });

type Bucket = { label: string; start: Date; end: Date; revenue: number; orders: number };
const bucket = (label: string, start: Date, end: Date): Bucket => ({ label, start, end, revenue: 0, orders: 0 });

function makeBuckets(range: Range): Bucket[] {
  const today = startOfDay(new Date());
  const out: Bucket[] = [];

  if (range === 'daily') {
    for (let i = 29; i >= 0; i--) {
      const start = new Date(today.getTime() - i * DAY);
      out.push(bucket(fmt(start, { day: 'numeric', month: 'short' }), start, new Date(start.getTime() + DAY)));
    }
  } else if (range === 'weekly') {
    const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY);
    for (let i = 11; i >= 0; i--) {
      const start = new Date(monday.getTime() - i * 7 * DAY);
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

/** Daily / weekly / monthly revenue from real paid + delivered orders (refunded and cancelled excluded). */
async function revenueSeries(scope: Document) {
  const all = Object.fromEntries(RANGES.map((r) => [r, makeBuckets(r)])) as Record<Range, Bucket[]>;
  const first = new Date(Math.min(...RANGES.map((r) => all[r][0].start.getTime())));

  const docs = await orders()
    .find(
      {
        $and: [
          scope,
          { status: { $in: PAID } },
          { $or: [{ paidAt: { $gte: first } }, { paidAt: { $exists: false }, createdAt: { $gte: first } }] },
        ],
      },
      { projection: { total: 1, paidAt: 1, createdAt: 1 } },
    )
    .limit(50_000)
    .toArray();

  for (const doc of docs) {
    const date = asDate(doc.paidAt ?? doc.createdAt);
    if (!date) continue;
    for (const range of RANGES) {
      const slot = all[range].find((b) => date >= b.start && date < b.end);
      if (slot) {
        slot.revenue += num(doc.total);
        slot.orders += 1;
      }
    }
  }

  return Object.fromEntries(
    RANGES.map((r) => [r, all[r].map((b) => ({ label: b.label, revenue: round2(b.revenue), orders: b.orders }))]),
  ) as Record<Range, { label: string; revenue: number; orders: number }[]>;
}

async function orderStatusCounts(scope: Document) {
  const rows = await orders()
    .aggregate([{ $match: scope }, { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$total' } } }])
    .toArray();

  const count = (s: string) => rows.filter((r) => r._id === s).reduce((a, r) => a + num(r.count), 0);
  const amount = (list: string[]) =>
    rows.filter((r) => list.includes(String(r._id))).reduce((a, r) => a + num(r.amount), 0);

  const status = {
    pending: count('pending'),
    paid: count('paid'),
    delivered: count('delivered'),
    refunded: count('refunded'),
    cancelled: count('cancelled'),
  };

  return {
    status,
    total: status.paid + status.delivered + status.refunded + status.cancelled,
    revenue: round2(amount(PAID)),
  };
}

async function listingCounts(scope: Document) {
  const rows = await listings()
    .aggregate([{ $match: scope }, { $group: { _id: '$status', count: { $sum: 1 } } }])
    .toArray();
  const count = (s: string) => rows.filter((r) => r._id === s).reduce((a, r) => a + num(r.count), 0);

  return {
    total: rows.reduce((a, r) => a + num(r.count), 0),
    approved: count('approved'),
    pending: count('pending'),
    rejected: count('rejected'),
    sold: count('sold'),
  };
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
    status: String(doc.status ?? 'pending'),
    paymentStatus: paymentOf(doc.status),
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

async function monthlyUserSignups(months: number) {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));

  const rows = await users()
    .aggregate([
      { $match: { role: { $ne: 'admin' }, createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, count: { $sum: 1 } } },
    ])
    .toArray();
  const byKey = new Map(rows.map((r) => [String(r._id), num(r.count)]));

  return Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    return { label: fmt(d, { month: 'short', year: '2-digit' }), users: byKey.get(key) ?? 0 };
  });
}

async function dailyOrders(days: number) {
  const start = new Date(startOfDay(new Date()).getTime() - (days - 1) * DAY);
  const docs = await orders()
    .find({ status: { $ne: 'pending' }, createdAt: { $gte: start } }, { projection: { status: 1, createdAt: 1 } })
    .limit(50_000)
    .toArray();

  const points = Array.from({ length: days }, (_, i) => {
    const d = new Date(start.getTime() + i * DAY);
    return { key: d.toISOString().slice(0, 10), label: fmt(d, { day: 'numeric', month: 'short' }), successful: 0, other: 0 };
  });
  const byKey = new Map(points.map((p) => [p.key, p]));

  for (const doc of docs) {
    const date = asDate(doc.createdAt);
    const point = date ? byKey.get(date.toISOString().slice(0, 10)) : undefined;
    if (!point) continue;
    if (PAID.includes(String(doc.status))) point.successful += 1;
    else point.other += 1;
  }

  return points.map(({ label, successful, other }) => ({ label, successful, other }));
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
  const [
    totalUsers,
    totalSellers,
    listingStats,
    orderStats,
    pendingSellerApplications,
    lowRatedReviews,
    userGrowth,
    ordersSeries,
    revenue,
    recentDocs,
    recentUsers,
    recentApps,
    recentListings,
    recentPaid,
  ] = await Promise.all([
    users().countDocuments({ role: { $ne: 'admin' } }),
    users().countDocuments({ role: 'seller', sellerStatus: 'approved' }),
    listingCounts({}),
    orderStatusCounts({}),
    users().countDocuments({ sellerStatus: 'pending', role: { $ne: 'admin' }, banned: { $ne: true } }),
    reviews().countDocuments({ rating: { $lte: 2 } }),
    monthlyUserSignups(6),
    dailyOrders(14),
    revenueSeries({}),
    orders().find({ status: { $ne: 'pending' } }).sort({ createdAt: -1, _id: -1 }).limit(8).toArray(),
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
      .find({ status: { $in: PAID }, paidAt: { $type: 'date' } }, { projection: { title: 1, total: 1, paidAt: 1 } })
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
    stats: {
      totalUsers,
      totalSellers,
      totalListings: listingStats.total,
      totalOrders: orderStats.total,
      totalRevenue: orderStats.revenue,
      pendingSellerApplications,
    },
    revenue,
    ordersSeries,
    userGrowth,
    listingStatus: {
      approved: listingStats.approved,
      pending: listingStats.pending,
      rejected: listingStats.rejected,
      sold: listingStats.sold,
    },
    paymentStatus: {
      paid: orderStats.status.paid + orderStats.status.delivered,
      pending: orderStats.status.pending,
      failed: orderStats.status.cancelled,
      refunded: orderStats.status.refunded,
    },
    pending: {
      sellerApplications: pendingSellerApplications,
      listings: listingStats.pending,
      lowRatedReviews,
      failedPayments: orderStats.status.cancelled,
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

  const [seller, listingStats, orderStats, revenue, reviewStats, listingDocs, orderDocs] = await Promise.all([
    users().findOne(
      { _id: new ObjectId(sellerId) },
      { projection: { name: 1, businessName: 1, image: 1, sellerStatus: 1, sellerSuspended: 1, banned: 1 } },
    ),
    listingCounts(scope),
    orderStatusCounts(scope),
    revenueSeries(scope),
    sellerReviewStats(sellerId),
    listings().find(scope).sort({ createdAt: -1 }).limit(5).toArray(),
    orders()
      .find({ $and: [scope, { status: { $ne: 'pending' } }] })
      .sort({ createdAt: -1, _id: -1 })
      .limit(6)
      .toArray(),
  ]);

  if (!seller) throw new ServiceError('Seller not found.', 404);

  const names = await userNames(orderDocs.map((d) => d.buyerId));
  const s = orderStats.status;

  return {
    profile: {
      name: text(seller.name, 'Seller'),
      businessName: text(seller.businessName) || null,
      image: typeof seller.image === 'string' ? seller.image : null,
      sellerStatus: text(seller.sellerStatus, 'none'),
      suspended: Boolean(seller.sellerSuspended),
      banned: Boolean(seller.banned),
    },
    stats: {
      totalListings: listingStats.total,
      activeListings: listingStats.approved,
      pendingListings: listingStats.pending,
      totalOrders: orderStats.total,
      totalRevenue: orderStats.revenue,
      totalReviews: reviewStats.total,
    },
    sales: {
      totalSales: s.paid + s.delivered,
      completed: s.delivered,
      pending: s.paid,
      cancelled: s.cancelled,
      refunded: s.refunded,
    },
    orderStatus: s,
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
  const notOwn = { sellerId: { $nin: [userId, new ObjectId(userId)] } };

  const [orderStats, recentDocs, deliveredDocs, wishlist, featured, recent, popular] = await Promise.all([
    orderStatusCounts(owner),
    orders()
      .find({ ...owner, status: { $ne: 'pending' } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(6)
      .toArray(),
    orders()
      .find({ ...owner, status: 'delivered' })
      .sort({ deliveredAt: -1, createdAt: -1 })
      .limit(50)
      .toArray(),
    listWishlist(userId),
    listings().find({ status: 'approved', isFeatured: true, ...notOwn }).sort({ createdAt: -1 }).limit(4).toArray(),
    listings().find({ status: 'approved', ...notOwn }).sort({ createdAt: -1 }).limit(4).toArray(),
    listings()
      .aggregate([
        { $match: { status: 'approved' } },
        { $group: { _id: '$categoryId', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
      ])
      .toArray(),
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

  const categoryIds = popular
    .map((row) => String(row._id ?? ''))
    .filter((id) => ObjectId.isValid(id))
    .flatMap((id) => [id, new ObjectId(id)]);
  const categoryDocs = categoryIds.length
    ? await categories()
        .find({ _id: { $in: categoryIds.filter((v): v is ObjectId => v instanceof ObjectId) }, active: { $ne: false } })
        .toArray()
    : [];
  const categoryById = new Map(categoryDocs.map((c) => [String(c._id), c]));
  const popularCategories = popular.flatMap((row) => {
    const category = categoryById.get(String(row._id));
    return category
      ? [{ id: String(category._id), name: text(category.name), slug: text(category.slug), count: num(row.count) }]
      : [];
  });

  const s = orderStats.status;

  return {
    stats: {
      totalOrders: orderStats.total,
      activeOrders: s.paid,
      completedOrders: s.delivered,
      wishlistItems: wishlist.total,
    },
    orderStatus: s,
    recentOrders: recentDocs.map((d) => orderRow(d, names)),
    wishlist: wishlist.data.filter((item) => item.listing).slice(0, 4),
    recommended: {
      featured: featured.map(listingCard),
      recent: recent.map(listingCard),
      categories: popularCategories.slice(0, 6),
    },
    reviewReminders: toReview.slice(0, 4).map((d) => ({ ...toOrder(d as never), review: null })),
    reviewReminderTotal: toReview.length,
  };
}