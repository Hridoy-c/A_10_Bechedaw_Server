import type { Request } from "express";
import { ObjectId, type Document } from "mongodb";
import { db } from "../../config/db.ts";
import {
  getPage,
  oneOf,
  pageMeta,
  searchFilter,
  ServiceError,
  str,
} from "../../lib/admin-helpers.ts";
import {
  getListingReviewSummary,
  hydrateReviewAuthors,
  reviews,
} from "../review/review.service.ts";
import { hiddenSellerIds } from "../../lib/seller-visibility.ts";
import {
  listingViewFilter,
  listingViewIncrement,
  PUBLIC_LISTING_SORTS,
  publicListingMatch,
  publicListingSortSpec,
} from "./listing.query.ts";

const listings = () => db.collection("listing");
const users = () => db.collection("user");
const categories = () => db.collection("category");

const RELATED_LIMIT = 4;

const CONDITIONS = ["new", "like-new", "used", "refurbished"] as const;

function imagesOf(doc: Document): string[] {
  const images = Array.isArray(doc.images)
    ? doc.images.filter((value): value is string => typeof value === "string")
    : [];
  return images.length === 0 && typeof doc.image === "string"
    ? [doc.image]
    : images;
}

function toCard(doc: Document) {
  return {
    id: String(doc._id),
    title: String(doc.title ?? "Untitled listing"),
    description: String(doc.description ?? ""),
    price: Number(doc.price ?? 0),
    categoryId: String(doc.categoryId ?? ""),
    category: String(doc.categoryName ?? ""),
    condition: String(doc.condition ?? "used"),
    location: String(doc.location ?? ""),
    views: Number(doc.views ?? 0),
    createdAt: doc.createdAt ?? null,
    image: imagesOf(doc)[0] ?? null,
  };
}

function priceParam(value: unknown, name: string) {
  const text = str(value);
  if (text === undefined) return undefined;
  const price = Number(text);
  if (!Number.isFinite(price) || price < 0) {
    throw new ServiceError(`Invalid ${name}.`, 400);
  }
  return price;
}

/** Accepts a category slug (or id) and returns a listing filter, or null if no active category matches. */
async function categoryFilter(value: string): Promise<Document | null> {
  const active = { active: { $ne: false } };

  let doc = await categories().findOne(
    { slug: value.toLowerCase(), ...active },
    { projection: { _id: 1 } },
  );
  if (!doc && ObjectId.isValid(value)) {
    doc = await categories().findOne(
      { _id: new ObjectId(value), ...active },
      { projection: { _id: 1 } },
    );
  }

  return doc ? { categoryId: { $in: [String(doc._id), doc._id] } } : null;
}

/*
 * GET /api/public/listings
 * ?search=&category=<slug>&condition=new|like-new|used|refurbished
 * &minPrice=&maxPrice=&location=&sort=newest|oldest|price-asc|price-desc|views&page=&limit=
 * Approved listings only.
 */
export async function listPublicListings(query: Request["query"]) {
  const { page, limit, skip } = getPage(query);
  const sort = oneOf(query.sort, PUBLIC_LISTING_SORTS, "sort") ?? "newest";
  const condition = oneOf(query.condition, CONDITIONS, "condition");

  const and: Document[] = [];
  const hidden = await hiddenSellerIds();
  and.push(publicListingMatch(hidden));

  const search = searchFilter(str(query.search), [
    "title",
    "description",
    "categoryName",
    "location",
  ]);
  if (Object.keys(search).length) and.push(search);

  const location = searchFilter(str(query.location), ["location"]);
  if (Object.keys(location).length) and.push(location);

  if (condition) and.push({ condition });

  const category = str(query.category);
  if (category) {
    const match = await categoryFilter(category);
    if (!match) return { data: [], ...pageMeta(0, page, limit) };
    and.push(match);
  }

  const min = priceParam(query.minPrice, "minimum price");
  const max = priceParam(query.maxPrice, "maximum price");
  if (min !== undefined && max !== undefined && min > max) {
    throw new ServiceError(
      "Minimum price cannot be greater than maximum price.",
      400,
    );
  }
  if (min !== undefined || max !== undefined) {
    and.push({
      price: {
        ...(min !== undefined && { $gte: min }),
        ...(max !== undefined && { $lte: max }),
      },
    });
  }

  const filter: Document = { $and: and };

  const [docs, total] = await Promise.all([
    listings()
      .find(filter)
      .sort(publicListingSortSpec(sort)) // _id tie-break keeps pagination stable
      .skip(skip)
      .limit(limit)
      .toArray(),
    listings().countDocuments(filter),
  ]);

  return { data: docs.map(toCard), ...pageMeta(total, page, limit) };
}

