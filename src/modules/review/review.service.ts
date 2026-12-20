import { ObjectId, type Document, type WithId } from 'mongodb';
import type { Request } from 'express';
import { db } from '../../config/db.ts';
import { getPage, oneOf, ownerFilter, pageMeta, searchFilter, ServiceError, str, toObjectId } from '../../lib/admin-helpers.ts';
import type { AuthenticatedUser } from '../../middleware/require-auth.ts';

export const reviews = () => db.collection('review');
const orders = () => db.collection('order');
const users = () => db.collection('user');
const listings = () => db.collection('listing');

export type ReviewResponse = {
  id: string;
  orderId: string;
  listingId: string;
  sellerId: string;
  buyerId: string;
  author: string;
  authorImage: string | null;
  rating: number;
  comment: string;
  date: string;
  updatedAt: string | null;
  buyerName?: string;
  buyerImage?: string | null;
  sellerName?: string;
  productName?: string;
  productImage?: string | null;
  lowRating?: boolean;
};

const REVIEW_SORTS = ['newest', 'oldest', 'rating-high', 'rating-low'] as const;
type ReviewSort = (typeof REVIEW_SORTS)[number];

const REVIEW_SORT_FIELDS: Record<ReviewSort, Document> = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  'rating-high': { rating: -1, createdAt: -1, _id: -1 },
  'rating-low': { rating: 1, createdAt: -1, _id: -1 },
};

const NO_MATCH: Document = { _id: { $exists: false } };

type RatingDistribution = Record<1 | 2 | 3 | 4 | 5, number>;

type ReviewSearchTargets = {
  buyerName?: boolean;
  sellerName?: boolean;
  productTitle?: boolean;
};

type ReviewListPlan = {
  filter: Document;
  page: number;
  limit: number;
  skip: number;
  sort: ReviewSort;
};

function parseRating(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 5) {
    throw new ServiceError('Rating must be a whole number between 1 and 5.', 400);
  }
  return num;
}

