import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { hiddenSellerIds } from '../../lib/seller-visibility.ts';

const listings = () => db.collection('listing');
const categories = () => db.collection('category');
const users = () => db.collection('user');
const orders = () => db.collection('order');
const reviews = () => db.collection('review');

const text = (v: unknown, fallback = '') => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

function imageOf(doc: Document): string | null {
  const images = Array.isArray(doc.images) ? doc.images.filter((v): v is string => typeof v === 'string') : [];
  return images[0] ?? (typeof doc.image === 'string' ? doc.image : null);
}

function toCard(doc: Document) {
  return {
    id: String(doc._id),
    title: text(doc.title, 'Untitled listing'),
    price: Number(doc.price ?? 0) || 0,
    category: text(doc.categoryName),
    categoryId: String(doc.categoryId ?? ''),
    condition: text(doc.condition, 'used'),
    location: text(doc.location),
    views: Number(doc.views ?? 0) || 0,
    isFeatured: Boolean(doc.isFeatured),
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
    image: imageOf(doc),
  };
}

async function topSellers(limit: number, approved: Document) {
 const grouped = await listings()
    .aggregate<{ _id: string; activeListings: number; categories: string[] }>([
      { $match: approved },
      {
        $group: {
          _id: { $toString: '$sellerId' },
          activeListings: { $sum: 1 },
          categories: { $addToSet: '$categoryName' },
        },
      },
      { $sort: { activeListings: -1 } },
      { $limit: 24 },
    ])
    .toArray();

  const ids = grouped.map((g) => g._id).filter((id) => ObjectId.isValid(id));
  if (!ids.length) return [];
  const oids = ids.map((id) => new ObjectId(id));

  const [sellerDocs, ratings] = await Promise.all([
    users()
      .find(
        {
          _id: { $in: oids },
          sellerStatus: 'approved',
          banned: { $ne: true },
          sellerSuspended: { $ne: true },
        },
        { projection: { name: 1, image: 1, businessName: 1, city: 1 } },
      )
      .toArray(),
    reviews()
      .aggregate<{ _id: ObjectId; rating: number; reviewCount: number }>([
        { $match: { sellerId: { $in: oids } } },
        { $group: { _id: '$sellerId', rating: { $avg: '$rating' }, reviewCount: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const ratingBy = new Map(ratings.map((r) => [String(r._id), r]));
  const sellerBy = new Map(sellerDocs.map((s) => [String(s._id), s]));

  return grouped
    .filter((g) => sellerBy.has(g._id))
    .map((g) => {
      const seller = sellerBy.get(g._id)!;
      const rate = ratingBy.get(g._id);
      return {
        id: g._id,
        name: text(seller.businessName, text(seller.name, 'Seller')),
        image: typeof seller.image === 'string' ? seller.image : null,
        city: text(seller.city),
        specialty: g.categories.filter(Boolean).slice(0, 2).join(' & '),
        activeListings: g.activeListings,
        rating: rate ? Math.round(rate.rating * 10) / 10 : null,
        reviewCount: rate?.reviewCount ?? 0,
      };
    })
    .sort(
      (a, b) =>
        b.reviewCount - a.reviewCount ||
        (b.rating ?? 0) - (a.rating ?? 0) ||
        b.activeListings - a.activeListings,
    )
    .slice(0, limit);
}

function testimonialName(doc: Document | undefined, fallback: string): string {
  if (!doc) return fallback;
  const name = text(doc.name, text(doc.fullName, fallback));
  return name;
}

function testimonialFirstImage(doc: Document | undefined): string | null {
  if (!doc) return null;
  const images = Array.isArray(doc.images)
    ? doc.images.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    : [];
  if (images[0]) return images[0];
  return typeof doc.image === 'string' && doc.image.trim() ? doc.image.trim() : null;
}

function idFilter(values: string[]): Document {
  const ids: Array<string | ObjectId> = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    ids.push(value);
    if (ObjectId.isValid(value)) ids.push(new ObjectId(value));
  }
  return { _id: { $in: ids } };
}

/**
 * Real order-backed reviews only. There is no approval/status field on
 * `review`; records are only created after a delivered order. When there are
 * no usable reviews the homepage omits the testimonials section.
 */
async function recentTestimonials(limit = 6) {
  const docs = await reviews()
    .find({
      rating: { $gte: 4, $lte: 5 },
      comment: { $type: 'string', $regex: /\S/ },
    })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .toArray();

  if (!docs.length) return [];

  const buyerIds = docs.map((doc) => String(doc.buyerId ?? '')).filter(Boolean);
  const listingIds = docs.map((doc) => String(doc.listingId ?? '')).filter(Boolean);
  const [buyers, listingDocs] = await Promise.all([
    buyerIds.length
      ? users()
          .find(idFilter(buyerIds), { projection: { name: 1, fullName: 1, image: 1 } })
          .toArray()
      : Promise.resolve([]),
    listingIds.length
      ? listings()
          .find(idFilter(listingIds), { projection: { title: 1, images: 1, image: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);

  const buyerBy = new Map(buyers.map((buyer) => [String(buyer._id), buyer]));
  const listingBy = new Map(listingDocs.map((listing) => [String(listing._id), listing]));

  return docs
    .map((doc) => {
      const comment = text(doc.comment);
      if (!comment) return null;
      const buyer = buyerBy.get(String(doc.buyerId ?? ''));
      const listing = listingBy.get(String(doc.listingId ?? ''));
      return {
        id: String(doc._id),
        author: testimonialName(buyer, 'Bechedaw buyer'),
        authorImage: typeof buyer?.image === 'string' && buyer.image ? buyer.image : null,
        rating: Math.min(5, Math.max(1, Number(doc.rating) || 5)),
        comment: comment.slice(0, 600),
        date: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
        productName: listing ? text(listing.title) : null,
        productImage: testimonialFirstImage(listing),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

/* GET /api/public/home: everything the home page needs, in one request. */
export async function getHomeData() {
    const hidden = await hiddenSellerIds();
  const APPROVED: Document = {
    status: 'approved',
    ...(hidden.length ? { sellerId: { $nin: hidden } } : {}),
  };
  const [
    listingCount,
    sellerCount,
    deliveredCount,
    categoryDocs,
    categoryCounts,
    featuredDocs,
    recentDocs,
    popularDocs,
    under5k,
    under20k,
    under50k,
    sellers,
    testimonials,
  ] = await Promise.all([
    listings().countDocuments(APPROVED),
    users().countDocuments({ sellerStatus: 'approved', banned: { $ne: true }, sellerSuspended: { $ne: true } }),
    orders().countDocuments({ status: 'delivered' }),
    categories()
      .find({ active: { $ne: false } }, { projection: { name: 1, slug: 1, description: 1, image: 1 } })
      .sort({ name: 1 })
      .toArray(),
    listings()
      .aggregate<{ _id: string; count: number }>([
        { $match: APPROVED },
        { $group: { _id: { $toString: '$categoryId' }, count: { $sum: 1 } } },
      ])
      .toArray(),
    listings().find(APPROVED).sort({ isFeatured: -1, views: -1, _id: -1 }).limit(6).toArray(),
    listings().find(APPROVED).sort({ createdAt: -1, _id: -1 }).limit(12).toArray(),
    listings().find(APPROVED).sort({ views: -1, _id: -1 }).limit(1).toArray(),
    listings().countDocuments({ ...APPROVED, price: { $lte: 5000 } }),
    listings().countDocuments({ ...APPROVED, price: { $lte: 20000 } }),
    listings().countDocuments({ ...APPROVED, price: { $lte: 50000 } }),
    topSellers(3, APPROVED),
    recentTestimonials(6),
  ]);

  const countBy = new Map(categoryCounts.map((c) => [c._id, c.count]));

  return {
    stats: {
      listings: listingCount,
      categories: categoryDocs.length,
      sellers: sellerCount,
      delivered: deliveredCount,
    },
    categories: categoryDocs.map((c) => ({
      id: String(c._id),
      name: text(c.name),
      slug: text(c.slug),
      description: typeof c.description === 'string' ? c.description : null,
      image: typeof c.image === 'string' && c.image ? c.image : null,
      listingCount: countBy.get(String(c._id)) ?? 0,
    })),
    featured: featuredDocs.map(toCard),
    recent: recentDocs.map(toCard),
    popular: popularDocs[0] ? toCard(popularDocs[0]) : null,
    budget: { under5k, under20k, under50k },
    sellers,
    testimonials,
  };
}