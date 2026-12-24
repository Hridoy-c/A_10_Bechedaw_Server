
import type { Request } from 'express';
import { ObjectId, type Document, type WithId } from 'mongodb';
import { db } from '../../config/db.ts';
import {
  getPage,
  oneOf,
  ownerFilter,
  pageMeta,
  searchFilter,
  ServiceError,
  str,
  toObjectId,
} from '../../lib/admin-helpers.ts';
import { normalizeImages } from '../../lib/image-upload.ts';
import {
  notifyListingSubmitted,
} from '../notification/notification.events.ts';
import {
  confirmedOrderFilter,
  ownedListingFilter,
  sellerEditReviewPatch,
} from './listing.query.ts';
import { storedRejectionReason } from './listing.moderation.logic.ts';
import {
  LISTING_CONDITIONS,
  LISTING_SORTS,
  LISTING_STATUSES,
  type ListingCondition,
  type ListingInput,
  type ListingSort,
  type ListingStatus,
  type ListingView,
} from './listing.types.ts';

const SORT_FIELDS: Record<ListingSort, Document> = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  'price-asc': { price: 1 },
  'price-desc': { price: -1 },
  views: { views: -1 },
  title: { title: 1 },
};

const listings = () => db.collection('listing');
const categories = () => db.collection('category');
const orders = () => db.collection('order');

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'listing';
}

function requiredText(value: unknown, name: string, min: number, max: number) {
  const text = str(value);

  if (!text) {
    throw new ServiceError(`${name} is required.`, 400);
  }

  if (text.length < min) {
    throw new ServiceError(
      `${name} must be at least ${min} characters.`,
      400,
    );
  }

  if (text.length > max) {
    throw new ServiceError(
      `${name} must be at most ${max} characters.`,
      400,
    );
  }

  return text;
}

function validPrice(value: unknown, fallback?: number) {
  if (value === undefined && fallback !== undefined) return fallback;

  const price = typeof value === 'number' ? value : Number(value);

  if (!Number.isFinite(price) || price < 0.01 || price > 100_000_000) {
    throw new ServiceError(
      'Price must be between 0.01 and 100000000.',
      400,
    );
  }

  return Math.round(price * 100) / 100;
}

function validCondition(value: unknown, fallback?: ListingCondition) {
  if (value === undefined && fallback) return fallback;

  const condition = oneOf(value, LISTING_CONDITIONS, 'condition');

  if (!condition) {
    throw new ServiceError('Condition is required.', 400);
  }

  return condition;
}

function validStatus(value: unknown): ListingStatus | undefined {
  return oneOf(value, LISTING_STATUSES, 'status');
}