function parseComment(value: unknown): string {
  const text = str(value);
  if (!text || text.length < 3) {
    throw new ServiceError('Please write a review comment of at least 3 characters.', 400);
  }
  if (text.length > 1000) {
    throw new ServiceError('Review comment must be at most 1000 characters.', 400);
  }
  return text;
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

function roundRating(value: number): number {
  return Math.round(value * 10) / 10;
}

function readableName(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || fallback;
}

function firstImage(doc: Document | null): string | null {
  const images = doc?.images;
  if (Array.isArray(images)) {
    const image = images.find(
      (item): item is string => typeof item === 'string' && Boolean(item.trim()),
    );
    if (image) return image;
  }
  return typeof doc?.image === 'string' && doc.image.trim() ? doc.image : null;
}

/** Include both the string and ObjectId form so legacy string ids still match. */
function mixedIdValues(values: unknown[]): Array<string | ObjectId> {
  const result: Array<string | ObjectId> = [];
  const seen = new Set<string>();

  for (const value of values) {
    const text = String(value ?? '');
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (ObjectId.isValid(text)) result.push(new ObjectId(text));
  }

  return result;
}

function idLookupFilter(values: unknown[]): Document {
  const ids = mixedIdValues(values);
  return ids.length ? { _id: { $in: ids } } : { _id: null };
}

export function formatReview(
  doc: WithId<Document>,
  buyer?: Document | null,
  seller?: Document | null,
  listing?: Document | null,
): ReviewResponse {
  const created =
    doc.createdAt instanceof Date
      ? doc.createdAt.toISOString()
      : typeof doc.createdAt === 'string'
        ? doc.createdAt
        : new Date().toISOString();
  const updated =
    doc.updatedAt instanceof Date
      ? doc.updatedAt.toISOString()
      : typeof doc.updatedAt === 'string'
        ? doc.updatedAt
        : null;
  const rating = Number(doc.rating ?? 5);
  const author = readableName(buyer?.name, 'Verified Buyer');

  const response: ReviewResponse = {
    id: String(doc._id),
    orderId: String(doc.orderId ?? ''),
    listingId: String(doc.listingId ?? ''),
    sellerId: String(doc.sellerId ?? ''),
    buyerId: String(doc.buyerId ?? ''),
    author,
    authorImage: typeof buyer?.image === 'string' ? buyer.image : null,
    rating,
    comment: String(doc.comment ?? ''),
    date: created,
    updatedAt: updated,
    lowRating: rating <= 2,
  };

  // `undefined` means "not hydrated"; `null` means "hydrated but the row was deleted".
  if (buyer !== undefined) {
    response.buyerName = author;
    response.buyerImage = typeof buyer?.image === 'string' ? buyer.image : null;
  }
  if (seller !== undefined) {
    response.sellerName = readableName(seller?.name, 'Seller');
  }
  if (listing !== undefined) {
    response.productName = readableName(listing?.title, 'Listing');
    response.productImage = firstImage(listing ?? null);
  }

  return response;
}

export async function getListingReviewSummary(listingId: ObjectId) {
  const [summary] = await reviews()
    .aggregate([
      { $match: { listingId } },
      {
        $group: {
          _id: '$listingId',
          totalReviews: { $sum: 1 },
          averageRating: { $avg: '$rating' },
          star5: { $sum: { $cond: [{ $eq: ['$rating', 5] }, 1, 0] } },
          star4: { $sum: { $cond: [{ $eq: ['$rating', 4] }, 1, 0] } },
          star3: { $sum: { $cond: [{ $eq: ['$rating', 3] }, 1, 0] } },
          star2: { $sum: { $cond: [{ $eq: ['$rating', 2] }, 1, 0] } },
          star1: { $sum: { $cond: [{ $eq: ['$rating', 1] }, 1, 0] } },
        },
      },
    ])
    .toArray();

  if (!summary) {
    return {
      averageRating: 0,
      totalReviews: 0,
      distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } as RatingDistribution,
    };
  }

  return {
    averageRating: Math.round(Number(summary.averageRating ?? 0) * 10) / 10,
    totalReviews: Number(summary.totalReviews ?? 0),
    distribution: {
      5: Number(summary.star5 ?? 0),
      4: Number(summary.star4 ?? 0),
      3: Number(summary.star3 ?? 0),
      2: Number(summary.star2 ?? 0),
      1: Number(summary.star1 ?? 0),
    } as RatingDistribution,
  };
}

export async function hydrateReviewAuthors(docs: WithId<Document>[]): Promise<ReviewResponse[]> {
  if (docs.length === 0) return [];

  const userIds = mixedIdValues([
    ...docs.map((doc) => doc.buyerId),
    ...docs.map((doc) => doc.sellerId),
  ]);
  const listingIds = mixedIdValues(docs.map((doc) => doc.listingId));

  const [userDocs, listingDocs] = await Promise.all([
    users()
      .find(idLookupFilter(userIds), { projection: { name: 1, image: 1 } })
      .toArray(),
    listings()
      .find(idLookupFilter(listingIds), { projection: { title: 1, images: 1, image: 1 } })
      .toArray(),
  ]);

  const userMap = new Map(userDocs.map((user) => [String(user._id), user]));
  const listingMap = new Map(listingDocs.map((listing) => [String(listing._id), listing]));

  return docs.map((doc) =>
    formatReview(
      doc,
      userMap.get(String(doc.buyerId ?? '')) ?? null,
      userMap.get(String(doc.sellerId ?? '')) ?? null,
      listingMap.get(String(doc.listingId ?? '')) ?? null,
    ),
  );
}

function queryValue(query: Request['query'], key: string): string | undefined {
  const raw = query[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new ServiceError(`Invalid ${key}.`, 400);
  }
  const value = raw.trim();
  return value || undefined;
}

