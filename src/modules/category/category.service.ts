
import { ObjectId, type Document } from 'mongodb';
import { db } from '../../config/db.ts';
import { ServiceError, str, toObjectId } from '../../lib/admin-helpers.ts';
import {
  type CategoryInput,
  type CategoryDocument,
  toCategory,
  slugify,
} from './category.model.ts';

const categories = () => db.collection<CategoryDocument>('category');
const listings = () => db.collection('listing');

function validateName(value: unknown): string {
  const name = str(value);

  if (!name || name.length < 2 || name.length > 80) {
    throw new ServiceError(
      'Category name must be 2-80 characters.',
      400,
    );
  }

  return name;
}

function validateDescription(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;

  if (typeof value !== 'string' || value.length > 500) {
    throw new ServiceError('Invalid description.', 400);
  }

  return value.trim();
}

function validateImage(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;

  if (typeof value !== 'string' || value.length > 2048) {
    throw new ServiceError('Invalid image.', 400);
  }

  return value.trim();
}

function activeFilter(): Document {
  return {
    $or: [
      { isActive: true },
      {
        isActive: { $exists: false },
        active: { $ne: false },
      },
    ],
  };
}

async function ensureUniqueName(name: string, excludeId?: ObjectId) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const existing = await categories().findOne({
    name: { $regex: `^${escaped}$`, $options: 'i' },
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });

  if (existing) {
    throw new ServiceError('Category already exists.', 409);
  }
}

export async function listActiveCategories() {
  const docs = await categories()
    .find(
      {
        $or: [
          { isActive: true },
          {
            isActive: { $exists: false },
            active: { $ne: false },
          },
        ],
      },
      {
        projection: {
          name: 1,
          slug: 1,
          description: 1,
          image: 1,
          isActive: 1,
          active: 1,
        },
      },
    )
    .sort({ name: 1 })
    .toArray();

  return {
    data: docs.map(toCategory),
  };
}

export async function listAllCategories() {
  const docs = await categories()
    .find({})
    .sort({ createdAt: -1 })
    .toArray();

  return { data: docs.map(toCategory) };
}

export async function createCategory(body: CategoryInput) {
  const name = validateName(body.name);

  await ensureUniqueName(name);

  const now = new Date();

  const doc: CategoryDocument = {
    _id: new ObjectId(),
    name,
    slug: slugify(name),
    description: validateDescription(body.description) ?? null,
    image: validateImage(body.image) ?? null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  await categories().insertOne(doc);

  return { category: toCategory(doc) };
}

export async function updateCategory(id: string, body: CategoryInput) {
  const categoryId = toObjectId(id);

  const current = await categories().findOne({
    _id: categoryId,
  });

  if (!current) {
    throw new ServiceError('Category not found.', 404);
  }

  const patch: Document = {};

  if (body.name !== undefined) {
    const name = validateName(body.name);

    await ensureUniqueName(name, categoryId);

    patch.name = name;
    patch.slug = slugify(name);
  }

  const description = validateDescription(body.description);
  const image = validateImage(body.image);

  if (description !== undefined) patch.description = description;
  if (image !== undefined) patch.image = image;

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      throw new ServiceError('Invalid isActive value.', 400);
    }

    patch.isActive = body.isActive;
  }

  if (!Object.keys(patch).length) {
    throw new ServiceError('No fields to update.', 400);
  }

  patch.updatedAt = new Date();

  await categories().updateOne(
    { _id: categoryId },
    {
      $set: patch,
      $unset: { active: '' },
    },
  );

  const updated = await categories().findOne({
    _id: categoryId,
  });

  return { category: toCategory(updated!) };
}

export async function activateCategory(id: string) {
  const result = await categories().updateOne(
    { _id: toObjectId(id) },
    {
      $set: {
        isActive: true,
        updatedAt: new Date(),
      },
      $unset: { active: '' },
    },
  );

  if (!result.matchedCount) {
    throw new ServiceError('Category not found.', 404);
  }

  return { id, isActive: true };
}

export async function deactivateCategory(id: string) {
  const result = await categories().updateOne(
    { _id: toObjectId(id) },
    {
      $set: {
        isActive: false,
        updatedAt: new Date(),
      },
      $unset: { active: '' },
    },
  );

  if (!result.matchedCount) {
    throw new ServiceError('Category not found.', 404);
  }

  return { id, isActive: false };
}

export async function deleteCategory(id: string) {
  const categoryId = toObjectId(id);

  const category = await categories().findOne({
    _id: categoryId,
  });

  if (!category) {
    throw new ServiceError('Category not found.', 404);
  }

  const linkedListing = await listings().findOne({
    $or: [
      { categoryId },
      { categoryId: id },
    ],
  });

  if (linkedListing) {
    throw new ServiceError(
      'This category is used by listings. Deactivate it instead.',
      409,
    );
  }

  await categories().deleteOne({
    _id: categoryId,
  });

  return { id, deleted: true };
}
