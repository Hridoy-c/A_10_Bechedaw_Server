import type { Request } from 'express';
import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { getPage, pageMeta, ServiceError } from '../../lib/admin-helpers.ts';

const listings = () => db.collection('listing');
const users = () => db.collection('user');

const RELATED_LIMIT = 4;

function imagesOf(doc: Document): string[] {
  const images = Array.isArray(doc.images)
    ? doc.images.filter((value): value is string => typeof value === 'string')
    : [];
  return images.length === 0 && typeof doc.image === 'string' ? [doc.image] : images;
}

function toCard(doc: Document) {
  return {
    id: String(doc._id),
    title: String(doc.title ?? 'Untitled listing'),
    description: String(doc.description ?? ''),
    price: Number(doc.price ?? 0),
    categoryId: String(doc.categoryId ?? ''),
    category: String(doc.categoryName ?? ''),
    condition: String(doc.condition ?? 'used'),
    location: String(doc.location ?? ''),
    views: Number(doc.views ?? 0),
    createdAt: doc.createdAt ?? null,
    image: imagesOf(doc)[0] ?? null,
  };
}

/* GET /api/public/listings?limit= (approved listings only, newest first) */
export async function listPublicListings(query: Request['query']) {
  const { page, limit, skip } = getPage(query);
  const filter: Document = { status: 'approved' };

  const [docs, total] = await Promise.all([
    listings().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    listings().countDocuments(filter),
  ]);

  return { data: docs.map(toCard), ...pageMeta(total, page, limit) };
}

/* GET /api/public/listings/:id (approved or sold) */
export async function getPublicListing(id: string) {
  if (!ObjectId.isValid(id)) throw new ServiceError('Listing not found.', 404);

  const doc = await listings().findOne({
    _id: new ObjectId(id),
    status: { $in: ['approved', 'sold'] },
  });
  if (!doc) throw new ServiceError('Listing not found.', 404);

  const sellerId = String(doc.sellerId ?? '');
  const seller = ObjectId.isValid(sellerId)
    ? await users().findOne(
        { _id: new ObjectId(sellerId) },
        {
          projection: {
            name: 1,
            image: 1,
            createdAt: 1,
            sellerStatus: 1,
            sellerSuspended: 1,
            banned: 1,
          },
        },
      )
    : null;

  const relatedDocs = doc.categoryId
    ? await listings()
        .find({
          categoryId: { $in: [String(doc.categoryId), doc.categoryId] },
          status: 'approved',
          _id: { $ne: doc._id },
        })
        .sort({ createdAt: -1 })
        .limit(RELATED_LIMIT)
        .toArray()
    : [];

  const status =
    doc.status === 'sold'
      ? 'sold'
      : seller?.banned || seller?.sellerSuspended
        ? 'unavailable'
        : 'available';

  return {
    listing: {
      ...toCard(doc),
      images: imagesOf(doc),
      status,
      seller: {
        id: sellerId,
        name: String(seller?.name ?? 'Seller'),
        image: typeof seller?.image === 'string' ? seller.image : null,
        verified: seller?.sellerStatus === 'approved',
        memberSince: seller?.createdAt ?? doc.createdAt ?? null,
      },
    },
    related: relatedDocs.map(toCard),
  };
}