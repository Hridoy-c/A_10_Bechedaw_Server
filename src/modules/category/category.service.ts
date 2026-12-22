import type { Request } from 'express';
import type { Document, WithId } from 'mongodb';
import { ObjectId } from 'mongodb';
import { db } from '../../config/db.ts';
import {
  getPage,
  pageMeta,
  searchFilter,
  ServiceError,
  str,
  toObjectId,
} from '../../lib/admin-helpers.ts';
import { normalizeImage } from '../../lib/image-upload.ts';
import { hiddenSellerIds } from '../../lib/seller-visibility.ts';
import {
  categoryListingCountMap,
  categoryListingCountsPipeline,
} from '../listing/listing.query.ts';

const categories = () => db.collection('category');
const listings = () => db.collection('listing');

function slugify(value: string) {
  return value.toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function toCategory(doc: WithId<Document>, listingCount = 0) {
  return {
    id: String(doc._id),
    name: String(doc.name ?? ''),
    slug: String(doc.slug ?? ''),
    description: String(doc.description ?? ''),
    image: typeof doc.image === 'string' ? doc.image : '',
    isActive: doc.active !== false,
    listingCount,
    createdAt: doc.createdAt ?? null,
  };
}


export async function listActiveCategories() {
  const hidden = await hiddenSellerIds();

  const [docs, countRows] = await Promise.all([
    categories()
      .find(
        { active: { $ne: false } },
        {
          projection: {
            name: 1,
            slug: 1,
            description: 1,
            image: 1,
          },
        },
      )
      .sort({ name: 1 })
      .toArray(),
    listings().aggregate(categoryListingCountsPipeline(hidden)).toArray(),
  ]);

  const countByCategory = categoryListingCountMap(countRows);

  return {
    data: docs.map(doc => ({
      id: String(doc._id),
      name: String(doc.name ?? ''),
      slug: String(doc.slug ?? ''),
      description:
        typeof doc.description === 'string'
          ? doc.description
          : null,
      image:
        typeof doc.image === 'string'
          ? doc.image
          : null,
      listingCount: countByCategory.get(String(doc._id)) ?? 0,
    })),
  };
}

async function getListingCount(id: ObjectId) {
  return listings().countDocuments({
    categoryId: { $in: [String(id), id] },
  });
}

function validateName(value: unknown) {
  const name = str(value);

  if (!name || name.length < 2 || name.length > 80) {
    throw new ServiceError('Category name must be 2–80 characters.', 400);
  }

  return name;
}

function validateDescription(value: unknown) {
  const description = typeof value === 'string' ? value.trim() : '';

  if (description.length > 500) {
    throw new ServiceError('Description cannot exceed 500 characters.', 400);
  }

  return description;
}

async function findCategory(id: string) {
  const category = await categories().findOne({ _id: toObjectId(id) });

  if (!category) {
    throw new ServiceError('Category not found.', 404);
  }

  return category;
}

/* GET /api/admin/categories */
export async function listCategories(query: Request['query']) {
  const { page, limit, skip } = getPage(query);

  const search = searchFilter(str(query.search), ['name', 'description']);

  const filter: Document = { ...search };

  if (query.status === 'active') {
    filter.active = { $ne: false };
  } else if (query.status === 'inactive') {
    filter.active = false;
  }

  const [docs, total] = await Promise.all([
    categories()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    categories().countDocuments(filter),
  ]);

  const data = await Promise.all(
    docs.map(async doc => toCategory(doc, await getListingCount(doc._id))),
  );

  return { data, ...pageMeta(total, page, limit) };
}

/* POST /api/admin/categories */
export async function createCategory(body: Record<string, unknown>) {
  const name = validateName(body.name);
  const description = validateDescription(body.description);

  const existing = await categories().findOne({
    name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
  });

  if (existing) {
    throw new ServiceError('This category already exists.', 409);
  }

  const image = await normalizeImage(body.image ?? null, slugify(name));
  const now = new Date();

  const doc = {
    _id: new ObjectId(),
    name,
    slug: slugify(name),
    description,
    image,
    active: true,
    createdAt: now,
    updatedAt: now,
  };

  await categories().insertOne(doc);

  return { category: toCategory(doc as WithId<Document>) };
}

/* PATCH /api/admin/categories/:id */
export async function updateCategory(
  id: string,
  body: Record<string, unknown>,
) {
  const current = await findCategory(id);
  const patch: Document = {};

  if (body.name !== undefined) {
    const name = validateName(body.name);

    const duplicate = await categories().findOne({
      _id: { $ne: current._id },
      name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
    });

    if (duplicate) {
      throw new ServiceError('This category name already exists.', 409);
    }

    patch.name = name;
    patch.slug = slugify(name);
  }

  if (body.description !== undefined) {
    patch.description = validateDescription(body.description);
  }

  if (body.image !== undefined) {
    patch.image = await normalizeImage(
      body.image,
      slugify(String(patch.name ?? current.name)),
    );
  }

  if (Object.keys(patch).length === 0) {
    throw new ServiceError('No category fields provided.', 400);
  }

  patch.updatedAt = new Date();

  await categories().updateOne(
    { _id: current._id },
    { $set: patch },
  );

  const updated = await findCategory(id);

  return {
    category: toCategory(
      updated as WithId<Document>,
      await getListingCount(updated._id),
    ),
  };
}

/* PATCH /api/admin/categories/:id/activate */
export async function setCategoryActive(id: string, active: boolean) {
  const current = await findCategory(id);

  if (active && current.active !== false) {
    throw new ServiceError('Category is already active.', 409);
  }

  if (!active && current.active === false) {
    throw new ServiceError('Category is already inactive.', 409);
  }

  await categories().updateOne(
    { _id: current._id },
    { $set: { active, updatedAt: new Date() } },
  );

  return { id, isActive: active };
}

/* DELETE /api/admin/categories/:id */
export async function deleteCategory(id: string) {
  const current = await findCategory(id);
  const count = await getListingCount(current._id);

  if (count > 0) {
    throw new ServiceError(
      `Cannot delete this category. ${count} listing(s) are using it.`,
      409,
    );
  }

  await categories().deleteOne({ _id: current._id });

  return { id, deleted: true };
}