function parseListParams(query: Request['query']) {
  const pageText = queryValue(query, 'page');
  const limitText = queryValue(query, 'limit');

  if (pageText !== undefined && (!/^\d+$/.test(pageText) || Number(pageText) < 1)) {
    throw new ServiceError('Page must be a positive whole number.', 400);
  }
  if (
    limitText !== undefined &&
    (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 500)
  ) {
    throw new ServiceError('Limit must be a whole number between 1 and 500.', 400);
  }

  return getPage(query);
}

function queryRating(query: Request['query']): number | undefined {
  const text = queryValue(query, 'rating');
  if (text === undefined) return undefined;
  if (!/^[1-5]$/.test(text)) {
    throw new ServiceError('Rating must be a whole number between 1 and 5.', 400);
  }
  return Number(text);
}

function queryProductId(query: Request['query']): string | undefined {
  const id = queryValue(query, 'productId');
  if (id !== undefined && !ObjectId.isValid(id)) {
    throw new ServiceError('Invalid product id.', 400);
  }
  return id;
}

function validCalendarDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parseDateBoundary(text: string, key: string, endOfDay: boolean): Date {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!validCalendarDate(year, month, day)) {
      throw new ServiceError(`${key} must be a valid ISO date string.`, 400);
    }

    const date = new Date(Date.UTC(year, month - 1, day));
    if (endOfDay) date.setUTCHours(23, 59, 59, 999);
    return date;
  }

  const dateTime =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      text,
    );
  if (dateTime) {
    const year = Number(dateTime[1]);
    const month = Number(dateTime[2]);
    const day = Number(dateTime[3]);
    const hour = Number(dateTime[4]);
    const minute = Number(dateTime[5]);
    const second = Number(dateTime[6]);
    const offset = dateTime[8];
    const validOffset =
      offset === 'Z' ||
      (Number(offset.slice(1, 3)) <= 23 && Number(offset.slice(4, 6)) <= 59);

    if (
      !validCalendarDate(year, month, day) ||
      hour > 23 ||
      minute > 59 ||
      second > 59 ||
      !validOffset
    ) {
      throw new ServiceError(`${key} must be a valid ISO date string.`, 400);
    }

    const date = new Date(text);
    if (Number.isNaN(date.getTime())) {
      throw new ServiceError(`${key} must be a valid ISO date string.`, 400);
    }
    return date;
  }

  throw new ServiceError(`${key} must be a valid ISO date string.`, 400);
}

function reviewDateFilter(query: Request['query']): Document {
  const fromText = queryValue(query, 'from');
  const toText = queryValue(query, 'to');
  const from = fromText ? parseDateBoundary(fromText, 'from', false) : undefined;
  const to = toText ? parseDateBoundary(toText, 'to', true) : undefined;

  if (from && to && from.getTime() > to.getTime()) {
    throw new ServiceError('from must be before to.', 400);
  }

  const range: Document = {};
  if (from) range.$gte = from;
  if (to) range.$lte = to;
  return Object.keys(range).length ? { createdAt: range } : {};
}

