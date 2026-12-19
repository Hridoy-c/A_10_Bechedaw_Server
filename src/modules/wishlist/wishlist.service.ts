import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { ServiceError, toObjectId } from '../../lib/admin-helpers.ts';

const MAX_ITEMS = 200;

const wishlist = () => db.collection('wishlist');
const listings = () => db.collection('listing');
const users = () => db.collection('user');

type Availability = 'available' | 'sold' | 'unavailable' | 'removed';

// One wishlist entry per (user, listing). Created once per process; safe to call repeatedly.
let indexReady = false;
async function ensureIndex() {
  if (indexReady) return;
  try {
    await wishlist().createIndex({ userId: 1, listingId: 1 }, { unique: true });
    indexReady = true;
  } catch (error) {
    console.error('Could not create wishlist index:', error);
  }
}

function availabilityOf(status: unknown): Availability {
  if (status === 'approved') return 'available';
  if (status === 'sold') return 'sold';
  return 'unavailable'; // pending / rejected
}

function toListing(doc: Document, sellerName: string) {
  const images = Array.isArray(doc.images) ? doc.images : [];
  const image = images.find((value): value is string => typeof value === 'string') ?? null;

  return {
    id: String(doc._id),
    title: String(doc.title ?? 'Untitled listing'),
    price: Number(doc.price ?? 0),
    category: String(doc.categoryName ?? ''),
    condition: String(doc.condition ?? 'used'),
    location: String(doc.location ?? ''),
    image,
    sellerName,
  };
}

/* GET /api/wishlist */
export async function listWishlist(userId: string) {
  const owner = toObjectId(userId);

  const [entries, total] = await Promise.all([
    wishlist().find({ userId: owner }).sort({ createdAt: -1 }).limit(MAX_ITEMS).toArray(),
    wishlist().countDocuments({ userId: owner }),
  ]);

  const listingDocs = entries.length
    ? await listings().find({ _id: { $in: entries.map((entry) => entry.listingId) } }).toArray()
    : [];
  const listingById = new Map(listingDocs.map((doc) => [String(doc._id), doc]));

  const sellerIds = [...new Set(listingDocs.map((doc) => String(doc.sellerId ?? '')))]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const sellers = sellerIds.length
    ? await users().find({ _id: { $in: sellerIds } }, { projection: { name: 1 } }).toArray()
    : [];
  const sellerNames = new Map(sellers.map((seller) => [String(seller._id), String(seller.name ?? '')]));

  const data = entries.map((entry) => {
    const doc = listingById.get(String(entry.listingId));

    // The listing was deleted: keep the entry so the user can remove it.
    if (!doc) {
      return {
        listingId: String(entry.listingId),
        wishlistedAt: entry.createdAt ?? null,
        availability: 'removed' as Availability,
        listing: null,
      };
    }

    return {
      listingId: String(doc._id),
      wishlistedAt: entry.createdAt ?? null,
      availability: availabilityOf(doc.status),
      listing: toListing(doc, sellerNames.get(String(doc.sellerId)) || 'Seller'),
    };
  });

  return { data, total };
}

/* POST /api/wishlist/:listingId — idempotent, so a duplicate request never creates a second entry. */
export async function addToWishlist(userId: string, listingId: string) {
  const owner = toObjectId(userId);
  const listingOid = toObjectId(listingId);

  const listing = await listings().findOne(
    { _id: listingOid },
    { projection: { status: 1, sellerId: 1 } },
  );
  if (!listing) throw new ServiceError('Listing not found.', 404);
  if (listing.status !== 'approved') {
    throw new ServiceError('This listing is not available to save.', 409);
  }
  if (String(listing.sellerId) === userId) {
    throw new ServiceError("You can't add your own listing to your wishlist.", 400);
  }

  await ensureIndex();

  const result = await wishlist().updateOne(
    { userId: owner, listingId: listingOid },
    { $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );

  return { listingId, added: result.upsertedCount > 0 };
}

/* DELETE /api/wishlist/:listingId — works even if the listing itself no longer exists. */
export async function removeFromWishlist(userId: string, listingId: string) {
  const result = await wishlist().deleteOne({
    userId: toObjectId(userId),
    listingId: toObjectId(listingId),
  });

  return { listingId, removed: result.deletedCount > 0 };
}