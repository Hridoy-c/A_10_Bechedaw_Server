import type { Request } from "express";
import type { ClientSession, Document, WithId } from "mongodb";
import { db, withConsistentWrites } from "../../config/db.ts";
import {
  getPage, oneOf, ownerFilter, pageMeta, searchFilter, ServiceError, str, toObjectId,
} from "../../lib/admin-helpers.ts";
import {
  applicationPatchForAction,
  loadAdminApplication,
  sellerApplications,
  updateApplicationAfterAction,
} from "./seller-application.service.ts";
import { notifySellerApplicationAction } from "../notification/notification.events.ts";

export type SellerAction =
  | "approve"
  | "reject"
  | "suspend"
  | "reactivate"
  | "unsuspend"
  | "ban"
  | "unban"
  | "reconsider";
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

function dateRangeFilter(query: Request["query"]): Document {
  const from = str(query.joinedFrom);
  const to = str(query.joinedTo);
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const range: Document = {};

  if (from) {
    if (!datePattern.test(from) || Number.isNaN(Date.parse(`${from}T00:00:00.000Z`))) {
      throw new ServiceError('"joinedFrom" must be a YYYY-MM-DD date.', 400);
    }
    range.$gte = new Date(`${from}T00:00:00.000Z`);
  }

  if (to) {
    if (!datePattern.test(to) || Number.isNaN(Date.parse(`${to}T00:00:00.000Z`))) {
      throw new ServiceError('"joinedTo" must be a YYYY-MM-DD date.', 400);
    }
    range.$lte = new Date(`${to}T23:59:59.999Z`);
  }

  if (from && to && Date.parse(`${from}T00:00:00.000Z`) > Date.parse(`${to}T00:00:00.000Z`)) {
    throw new ServiceError('"joinedFrom" must be before "joinedTo".', 400);
  }

  return Object.keys(range).length ? { createdAt: range } : {};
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

function safeApplicationDocuments(application: WithId<Document> | null) {
  const raw = application?.nidOrDocument ?? application?.documents;
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const document = item as Record<string, unknown>;
    return [
      {
        name: typeof document.name === "string" ? document.name : "Verification document",
        format: typeof document.format === "string" ? document.format : null,
        bytes: Number(document.bytes ?? 0),
        uploadedAt: document.uploadedAt ?? null,
      },
    ];
  });
}

function toSeller(doc: WithId<Document>, application: WithId<Document> | null = null) {
  const documents = application
    ? safeApplicationDocuments(application)
    : Array.isArray(doc.documents)
      ? doc.documents
      : doc.documentUrl
        ? [doc.documentUrl]
        : [];

  return {
    id: String(doc._id),
    name: doc.name ?? "",
    email: doc.email ?? "",
    image: doc.image ?? null,
    phone: doc.phone ?? null,
    address: application?.address ?? doc.address ?? null,
    businessName: application?.businessName ?? doc.businessName ?? null,
    businessDescription:
      application?.businessDescription ?? doc.businessDescription ?? null,
    nidNumber: application?.nidNumber ?? doc.nidNumber ?? null,
    documents,
    sellerStatus: doc.sellerStatus as "pending" | "approved" | "rejected",
    banned: Boolean(doc.banned),
    suspended: Boolean(doc.sellerSuspended),
    rejectionReason: application?.rejectionReason ?? doc.rejectionReason ?? null,
    appliedAt:
      application?.createdAt ?? doc.sellerAppliedAt ?? doc.createdAt ?? null,
    createdAt: application?.createdAt ?? doc.createdAt ?? null,
  };
}

async function sellerWithApplication(doc: WithId<Document> | undefined) {
  if (!doc) return null;
  const application = await sellerApplications().findOne({
    userId: String(doc._id),
  });
  return toSeller(doc, application);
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

/** ?search=(name|email|business)&status=pending|approved|rejected|suspended|banned&joinedFrom=&joinedTo=&page=&limit= */
export async function listSellers(query: Request["query"]) {
  const { page, limit, skip } = getPage(query);
  const status = oneOf(query.status, STATUS_FILTERS, "status");

  const filter: Document = {
    ...BASE,
    ...statusFilter(status),
    ...dateRangeFilter(query),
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

  const data = await Promise.all(docs.map(sellerWithApplication));
  return {
    data: data.filter((seller) => seller !== null),
    ...pageMeta(total, page, limit),
  };
}

/** Dashboard totals are loaded server-side, independent of the current page/filter. */
export async function getSellerStats() {
  const [total, ...statusCounts] = await Promise.all([
    users().countDocuments(BASE),
    ...STATUS_FILTERS.map((status) =>
      users().countDocuments({ ...BASE, ...statusFilter(status) }),
    ),
  ]);

  return {
    total,
    pending: statusCounts[0],
    approved: statusCounts[1],
    rejected: statusCounts[2],
    suspended: statusCounts[3],
    banned: statusCounts[4],
  };
}

export async function getSeller(id: string) {
  return { seller: await sellerWithApplication(await findSeller(id)) };
}

export async function getApplication(id: string) {
  const seller = await findSeller(id);
  return { application: await loadAdminApplication(String(seller._id)) };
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
  unsuspend: { from: ["suspended"], set: () => ({ sellerSuspended: false }) },
  ban: { from: ["approved", "suspended"], set: () => ({ banned: true }) },
  unban: { from: ["banned"], set: () => ({ banned: false }) },
  reconsider: {
    from: ["rejected"],
    set: () => ({
      sellerStatus: "pending",
      role: "seller",
      rejectionReason: null,
      sellerSuspended: false,
    }),
  },
};

async function restoreUser(
  doc: WithId<Document>,
  patch: Document,
  session?: ClientSession,
) {
  const restore: Document = { updatedAt: doc.updatedAt ?? null };
  for (const key of Object.keys(patch)) restore[key] = doc[key] ?? null;
  await users().updateOne({ _id: doc._id }, { $set: restore }, { session });
}

async function restoreApplication(
  previous: WithId<Document> | null,
  userId: string,
  session?: ClientSession,
) {
  if (previous) {
    const { _id, ...fields } = previous;
    await sellerApplications().replaceOne({ _id }, fields, { session });
  } else {
    await sellerApplications().deleteOne({ userId }, { session });
  }
}

export async function applySellerAction(
  id: string,
  action: SellerAction,
  adminId: string,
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

  const userPatch = { ...rule.set(reason), updatedAt: new Date() };
  const applicationPatch = applicationPatchForAction(action, adminId, reason);
  const previousApplication = await sellerApplications().findOne({
    userId: String(doc._id),
  });

  try {
    await withConsistentWrites(async (session) => {
      await users().updateOne({ _id: doc._id }, { $set: userPatch }, { session });
      await updateApplicationAfterAction(doc._id, applicationPatch, session);
    });
  } catch (error) {
    // Standalone fallback: undo both writes if the second one fails.
    await restoreUser(doc, userPatch);
    await restoreApplication(previousApplication, String(doc._id));
    throw error;
  }

  if (
    action === "approve" ||
    action === "reject" ||
    action === "suspend" ||
    action === "reactivate" ||
    action === "unsuspend" ||
    action === "reconsider"
  ) {
    await notifySellerApplicationAction(String(doc._id), action, reason);
  }

  return sellerWithApplication(await findSeller(id));
}