async function searchClause(
  search: string | undefined,
  targets: ReviewSearchTargets,
): Promise<Document | undefined> {
  if (!search) return undefined;

  const clauses: Document[] = [];
  const comment = searchFilter(search, ['comment']);
  if (Object.keys(comment).length) clauses.push(comment);

  const needsUsers = Boolean(targets.buyerName || targets.sellerName);
  const [userDocs, listingDocs] = await Promise.all([
    needsUsers
      ? users()
          .find(searchFilter(search, ['name']), { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]),
    targets.productTitle
      ? listings()
          .find(searchFilter(search, ['title']), { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);

  if (needsUsers && userDocs.length) {
    const ids = mixedIdValues(userDocs.map((user) => user._id));
    if (targets.buyerName) clauses.push({ buyerId: { $in: ids } });
    if (targets.sellerName) clauses.push({ sellerId: { $in: ids } });
  }
  if (targets.productTitle && listingDocs.length) {
    clauses.push({ listingId: { $in: mixedIdValues(listingDocs.map((doc) => doc._id)) } });
  }

  return clauses.length ? { $or: clauses } : NO_MATCH;
}

async function buildReviewListPlan(
  query: Request['query'],
  options: ReviewSearchTargets & { scopes?: Document[] },
): Promise<ReviewListPlan> {
  const { page, limit, skip } = parseListParams(query);
  const sort = oneOf(queryValue(query, 'sort'), REVIEW_SORTS, 'sort') ?? 'newest';
  const rating = queryRating(query);
  const productId = queryProductId(query);

  const and: Document[] = [...(options.scopes ?? [])];
  if (rating !== undefined) and.push({ rating });
  if (productId !== undefined) and.push(ownerFilter(productId, ['listingId']));

  const dates = reviewDateFilter(query);
  if (Object.keys(dates).length) and.push(dates);

  const search = await searchClause(queryValue(query, 'search'), options);
  if (search) and.push(search);

  return {
    filter: and.length ? { $and: and } : {},
    page,
    limit,
    skip,
    sort,
  };
}

const DISTRIBUTION_GROUP: Document = {
  star1: { $sum: { $cond: [{ $eq: ['$rating', 1] }, 1, 0] } },
  star2: { $sum: { $cond: [{ $eq: ['$rating', 2] }, 1, 0] } },
  star3: { $sum: { $cond: [{ $eq: ['$rating', 3] }, 1, 0] } },
  star4: { $sum: { $cond: [{ $eq: ['$rating', 4] }, 1, 0] } },
  star5: { $sum: { $cond: [{ $eq: ['$rating', 5] }, 1, 0] } },
};

async function aggregateReviewStats(filter: Document, extraGroup: Document = {}) {
  const rows = await reviews()
    .aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          totalReviews: { $sum: 1 },
          ratingSum: { $sum: '$rating' },
          ...DISTRIBUTION_GROUP,
          ...extraGroup,
        },
      },
    ])
    .toArray();
  const row = rows[0] ?? {};
  const totalReviews = Number(row.totalReviews ?? 0);
  const distribution: RatingDistribution = {
    1: Number(row.star1 ?? 0),
    2: Number(row.star2 ?? 0),
    3: Number(row.star3 ?? 0),
    4: Number(row.star4 ?? 0),
    5: Number(row.star5 ?? 0),
  };

  return {
    row,
    totalReviews,
    averageRating: totalReviews ? roundRating(Number(row.ratingSum ?? 0) / totalReviews) : 0,
    distribution,
  };
}

function currentMonthRange() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month, 1)),
    end: new Date(Date.UTC(year, month + 1, 1)),
  };
}

async function getAdminReviewStats() {
  const month = currentMonthRange();
  const stats = await aggregateReviewStats({}, {
    thisMonthReviews: {
      $sum: {
        $cond: [
          { $and: [{ $gte: ['$createdAt', month.start] }, { $lt: ['$createdAt', month.end] }] },
          1,
          0,
        ],
      },
    },
    reportedReviews: {
      $sum: { $cond: [{ $lte: ['$rating', 2] }, 1, 0] },
    },
  });

  return {
    totalReviews: stats.totalReviews,
    averageRating: stats.averageRating,
    thisMonthReviews: Number(stats.row.thisMonthReviews ?? 0),
    reportedReviews: Number(stats.row.reportedReviews ?? 0),
  };
}

