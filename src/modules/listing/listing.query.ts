import { ObjectId, type Document } from 'mongodb';

import {
  ownerFilter,
  toObjectId,
} from '../../lib/admin-helpers.ts';

export const PUBLIC_LISTING_SORTS = [
  'newest',
  'oldest',
  'price-asc',
  'price-desc',
  'views',
] as const;

export type PublicListingSort = (typeof PUBLIC_LISTING_SORTS)[number];

const PUBLIC_SORT_FIELDS: Record<PublicListingSort, Document> = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  'price-asc': { price: 1 },
  'price-desc': { price: -1 },
  views: { views: -1 },
};

/** Deterministic public sort order: requested field first, `_id` tie-breaker. */
export function publicListingSortSpec(sort: PublicListingSort): Document {
  return { ...PUBLIC_SORT_FIELDS[sort], _id: -1 };
}

/** Match only publicly visible listings: approved and not owned by a hidden seller. */
export function publicListingMatch(
  hiddenSellerIds: Array<ObjectId | string> = [],
): Document {
  return {
    status: 'approved',
    ...(hiddenSellerIds.length
      ? { sellerId: { $nin: hiddenSellerIds } }
      : {}),
  };
}

/** Aggregation pipeline counting publicly visible listings per category. */
export function categoryListingCountsPipeline(
  hiddenSellerIds: Array<ObjectId | string> = [],
): Document[] {
  return [
    { $match: publicListingMatch(hiddenSellerIds) },
    {
      $group: {
        _id: { $toString: '$categoryId' },
        count: { $sum: 1 },
      },
    },
  ];
}

/** Converts category count aggregation rows into a safe id -> count map. */
export function categoryListingCountMap(
  rows: Array<{ _id?: unknown; count?: unknown }> | null | undefined,
): Map<string, number> {
  const counts = new Map<string, number>();

  for (const row of rows ?? []) {
    const id = typeof row._id === 'string' ? row._id.trim() : '';
    const raw = Number(row.count);

    if (!id || !Number.isFinite(raw) || raw <= 0) continue;

    counts.set(id, Math.floor(raw));
  }

  return counts;
}

/** Filter for one seller-owned listing; another seller can never match it. */
export function ownedListingFilter(userId: string, id: string): Document {
  return {
    $and: [
      { _id: toObjectId(id) },
      ownerFilter(userId, ['sellerId']),
    ],
  };
}

/** Matches orders that lock a listing against seller edits or deletion. */
export function confirmedOrderFilter(listingId: string): Document {
  const objectId = toObjectId(listingId);
  const ids = { $in: [listingId, objectId] };

  return {
    $and: [
      {
        $or: [
          {
            status: {
              $in: [
                'paid',
                'confirmed',
                'completed',
                'processing',
                'shipped',
                'delivered',
              ],
            },
          },
          { status: 'pending', paymentStatus: 'paid' },
        ],
      },
      {
        $or: [
          { listingId: ids },
          { 'items.listingId': ids },
          { 'item.listingId': ids },
          { listing: ids },
          { 'items.listing': ids },
        ],
      },
    ],
  };
}

/**
 * Status patch after a seller edits a listing. Approved and rejected listings
 * must return to pending admin review; featured status is cleared as well.
 */
export function sellerEditReviewPatch(currentStatus: string): Document {
  if (currentStatus === 'approved') {
    return { status: 'pending', isFeatured: false, rejectionReason: null };
  }

  if (currentStatus === 'rejected') {
    return { status: 'pending', isFeatured: false, rejectionReason: null };
  }

  return {};
}

/** Only approved or sold public listings can receive a view increment. */
export function listingViewFilter(
  id: ObjectId,
  hiddenSellerIds: Array<ObjectId | string> = [],
): Document {
  return {
    _id: id,
    status: { $in: ['approved', 'sold'] },
    ...(hiddenSellerIds.length
      ? { sellerId: { $nin: hiddenSellerIds } }
      : {}),
  };
}

/** Server-controlled atomic view increment; clients cannot supply a value. */
export function listingViewIncrement(): Document {
  return { $inc: { views: 1 } };
}
