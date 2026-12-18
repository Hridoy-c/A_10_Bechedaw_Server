import { ObjectId, type Document, type WithId } from 'mongodb'
import { db } from '../../config/db.ts'
import { ServiceError, str, toObjectId } from '../../lib/admin-helpers.ts'
import type { CategoryInput } from './category.model.ts'

const categories = () => db.collection('category')
const listings = () => db.collection('listing')

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function toCategory(doc: WithId<Document>) {
  return {
    id: String(doc._id),
    name: String(doc.name ?? ''),
    slug: String(doc.slug ?? ''),
    description: typeof doc.description === 'string' ? doc.description : null,
    image: typeof doc.image === 'string' ? doc.image : null,
    active: doc.active !== false,
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  }
}

async function createUniqueSlug(name: string, excludeId?: ObjectId) {
  const base = slugify(name)
  let slug = base
  let count = 1

  while (
    await categories().findOne({
      slug,
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    })
  ) {
    slug = `${base}-${count++}`
  }

  return slug
}

/* ----------------------------- READ ----------------------------- */

export async function listActiveCategories() {
  const docs = await categories()
    .find({ active: { $ne: false } })
    .sort({ name: 1 })
    .toArray()

  return { data: docs.map(toCategory) }
}

export async function listAllCategories() {
  const docs = await categories()
    .find({})
    .sort({ createdAt: -1 })
    .toArray()

  return { data: docs.map(toCategory) }
}

/* ----------------------------- CREATE ----------------------------- */

export async function createCategory(input: CategoryInput) {
  const name = str(input.name)

  if (!name) {
    throw new ServiceError('Category name is required.', 400)
  }

  if (name.length > 60) {
    throw new ServiceError('Category name cannot exceed 60 characters.', 400)
  }

  const exists = await categories().findOne({
    name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
  })

  if (exists) {
    throw new ServiceError('This category already exists.', 409)
  }

  const now = new Date()

  const category = {
    name,
    slug: await createUniqueSlug(name),
    description: str(input.description) ?? '',
    image: str(input.image) ?? null,
    active: input.active !== false,
    createdAt: now,
    updatedAt: now,
  }

  const result = await categories().insertOne(category)

  return {
    category: {
      id: String(result.insertedId),
      ...category,
    },
  }
}

/* ----------------------------- UPDATE ----------------------------- */

export async function updateCategory(id: string, input: CategoryInput) {
  const _id = toObjectId(id)

  const existing = await categories().findOne({ _id })

  if (!existing) {
    throw new ServiceError('Category not found.', 404)
  }

  const patch: Document = {
    updatedAt: new Date(),
  }

  if (input.name !== undefined) {
    const name = str(input.name)

    if (!name) {
      throw new ServiceError('Category name is required.', 400)
    }

    if (name.length > 60) {
      throw new ServiceError('Category name cannot exceed 60 characters.', 400)
    }

    const duplicate = await categories().findOne({
      _id: { $ne: _id },
      name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
    })

    if (duplicate) {
      throw new ServiceError('This category already exists.', 409)
    }

    patch.name = name
    patch.slug = await createUniqueSlug(name, _id)
  }

  if (input.description !== undefined) {
    patch.description = str(input.description) ?? ''
  }

  if (input.image !== undefined) {
    patch.image = str(input.image) ?? null
  }

  if (input.active !== undefined) {
    patch.active = Boolean(input.active)
  }

  await categories().updateOne({ _id }, { $set: patch })

  const updated = await categories().findOne({ _id })

  return { category: toCategory(updated!) }
}

/* ----------------------------- ACTIVATE ----------------------------- */

export async function activateCategory(id: string) {
  const _id = toObjectId(id)

  const result = await categories().updateOne(
    { _id },
    { $set: { active: true, updatedAt: new Date() } },
  )

  if (!result.matchedCount) {
    throw new ServiceError('Category not found.', 404)
  }

  return { id, active: true }
}

/* ----------------------------- DEACTIVATE ----------------------------- */

export async function deactivateCategory(id: string) {
  const _id = toObjectId(id)

  const result = await categories().updateOne(
    { _id },
    { $set: { active: false, updatedAt: new Date() } },
  )

  if (!result.matchedCount) {
    throw new ServiceError('Category not found.', 404)
  }

  return { id, active: false }
}

/* ----------------------------- DELETE ----------------------------- */

export async function deleteCategory(id: string) {
  const _id = toObjectId(id)

  const category = await categories().findOne({ _id })

  if (!category) {
    throw new ServiceError('Category not found.', 404)
  }

  // Listing service stores categoryId as a string.
  const linkedListing = await listings().findOne({
    categoryId: id,
  })

  if (linkedListing) {
    throw new ServiceError(
      'This category is being used by listings. Deactivate it instead.',
      409,
    )
  }

  await categories().deleteOne({ _id })

  return { id, deleted: true }
}