import type { Request } from "express";
import type { Document, WithId } from "mongodb";
import { db } from "../../config/db.ts";
import {
  getPage,
  oneOf,
  ownerFilter,
  pageMeta,
  searchFilter,
  ServiceError,
  str,
  toObjectId,
} from "../../lib/admin-helpers.ts";
import { normalizeImage } from "../../lib/image-upload.ts";

const ROLES = ["user", "seller", "admin"] as const;
const STATUSES = ["active", "banned"] as const;

const users = () => db.collection("user");

// Safe fields only: never passwords, tokens or sessions.
const USER_FIELDS = {
  name: 1,
  email: 1,
  image: 1,
  phone: 1,
  address: 1,
  city: 1,
  businessName: 1,
  businessDescription: 1,
  emailVerified: 1,
  role: 1,
  sellerStatus: 1,
  banned: 1,
  createdAt: 1,
  updatedAt: 1,
};

function toUser(doc: WithId<Document>) {
  return {
    id: String(doc._id),
    name: doc.name ?? "",
    email: doc.email ?? "",
    image: doc.image ?? null,
    phone: doc.phone ?? null,
    address: doc.address ?? null,
    city: doc.city ?? null,
    businessName: doc.businessName ?? null,
    businessDescription: doc.businessDescription ?? null,
    emailVerified: doc.emailVerified ?? false,
    role: doc.role ?? "user",
    sellerStatus: doc.sellerStatus ?? "none",
    banned: Boolean(doc.banned),
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

async function findUser(id: string) {
  const doc = await users().findOne(
    { _id: toObjectId(id) },
    { projection: USER_FIELDS },
  );
  if (!doc) throw new ServiceError("User not found.", 404);
  return doc;
}

/* --------------------------------- reads --------------------------------- */

/** ?search=&role=user|seller|admin&status=active|banned&page=&limit= */
export async function listUsers(query: Request["query"]) {
  const { page, limit, skip } = getPage(query);
  const role = oneOf(query.role, ROLES, "role");
  const status = oneOf(query.status, STATUSES, "status");

  const filter: Document = searchFilter(str(query.search), [
    "name",
    "email",
    "businessName",
  ]);
  if (role) filter.role = role === "user" ? { $in: ["user", null] } : role; // null also matches a missing role
  if (status) filter.banned = status === "banned" ? true : { $ne: true };

  const [docs, total] = await Promise.all([
    users()
      .find(filter, { projection: USER_FIELDS })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    users().countDocuments(filter),
  ]);

  return { data: docs.map(toUser), ...pageMeta(total, page, limit) };
}

export async function getUser(id: string) {
  return { user: toUser(await findUser(id)) };
}

/**
 * GET /api/admin/users/:id/orders
 * Returns orders purchased by the selected user.
 */
export async function getUserOrders(
  id: string,
  query: Request["query"],
) {
  await findUser(id);

  const { page, limit, skip } = getPage(query);

  // Current orders use buyerId.
  // userId is retained for compatibility with older records.
  const match = ownerFilter(id, ["buyerId", "userId"]);

  const [docs, total] = await Promise.all([
    db
      .collection("order")
      .find(match)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),

    db.collection("order").countDocuments(match),
  ]);

  return {
    data: docs.map((order) => ({
      id: String(order._id),
      title: String(order.title ?? "Order"),
      total: Number(order.total ?? 0),
      status: String(order.status ?? "pending"),
      createdAt: order.createdAt ?? null,
    })),
    ...pageMeta(total, page, limit),
  };
}
/* ----------------------------- current profile ----------------------------- */

function optionalProfileText(value: unknown, name: string, max: number) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;

  const text = str(value);
  if (!text) return null;
  if (text.length > max) {
    throw new ServiceError(`"${name}" must be at most ${max} characters.`, 400);
  }
  return text;
}

export async function getMe(userId: string) {
  return { user: toUser(await findUser(userId)) };
}

/** Only whitelisted profile fields are accepted; role, sellerStatus and email are ignored. */
export async function updateMe(userId: string, body: Record<string, unknown>) {
  await findUser(userId);
  const patch: Document = {};

  if (body.name !== undefined) {
    const name = str(body.name);
    if (!name) throw new ServiceError("Name is required.", 400);
    if (name.length > 80)
      throw new ServiceError("Name must be at most 80 characters.", 400);
    patch.name = name;
  }

  if (body.image !== undefined) {
    patch.image = await normalizeImage(body.image, "profile-image");
  }

  const phone = optionalProfileText(body.phone, "phone", 30);
  if (phone !== undefined) patch.phone = phone;

  const address = optionalProfileText(body.address, "address", 200);
  if (address !== undefined) patch.address = address;

  const city = optionalProfileText(body.city, "city", 80);
  if (city !== undefined) patch.city = city;

  const businessName = optionalProfileText(
    body.businessName,
    "business name",
    120,
  );
  if (businessName !== undefined) patch.businessName = businessName;

  const businessDescription = optionalProfileText(
    body.businessDescription,
    "business description",
    1000,
  );
  if (businessDescription !== undefined)
    patch.businessDescription = businessDescription;

  if (Object.keys(patch).length === 0) {
    throw new ServiceError("No profile fields were provided.", 400);
  }

  await users().updateOne(
    { _id: toObjectId(userId) },
    { $set: { ...patch, updatedAt: new Date() } },
  );

  return getMe(userId);
}

/* -------------------------------- actions -------------------------------- */
// These only flip flags, so orders, reviews and transactions are never touched.

async function update(doc: WithId<Document>, patch: Document) {
  await users().updateOne(
    { _id: doc._id },
    { $set: { ...patch, updatedAt: new Date() } },
  );
  return { user: toUser(await findUser(String(doc._id))) };
}

export async function banUser(id: string) {
  const doc = await findUser(id);
  if (doc.role === "admin")
    throw new ServiceError("Admins can't be banned.", 403);
  if (doc.banned) throw new ServiceError("This user is already banned.", 409);
  return update(doc, { banned: true });
}

export async function unbanUser(id: string) {
  const doc = await findUser(id);
  if (!doc.banned) throw new ServiceError("This user is not banned.", 409);
  return update(doc, { banned: false });
}

export async function promoteUser(id: string) {
  const doc = await findUser(id);
  if (doc.banned)
    throw new ServiceError("Unban this user before promoting them.", 409);
  if ((doc.role ?? "user") !== "user")
    throw new ServiceError(
      "Only regular users can be promoted to seller.",
      409,
    );
  // An admin promotion counts as approved; applications are still reviewed under /sellers.
  return update(doc, { role: "seller", sellerStatus: "approved" });
}
