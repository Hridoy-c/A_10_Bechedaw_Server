import { ObjectId, type Document, type WithId } from 'mongodb';
import type { Request } from 'express';
import { db } from '../../config/db.ts';
import { getPage, pageMeta, ServiceError, str, toObjectId } from '../../lib/admin-helpers.ts';
import type { AuthenticatedUser } from '../../middleware/require-auth.ts';

export const reviews = () => db.collection('review');
const orders = () => db.collection('order');
const users = () => db.collection('user');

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

export function formatReview(
  doc: WithId<Document>,
  buyer?: Document | null,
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

  return {
    id: String(doc._id),
    orderId: String(doc.orderId ?? ''),
    listingId: String(doc.listingId ?? ''),
    sellerId: String(doc.sellerId ?? ''),
    buyerId: String(doc.buyerId ?? ''),
    author: typeof buyer?.name === 'string' && buyer.name.trim() ? buyer.name.trim() : 'Verified Buyer',
    authorImage: typeof buyer?.image === 'string' ? buyer.image : null,
    rating: Number(doc.rating ?? 5),
    comment: String(doc.comment ?? ''),
    date: created,
    updatedAt: updated,
  };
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
      distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } as Record<1 | 2 | 3 | 4 | 5, number>,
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
    } as Record<1 | 2 | 3 | 4 | 5, number>,
  };
}

export async function hydrateReviewAuthors(docs: WithId<Document>[]): Promise<ReviewResponse[]> {
  if (docs.length === 0) return [];

  const buyerIds = Array.from(
    new Set(
      docs
        .map((d) => String(d.buyerId ?? ''))
        .filter((id) => ObjectId.isValid(id)),
    ),
  ).map((id) => new ObjectId(id));

  const buyerDocs = buyerIds.length
    ? await users()
        .find({ _id: { $in: buyerIds } }, { projection: { name: 1, image: 1 } })
        .toArray()
    : [];

  const buyerMap = new Map(buyerDocs.map((u) => [String(u._id), u]));

  return docs.map((doc) => formatReview(doc, buyerMap.get(String(doc.buyerId ?? ''))));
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
  const buyerId = toObjectId(userId);
  const { page, limit, skip } = getPage(query);

  const [docs, total] = await Promise.all([
    reviews()
      .find({ buyerId })
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    reviews().countDocuments({ buyerId }),
  ]);

  const data = await hydrateReviewAuthors(docs);
  return { data, ...pageMeta(total, page, limit) };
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

  const existing = await reviews().findOne({ orderId: order._id }, { projection: { _id: 1 } });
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

  const buyer = await users().findOne(
    { _id: toObjectId(user.id) },
    { projection: { name: 1, image: 1 } },
  );

  return {
    review: formatReview(doc as WithId<Document>, buyer),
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

  const buyer = await users().findOne(
    { _id: toObjectId(user.id) },
    { projection: { name: 1, image: 1 } },
  );

  return {
    review: formatReview({ ...existing, rating, comment, updatedAt }, buyer),
  };
}

/** DELETE /api/reviews/:id */
export async function deleteReview(user: AuthenticatedUser, reviewIdText: string) {
  const reviewId = toObjectId(reviewIdText);
  const existing = await reviews().findOne({ _id: reviewId });
  if (!existing) {
    throw new ServiceError('Review not found.', 404);
  }

  if (String(existing.buyerId) !== user.id) {
    throw new ServiceError('You can only delete your own reviews.', 403);
  }

  await reviews().deleteOne({ _id: reviewId });
  return { deleted: true, id: reviewIdText };
}