function toListing(doc: WithId<Document>): ListingView {
  const condition = String(doc.condition ?? 'used');
  const status = String(doc.status ?? 'pending');

  return {
    id: String(doc._id),
    title: String(doc.title ?? 'Untitled listing'),
    description: String(doc.description ?? ''),
    categoryId: doc.categoryId ? String(doc.categoryId) : '',
    categoryName: String(doc.categoryName ?? ''),
    condition: (LISTING_CONDITIONS as readonly string[]).includes(condition)
      ? (condition as ListingCondition)
      : 'used',
    price: Number(doc.price ?? 0),
    location: String(doc.location ?? ''),
    images: Array.isArray(doc.images)
      ? doc.images.filter(
          (image): image is string => typeof image === 'string',
        )
      : doc.image
        ? [String(doc.image)]
        : [],
    status: (LISTING_STATUSES as readonly string[]).includes(status)
      ? (status as ListingStatus)
      : 'pending',
    rejectionReason: storedRejectionReason(doc.rejectionReason),
    views: Number(doc.views ?? 0),
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

async function resolveCategory(value: unknown) {
  const idText = requiredText(value, 'Category', 1, 100);
  const id = toObjectId(idText);

  const doc = await categories().findOne(
    { _id: id, active: { $ne: false } },
    { projection: { name: 1 } },
  );

  if (!doc) {
    throw new ServiceError('Category not found or inactive.', 400);
  }

  const name = str(doc.name);

  if (!name) {
    throw new ServiceError('Category is missing a name.', 400);
  }

  return { id, name };
}

async function findOwnedListing(userId: string, id: string) {
  const doc = await listings().findOne(ownedListingFilter(userId, id));

  if (!doc) {
    throw new ServiceError('Listing not found.', 404);
  }

  return doc;
}

async function assertNoConfirmedOrder(listingId: string) {
  const order = await orders().findOne(confirmedOrderFilter(listingId), {
    projection: { _id: 1 },
  });

  if (order) {
    throw new ServiceError(
      "This listing can't be changed or deleted because it has confirmed orders.",
      409,
    );
  }
}

/** GET /api/listings/my-listings */
export async function listMyListings(
  userId: string,
  query: Request['query'],
) {
  const { page, limit, skip } = getPage(query);
  const status = validStatus(query.status);
  const sort = oneOf(query.sort, LISTING_SORTS, 'sort') ?? 'newest';

  const and: Document[] = [
    ownerFilter(userId, ['sellerId']),
  ];

  if (status) and.push({ status });

  const search = searchFilter(
    str(query.search),
    ['title', 'description', 'location'],
  );

  if (Object.keys(search).length > 0) {
    and.push(search);
  }

  const filter: Document = { $and: and };

  const [docs, total] = await Promise.all([
    listings()
      .find(filter)
      .sort(SORT_FIELDS[sort])
      .skip(skip)
      .limit(limit)
      .toArray(),
    listings().countDocuments(filter),
  ]);

  return {
    data: docs.map(toListing),
    ...pageMeta(total, page, limit),
  };
}

export async function getListing(userId: string, id: string) {
  return {
    listing: toListing(await findOwnedListing(userId, id)),
  };
}

export async function createListing(
  userId: string,
  body: ListingInput,
) {
  const title = requiredText(body.title, 'Title', 5, 120);
  const description = requiredText(
    body.description,
    'Description',
    20,
    2000,
  );
  const category = await resolveCategory(body.categoryId);
  const condition = validCondition(body.condition);
  const price = validPrice(body.price);
  const location = requiredText(body.location, 'Location', 2, 120);
  const images = await normalizeImages(body.images, slugify(title));

  const now = new Date();

  const doc = {
    _id: new ObjectId(),
    sellerId: new ObjectId(userId),
    categoryId: category.id,
    categoryName: category.name,
    title,
    description,
    condition,
    price,
    location,
    images,
    status: 'pending',
    rejectionReason: null,
    views: 0,
    createdAt: now,
    updatedAt: now,
  };

  await listings().insertOne(doc);
  await notifyListingSubmitted(userId, String(doc._id), title);

  return {
    listing: toListing(doc as WithId<Document>),
  };
}

/**
 * PATCH /api/listings/:id
 *
 * Seller edits a listing:
 * - approved or rejected -> pending; admin must approve again
 * - featured status is removed when resubmitted
 * - blocked when the listing has confirmed orders
 */
export async function updateListing(
  userId: string,
  id: string,
  body: ListingInput,
) {
  const current = await findOwnedListing(userId, id);

  await assertNoConfirmedOrder(id);

  const patch: Document = {};

  if (body.title !== undefined) {
    patch.title = requiredText(body.title, 'Title', 5, 120);
  }

  if (body.description !== undefined) {
    patch.description = requiredText(
      body.description,
      'Description',
      20,
      2000,
    );
  }

  if (body.categoryId !== undefined) {
    const category = await resolveCategory(body.categoryId);
    patch.categoryId = category.id;
    patch.categoryName = category.name;
  }

  if (body.condition !== undefined) {
    patch.condition = validCondition(body.condition);
  }

  if (body.price !== undefined) {
    patch.price = validPrice(body.price);
  }

  if (body.location !== undefined) {
    patch.location = requiredText(
      body.location,
      'Location',
      2,
      120,
    );
  }

  if (body.images !== undefined) {
    patch.images = await normalizeImages(
      body.images,
      slugify(String(patch.title ?? current.title ?? 'listing')),
    );
  }

  if (Object.keys(patch).length === 0) {
    throw new ServiceError('No listing fields were provided.', 400);
  }

  // Approved and rejected listings must be reviewed again after seller edits.
  const previousStatus = String(current.status ?? 'pending');
  const reviewPatch = sellerEditReviewPatch(previousStatus);
  Object.assign(patch, reviewPatch);

  await listings().updateOne(
    { _id: current._id },
    {
      $set: {
        ...patch,
        updatedAt: new Date(),
      },
    },
  );

  if (reviewPatch.status === 'pending') {
    await notifyListingSubmitted(
      userId,
      id,
      String(patch.title ?? current.title ?? 'Listing'),
    );
  }

  return getListing(userId, id);
}

export async function deleteListing(userId: string, id: string) {
  const current = await findOwnedListing(userId, id);

  await assertNoConfirmedOrder(id);

  await listings().deleteOne({
    _id: current._id,
    sellerId: {
      $in: [userId, new ObjectId(userId)],
    },
  });

  return {
    id,
    deleted: true,
  };
}
