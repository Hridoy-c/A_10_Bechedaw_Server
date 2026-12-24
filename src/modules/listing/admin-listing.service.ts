import type { Request } from 'express';
import type { Document } from 'mongodb';
import { ObjectId } from 'mongodb';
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
import { notifyListingReviewed } from '../notification/notification.events.ts';
import {
  buildAdminListingModerationPatch,
  storedRejectionReason,
} from './listing.moderation.logic.ts';

const listings = () => db.collection('listing');
const users = () => db.collection('user');
const orders = () => db.collection('order');

const STATUSES = ['pending', 'approved', 'rejected', 'sold'] as const;
const SORTS = ['newest', 'oldest', 'price-asc', 'price-desc', 'views'] as const;

const SORT_FIELDS: Record<string, Document> = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  'price-asc': { price: 1 },
  'price-desc': { price: -1 },
  views: { views: -1 },
};

function toListing(doc: Document) {
  return {
    id: String(doc._id),
    title: String(doc.title ?? ''),
    description: String(doc.description ?? ''),
    images: Array.isArray(doc.images) ? doc.images : [],
    price: Number(doc.price ?? 0),
    categoryId: String(doc.categoryId ?? ''),
    categoryName: String(doc.categoryName ?? ''),
    condition: String(doc.condition ?? 'used'),
    location: String(doc.location ?? ''),
    sellerId: String(doc.sellerId ?? ''),
    status: String(doc.status ?? 'pending'),
    rejectionReason: storedRejectionReason(doc.rejectionReason),
    isFeatured: Boolean(doc.isFeatured),
    views: Number(doc.views ?? 0),
    createdAt: doc.createdAt ?? null,
  };
}

async function findListing(id: string) {
  const listing = await listings().findOne({ _id: toObjectId(id) });

  if (!listing) {
    throw new ServiceError('Listing not found.', 404);
  }

  return listing;
}

async function attachSeller(doc: Document) {
  const sellerId = doc.sellerId;

  let seller = null;

  if (sellerId) {
    const idText = String(sellerId);

    if (ObjectId.isValid(idText)) {
      const user = await users().findOne(
        { _id: new ObjectId(idText) },
        { projection: { name: 1, email: 1, businessName: 1 } },
      );

      if (user) {
        seller = {
          name: String(user.name ?? ''),
          email: String(user.email ?? ''),
          businessName: String(user.businessName ?? ''),
        };
      }
    }
  }

  return { ...toListing(doc), seller };
}

/* GET /api/admin/listings */
export async function listAdminListings(query: Request['query']) {
  const { page, limit, skip } = getPage(query);

  const status = oneOf(query.status, STATUSES, 'status');
  const sort = oneOf(query.sort, SORTS, 'sort') ?? 'newest';

  const and: Document[] = [];

  if (status) and.push({ status });

  const categoryId = str(query.categoryId);
  if (categoryId) {
    if (!ObjectId.isValid(categoryId)) {
      throw new ServiceError('Invalid category id.', 400);
    }

    and.push({
      categoryId: { $in: [categoryId, new ObjectId(categoryId)] },
    });
  }

  // Filter by seller (used by Manage Sellers -> "View Listings").
  const sellerId = str(query.sellerId);
  if (sellerId) {
    and.push(ownerFilter(sellerId, ['sellerId']));
  }

  const search = searchFilter(
    str(query.search),
    ['title', 'description', 'location', 'categoryName'],
  );

  if (Object.keys(search).length) and.push(search);

  const filter: Document = and.length ? { $and: and } : {};

  const [docs, total] = await Promise.all([
    listings()
      .find(filter)
      .sort(SORT_FIELDS[sort])
      .skip(skip)
      .limit(limit)
      .toArray(),
    listings().countDocuments(filter),
  ]);

  const data = await Promise.all(docs.map(attachSeller));

  return { data, ...pageMeta(total, page, limit) };
}

/* PATCH /api/admin/listings/:id */
export async function updateAdminListing(
  id: string,
  body: Record<string, unknown>,
) {
  const current = await findListing(id);
  const patch: Document = {};
  let notifyStatus: 'approved' | 'rejected' | undefined;

  if (body.status !== undefined || body.rejectionReason !== undefined) {
    const moderation = buildAdminListingModerationPatch({
      currentStatus: String(current.status ?? 'pending'),
      currentRejectionReason: current.rejectionReason,
      status: body.status,
      rejectionReason: body.rejectionReason,
    });

    Object.assign(patch, moderation.patch);
    notifyStatus = moderation.notifyStatus;
  }

  if (body.isFeatured !== undefined) {
    if (typeof body.isFeatured !== 'boolean') {
      throw new ServiceError('isFeatured must be true or false.', 400);
    }

    patch.isFeatured = body.isFeatured;
  }

  if (Object.keys(patch).length === 0) {
    throw new ServiceError('No valid listing changes provided.', 400);
  }

  patch.updatedAt = new Date();

  await listings().updateOne(
    { _id: current._id },
    { $set: patch },
  );

  const updated = await findListing(id);

  if (notifyStatus) {
    await notifyListingReviewed(
      String(current.sellerId ?? ''),
      id,
      String(updated.title ?? current.title ?? 'Listing'),
      notifyStatus,
      storedRejectionReason(updated.rejectionReason),
    );
  }

  return { listing: await attachSeller(updated) };
}

/* DELETE /api/admin/listings/:id */
export async function deleteAdminListing(id: string) {
  const current = await findListing(id);
  const listingObjectId = current._id;
  const listingIds = { $in: [id, listingObjectId] };

  const order = await orders().findOne({
    $or: [
      { listingId: listingIds },
      { 'items.listingId': listingIds },
      { 'item.listingId': listingIds },
    ],
  });

  if (order) {
    throw new ServiceError(
      'Cannot delete this listing because it is connected to an order.',
      409,
    );
  }

  await listings().deleteOne({ _id: listingObjectId });

  return { id, deleted: true };
}