/** Real database totals used by the browse page header. */
export async function getPublicListingStats() {
  const hidden = await hiddenSellerIds();

  const [listingCount, categoryCount] = await Promise.all([
    listings().countDocuments(publicListingMatch(hidden)),
    categories().countDocuments({ active: { $ne: false } }),
  ]);

  return {
    listings: listingCount,
    categories: categoryCount,
  };
}

/** POST /api/public/listings/:id/view — atomic server-side view increment. */
export async function trackListingView(id: string) {
  if (!ObjectId.isValid(id)) {
    throw new ServiceError("Listing not found.", 404);
  }

  const hidden = await hiddenSellerIds();
  const updated = await listings().findOneAndUpdate(
    listingViewFilter(new ObjectId(id), hidden),
    listingViewIncrement(),
    { projection: { views: 1 }, returnDocument: "after" },
  );

  if (!updated) throw new ServiceError("Listing not found.", 404);

  return { views: Number(updated.views ?? 0) };
}

/* GET /api/public/listings/:id (approved or sold) */
export async function getPublicListing(id: string) {
  if (!ObjectId.isValid(id)) throw new ServiceError("Listing not found.", 404);

  const doc = await listings().findOne({
    _id: new ObjectId(id),
    status: { $in: ["approved", "sold"] },
  });
  if (!doc) throw new ServiceError("Listing not found.", 404);

  const sellerId = String(doc.sellerId ?? "");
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

  const hidden = await hiddenSellerIds();

  const relatedDocs = doc.categoryId
    ? await listings()
        .find({
          categoryId: { $in: [String(doc.categoryId), doc.categoryId] },
          ...publicListingMatch(hidden),
          _id: { $ne: doc._id },
        })
        .sort({ createdAt: -1 })
        .limit(RELATED_LIMIT)
        .toArray()
    : [];

  const sellerIdObj = ObjectId.isValid(sellerId)
    ? new ObjectId(sellerId)
    : null;

  const [reviewDocs, reviewSummary, sellerStats] = await Promise.all([
    reviews()
      .find({ listingId: doc._id })
      .sort({ createdAt: -1, _id: -1 })
      .limit(50)
      .toArray(),
    getListingReviewSummary(doc._id),
    sellerIdObj
      ? reviews()
          .aggregate([
            { $match: { sellerId: sellerIdObj } },
            {
              $group: {
                _id: "$sellerId",
                reviewCount: { $sum: 1 },
                rating: { $avg: "$rating" },
              },
            },
          ])
          .toArray()
      : Promise.resolve([]),
  ]);

  const hydratedReviews = await hydrateReviewAuthors(reviewDocs);
  const sellerReviewMeta = sellerStats[0] as
    | { rating?: number; reviewCount?: number }
    | undefined;

  const status =
    doc.status === "sold"
      ? "sold"
      : seller?.banned || seller?.sellerSuspended
        ? "unavailable"
        : "available";

  return {
    listing: {
      ...toCard(doc),
      images: imagesOf(doc),
      status,
      seller: {
        id: sellerId,
        name: String(seller?.name ?? "Seller"),
        image: typeof seller?.image === "string" ? seller.image : null,
        rating:
          sellerReviewMeta?.reviewCount && sellerReviewMeta.reviewCount > 0
            ? Math.round(Number(sellerReviewMeta.rating ?? 0) * 10) / 10
            : null,
        reviewCount: Number(sellerReviewMeta?.reviewCount ?? 0),
        verified: seller?.sellerStatus === "approved",
        memberSince: seller?.createdAt ?? doc.createdAt ?? null,
      },
      reviews: hydratedReviews,
      reviewSummary,
    },
    related: relatedDocs.map(toCard),
  };
}
