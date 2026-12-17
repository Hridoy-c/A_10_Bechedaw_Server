import { ObjectId, type Document, type WithId } from 'mongodb';
import { db } from '../../config/db.ts';

export type SellerAction = 'approve' | 'reject' | 'suspend' | 'ban' | 'reactivate';
type DisplayStatus = 'pending' | 'approved' | 'rejected' | 'suspended' | 'banned';

export class ServiceError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Anyone who has applied to sell lives in the Better Auth "user" collection. */
const SELLER_STATUSES = ['pending', 'approved', 'rejected'];
const users = () => db.collection('user');

const SELLER_FIELDS = {
  name: 1,
  email: 1,
  image: 1,
  phone: 1,
  address: 1,
  businessName: 1,
  businessDescription: 1,
  nidNumber: 1,
  documents: 1,
  documentUrl: 1,
  sellerStatus: 1,
  sellerSuspended: 1,
  banned: 1,
  rejectionReason: 1,
  sellerAppliedAt: 1,
  createdAt: 1,
};

function toObjectId(id: string) {
  if (!ObjectId.isValid(id)) throw new ServiceError('Invalid seller id.', 400);
  return new ObjectId(id);
}

function getStatus(doc: Document): DisplayStatus {
  if (doc.banned) return 'banned';
  if (doc.sellerSuspended) return 'suspended';
  return doc.sellerStatus as DisplayStatus;
}

function toSeller(doc: WithId<Document>) {
  return {
    id: String(doc._id),
    name: doc.name ?? '',
    email: doc.email ?? '',
    image: doc.image ?? null,
    phone: doc.phone ?? null,
    address: doc.address ?? null,
    businessName: doc.businessName ?? null,
    businessDescription: doc.businessDescription ?? null,
    nidNumber: doc.nidNumber ?? null,
    documents: Array.isArray(doc.documents) ? doc.documents : doc.documentUrl ? [doc.documentUrl] : [],
    sellerStatus: doc.sellerStatus as 'pending' | 'approved' | 'rejected',
    banned: Boolean(doc.banned),
    suspended: Boolean(doc.sellerSuspended),
    rejectionReason: doc.rejectionReason ?? null,
    appliedAt: doc.sellerAppliedAt ?? doc.createdAt ?? null,
    createdAt: doc.createdAt ?? null,
  };
}

async function findSeller(id: string) {
  const doc = await users().findOne(
    { _id: toObjectId(id), sellerStatus: { $in: SELLER_STATUSES } },
    { projection: SELLER_FIELDS },
  );
  if (!doc) throw new ServiceError('Seller not found.', 404);
  return doc;
}

/* --------------------------------- reads --------------------------------- */

export async function listSellers() {
  const docs = await users()
    .find({ sellerStatus: { $in: SELLER_STATUSES } }, { projection: SELLER_FIELDS })
    .sort({ createdAt: -1 })
    .toArray();

  return docs.map(toSeller);
}

/**
 * Seller profile plus their listings and sales.
 * Assumes "listing" and "order" collections that store the seller's id in `sellerId`
 * (string or ObjectId) and an order amount in `total`. Missing data simply comes back empty.
 */
export async function getSellerDetails(id: string) {
  const seller = toSeller(await findSeller(id));
  const match = { sellerId: { $in: [id, toObjectId(id)] } };

  const [listings, listingsCount, sales, totals] = await Promise.all([
    db.collection('listing').find(match).sort({ createdAt: -1 }).limit(50).toArray(),
    db.collection('listing').countDocuments(match),
    db.collection('order').find(match).sort({ createdAt: -1 }).limit(50).toArray(),
    db
      .collection('order')
      .aggregate([{ $match: match }, { $group: { _id: null, count: { $sum: 1 }, revenue: { $sum: '$total' } } }])
      .toArray(),
  ]);

  return {
    seller,
    listingsCount,
    listings: listings.map((l) => ({
      id: String(l._id),
      title: l.title ?? 'Untitled listing',
      price: Number(l.price ?? 0),
      status: String(l.status ?? 'active'),
      createdAt: l.createdAt ?? null,
    })),
    salesCount: Number(totals[0]?.count ?? 0),
    revenue: Number(totals[0]?.revenue ?? 0),
    sales: sales.map((o) => ({
      id: String(o._id),
      title: o.title ?? o.listingTitle ?? 'Order',
      total: Number(o.total ?? o.amount ?? 0),
      status: String(o.status ?? 'pending'),
      createdAt: o.createdAt ?? null,
    })),
  };
}

/* -------------------------------- actions -------------------------------- */

const RULES: Record<
  SellerAction,
  { from: DisplayStatus[]; set: (reason?: string) => Record<string, unknown> }
> = {
  approve: {
    from: ['pending'],
    set: () => ({ sellerStatus: 'approved', role: 'seller', rejectionReason: null, sellerSuspended: false }),
  },
  reject: {
    from: ['pending'],
    set: (reason) => ({ sellerStatus: 'rejected', role: 'user', rejectionReason: reason?.trim() || null }),
  },
  suspend: { from: ['approved'], set: () => ({ sellerSuspended: true }) },
  ban: { from: ['approved', 'suspended'], set: () => ({ banned: true }) },
  reactivate: { from: ['suspended', 'banned'], set: () => ({ sellerSuspended: false, banned: false }) },
};

export async function applySellerAction(id: string, action: SellerAction, reason?: string) {
  const doc = await findSeller(id);
  const status = getStatus(doc);
  const rule = RULES[action];

  if (!rule.from.includes(status)) {
    throw new ServiceError(`You can't ${action} a seller whose status is "${status}".`, 409);
  }

  await users().updateOne({ _id: doc._id }, { $set: { ...rule.set(reason), updatedAt: new Date() } });
  return toSeller(await findSeller(id));
}