async function getSellerReviewProducts(sellerId: string) {
  const rows = await reviews()
    .aggregate([
      { $match: ownerFilter(sellerId, ['sellerId']) },
      {
        $group: {
          _id: '$listingId',
          reviewCount: { $sum: 1 },
          ratingSum: { $sum: '$rating' },
        },
      },
    ])
    .toArray();

  const listingIds = rows.map((row) => row._id).filter((id) => id !== undefined && id !== null);
  if (!listingIds.length) return [];

  const listingDocs = await listings()
    .find(idLookupFilter(listingIds), { projection: { title: 1 } })
    .toArray();
  const titleById = new Map(listingDocs.map((doc) => [String(doc._id), readableName(doc.title, 'Product')]));

  return rows
    .map((row) => {
      const id = String(row._id);
      const reviewCount = Number(row.reviewCount ?? 0);
      return {
        id,
        title: titleById.get(id) ?? 'Product',
        reviewCount,
        averageRating: reviewCount ? roundRating(Number(row.ratingSum ?? 0) / reviewCount) : 0,
      };
    })
    .sort((a, b) => b.reviewCount - a.reviewCount || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** GET /api/reviews/listing/:listingId */
export async function listListingReviews(listingIdText: string, query: Request['query']) {
  if (!ObjectId.isValid(listingIdText)) {
    throw new ServiceError('Listing not found.', 404);
  }

  const listingId = new ObjectId(listingIdText);
  const { page, limit, skip } = getPage(query);

  const [docs, summary] = await Promise.all([
    reviews()
      .find({ listingId })
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    getListingReviewSummary(listingId),
  ]);

  const data = await hydrateReviewAuthors(docs);

  return {
    data,
    averageRating: summary.averageRating,
    totalReviews: summary.totalReviews,
    distribution: summary.distribution,
    ...pageMeta(summary.totalReviews, page, limit),
  };
}

/** GET /api/reviews/my */
export async function listMyReviews(userId: string, query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const buyerFilter = ownerFilter(userId, ['buyerId']);

  const [docs, total, stats] = await Promise.all([
    reviews()
      .find(buyerFilter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    reviews().countDocuments(buyerFilter),
    aggregateReviewStats(buyerFilter),
  ]);

  const data = await hydrateReviewAuthors(docs);
  return {
    data,
    stats: {
      totalReviews: stats.totalReviews,
      averageRating: stats.averageRating,
    },
    ...pageMeta(total, page, limit),
  };
}

/** GET /api/reviews/seller */
export async function listSellerReviews(sellerId: string, query: Request['query']) {
  const scope = ownerFilter(sellerId, ['sellerId']);
  const plan = await buildReviewListPlan(query, {
    scopes: [scope],
    buyerName: true,
    productTitle: true,
  });

  const [docs, total] = await Promise.all([
    reviews()
      .find(plan.filter)
      .sort(REVIEW_SORT_FIELDS[plan.sort])
      .skip(plan.skip)
      .limit(plan.limit)
      .toArray(),
    reviews().countDocuments(plan.filter),
  ]);

  const [data, stats, products] = await Promise.all([
    hydrateReviewAuthors(docs),
    aggregateReviewStats(scope),
    getSellerReviewProducts(sellerId),
  ]);

  return {
    data,
    stats: {
      totalReviews: stats.totalReviews,
      averageRating: stats.averageRating,
    },
    distribution: stats.distribution,
    products,
    ...pageMeta(total, plan.page, plan.limit),
  };
}

/** GET /api/admin/reviews */
export async function listAdminReviews(query: Request['query']) {
  const plan = await buildReviewListPlan(query, {
    buyerName: true,
    sellerName: true,
    productTitle: true,
  });

  const [docs, total] = await Promise.all([
    reviews()
      .find(plan.filter)
      .sort(REVIEW_SORT_FIELDS[plan.sort])
      .skip(plan.skip)
      .limit(plan.limit)
      .toArray(),
    reviews().countDocuments(plan.filter),
  ]);

  const [data, stats] = await Promise.all([hydrateReviewAuthors(docs), getAdminReviewStats()]);

  return {
    data,
    stats,
    ...pageMeta(total, plan.page, plan.limit),
  };
}

/** POST /api/reviews */
export async function createReview(user: AuthenticatedUser, body: Record<string, unknown>) {
  const orderIdText = str(body.orderId);
  if (!orderIdText || !ObjectId.isValid(orderIdText)) {
    throw new ServiceError('Order not found.', 404);
  }

  const rating = parseRating(body.rating);
  const comment = parseComment(body.comment);

  const order = await orders().findOne({ _id: new ObjectId(orderIdText) });
  if (!order) {
    throw new ServiceError('Order not found.', 404);
  }

  // Never trust buyerId or sellerId from the frontend: derive from order + verified JWT.
  if (String(order.buyerId) !== user.id) {
    throw new ServiceError('You can only review your own orders.', 403);
  }

  if (String(order.sellerId) === user.id) {
    throw new ServiceError('You cannot review your own product.', 403);
  }

  if (order.status !== 'delivered') {
    throw new ServiceError('You can only review orders that have been delivered.', 409);
  }

  const existing = await reviews().findOne(ownerFilter(orderIdText, ['orderId']), { projection: { _id: 1 } });
  if (existing) {
    throw new ServiceError('You have already reviewed this order.', 409);
  }

  const now = new Date();
  const doc: Document = {
    _id: new ObjectId(),
    orderId: order._id,
    listingId: order.listingId,
    sellerId: order.sellerId,
    buyerId: toObjectId(user.id),
    rating,
    comment,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await reviews().insertOne(doc);
  } catch (error) {
    if (isDuplicateKey(error)) {
      throw new ServiceError('You have already reviewed this order.', 409);
    }
    throw error;
  }

  const [buyer, seller, listing] = await Promise.all([
    users().findOne(idLookupFilter([user.id]), { projection: { name: 1, image: 1 } }),
    users().findOne(idLookupFilter([order.sellerId]), { projection: { name: 1, image: 1 } }),
    listings().findOne(idLookupFilter([order.listingId]), {
      projection: { title: 1, images: 1, image: 1 },
    }),
  ]);

  return {
    review: formatReview(doc as WithId<Document>, buyer, seller, listing),
  };
}

/** PATCH /api/reviews/:id */
export async function updateReview(
  user: AuthenticatedUser,
  reviewIdText: string,
  body: Record<string, unknown>,
) {
  const reviewId = toObjectId(reviewIdText);
  const existing = await reviews().findOne({ _id: reviewId });
  if (!existing) {
    throw new ServiceError('Review not found.', 404);
  }

  if (String(existing.buyerId) !== user.id) {
    throw new ServiceError('You can only edit your own reviews.', 403);
  }

  const rating = body.rating !== undefined ? parseRating(body.rating) : Number(existing.rating);
  const comment = body.comment !== undefined ? parseComment(body.comment) : String(existing.comment);
  const updatedAt = new Date();

  await reviews().updateOne(
    { _id: reviewId },
    { $set: { rating, comment, updatedAt } },
  );

  const [buyer, seller, listing] = await Promise.all([
    users().findOne(idLookupFilter([user.id]), { projection: { name: 1, image: 1 } }),
    users().findOne(idLookupFilter([existing.sellerId]), { projection: { name: 1, image: 1 } }),
    listings().findOne(idLookupFilter([existing.listingId]), {
      projection: { title: 1, images: 1, image: 1 },
    }),
  ]);

  return {
    review: formatReview({ ...existing, rating, comment, updatedAt }, buyer, seller, listing),
  };
}

/** DELETE /api/reviews/:id */
export async function deleteReview(user: AuthenticatedUser, reviewIdText: string) {
  const reviewId = toObjectId(reviewIdText);
  const idFilter = idLookupFilter([reviewIdText, reviewId]);
  const doc = await reviews().findOne(idFilter);
  if (!doc) {
    throw new ServiceError('Review not found.', 404);
  }

  if (String(doc.buyerId) !== user.id) {
    throw new ServiceError('You can only delete your own reviews.', 403);
  }

  await reviews().deleteOne(idFilter);
  return { deleted: true, id: reviewIdText };
}

/** DELETE /api/admin/reviews/:id */
export async function deleteReviewByAdmin(reviewIdText: string) {
  const reviewId = toObjectId(reviewIdText);
  const idFilter = idLookupFilter([reviewIdText, reviewId]);
  const existing = await reviews().findOne(idFilter, { projection: { _id: 1 } });
  if (!existing) {
    throw new ServiceError('Review not found.', 404);
  }

  await reviews().deleteOne(idFilter);
  return { deleted: true, id: reviewIdText };
}
