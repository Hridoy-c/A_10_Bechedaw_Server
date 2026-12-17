import type { Request } from "express";
import type { Document, WithId } from "mongodb";
import { db } from "../../config/db.ts";
import {
  getPage, oneOf, ownerFilter, pageMeta, searchFilter, ServiceError, str, toObjectId,
} from "../../lib/admin-helpers.ts";

export type SellerAction =
  | "approve"
  | "reject"
  | "suspend"
  | "reactivate"
  | "ban"
  | "unban";
type DisplayStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "suspended"
  | "banned";

const STATUS_FILTERS = [
  "pending",
  "approved",
  "rejected",
  "suspended",
  "banned",
] as const;
const SELLER_STATUSES = ["pending", "approved", "rejected"];

const users = () => db.collection("user");

// Sellers = users who applied to sell. Admin accounts are never listed or acted on here.
const BASE = { sellerStatus: { $in: SELLER_STATUSES }, role: { $ne: "admin" } };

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

function getStatus(doc: Document): DisplayStatus {
  if (doc.banned) return "banned";
  if (doc.sellerSuspended) return "suspended";
  return doc.sellerStatus as DisplayStatus;
}

function statusFilter(
  status: (typeof STATUS_FILTERS)[number] | undefined,
): Document {
  if (!status) return {};
  if (status === "banned") return { banned: true };
  if (status === "suspended")
    return { banned: { $ne: true }, sellerSuspended: true };
  return {
    sellerStatus: status,
    banned: { $ne: true },
    sellerSuspended: { $ne: true },
  };
}

function toSeller(doc: WithId<Document>) {
  return {
    id: String(doc._id),
    name: doc.name ?? "",
    email: doc.email ?? "",
    image: doc.image ?? null,
    phone: doc.phone ?? null,
    address: doc.address ?? null,
    businessName: doc.businessName ?? null,
    businessDescription: doc.businessDescription ?? null,
    nidNumber: doc.nidNumber ?? null,
    documents: Array.isArray(doc.documents)
      ? doc.documents
      : doc.documentUrl
        ? [doc.documentUrl]
        : [],
    sellerStatus: doc.sellerStatus as "pending" | "approved" | "rejected",
    banned: Boolean(doc.banned),
    suspended: Boolean(doc.sellerSuspended),
    rejectionReason: doc.rejectionReason ?? null,
    appliedAt: doc.sellerAppliedAt ?? doc.createdAt ?? null,
    createdAt: doc.createdAt ?? null,
  };
}

async function findSeller(id: string) {
  const doc = await users().findOne(
    { _id: toObjectId(id), ...BASE },
    { projection: SELLER_FIELDS },
  );
  if (!doc) throw new ServiceError("Seller not found.", 404);
  return doc;
}

/* --------------------------------- reads --------------------------------- */

/** ?search=(name|email|business)&status=pending|approved|rejected|suspended|banned&page=&limit= */
export async function listSellers(query: Request["query"]) {
  const { page, limit, skip } = getPage(query);
  const status = oneOf(query.status, STATUS_FILTERS, "status");

  const filter: Document = {
    ...BASE,
    ...statusFilter(status),
    ...searchFilter(str(query.search), ["name", "email", "businessName"]),
  };

  const [docs, total] = await Promise.all([
    users()
      .find(filter, { projection: SELLER_FIELDS })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    users().countDocuments(filter),
  ]);

  return { data: docs.map(toSeller), ...pageMeta(total, page, limit) };
}

export async function getSeller(id: string) {
  return { seller: toSeller(await findSeller(id)) };
}

export async function getApplication(id: string) {
  const s = toSeller(await findSeller(id));
  return {
    application: {
      sellerId: s.id,
      applicant: {
        name: s.name,
        email: s.email,
        phone: s.phone,
        image: s.image,
      },
      businessName: s.businessName,
      businessDescription: s.businessDescription,
      nidNumber: s.nidNumber,
      address: s.address,
      documents: s.documents,
      status: s.sellerStatus,
      rejectionReason: s.rejectionReason,
      appliedAt: s.appliedAt,
    },
  };
}

/** Assumes "listing" documents store the owner in `sellerId`. */
export async function getSellerListings(id: string, query: Request["query"]) {
  await findSeller(id);
  const { page, limit, skip } = getPage(query);
  const match = ownerFilter(id, ["sellerId"]);

  const [docs, total] = await Promise.all([
    db
      .collection("listing")
      .find(match)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    db.collection("listing").countDocuments(match),
  ]);

  return {
    data: docs.map((l) => ({
      id: String(l._id),
      title: l.title ?? "Untitled listing",
      price: Number(l.price ?? 0),
      status: String(l.status ?? "active"),
      createdAt: l.createdAt ?? null,
    })),
    ...pageMeta(total, page, limit),
  };
}

/** Assumes "order" documents store the seller in `sellerId` and the amount in `total`. */
export async function getSellerSales(id: string, query: Request["query"]) {
  await findSeller(id);
  const { page, limit, skip } = getPage(query);
  const match = ownerFilter(id, ["sellerId"]);

  const [docs, total, sums] = await Promise.all([
    db
      .collection("order")
      .find(match)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    db.collection("order").countDocuments(match),
    db
      .collection("order")
      .aggregate([
        { $match: match },
        { $group: { _id: null, revenue: { $sum: "$total" } } },
      ])
      .toArray(),
  ]);

  return {
    data: docs.map((o) => ({
      id: String(o._id),
      title: o.title ?? o.listingTitle ?? "Order",
      total: Number(o.total ?? o.amount ?? 0),
      status: String(o.status ?? "pending"),
      createdAt: o.createdAt ?? null,
    })),
    revenue: Number(sums[0]?.revenue ?? 0),
    ...pageMeta(total, page, limit),
  };
}

/* -------------------------------- actions -------------------------------- */
// These only flip flags; listings, orders, reviews and transactions are never touched.

const RULES: Record<
  SellerAction,
  { from: DisplayStatus[]; set: (reason?: string) => Document }
> = {
  approve: {
    from: ["pending"],
    set: () => ({
      sellerStatus: "approved",
      role: "seller",
      rejectionReason: null,
      sellerSuspended: false,
    }),
  },
  reject: {
    from: ["pending"],
    set: (reason) => ({
      sellerStatus: "rejected",
      role: "user",
      rejectionReason: reason?.trim() || null,
    }),
  },
  suspend: { from: ["approved"], set: () => ({ sellerSuspended: true }) },
  reactivate: { from: ["suspended"], set: () => ({ sellerSuspended: false }) },
  ban: { from: ["approved", "suspended"], set: () => ({ banned: true }) },
  unban: { from: ["banned"], set: () => ({ banned: false }) },
};

export async function applySellerAction(
  id: string,
  action: SellerAction,
  reason?: string,
) {
  const doc = await findSeller(id);
  const status = getStatus(doc);
  const rule = RULES[action];

  if (!rule.from.includes(status)) {
    throw new ServiceError(
      `You can't ${action} a seller whose status is "${status}".`,
      409,
    );
  }

  await users().updateOne(
    { _id: doc._id },
    { $set: { ...rule.set(reason), updatedAt: new Date() } },
  );
  return toSeller(await findSeller(id));
}
