
import type { ObjectId, Document, WithId } from 'mongodb';

export interface CategoryDocument extends Document {
  _id: ObjectId;
  name: string;
  slug: string;
  description: string | null;
  image: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CategoryResponse {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  image: string | null;
  isActive: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
}




export interface CategoryInput {
  name?: string
  description?: string
  image?: string | null
  active?: boolean
}

export interface Category {
  id: string
  name: string
  slug: string
  description: string | null
  image: string | null
  active: boolean
  createdAt: Date | null
  updatedAt: Date | null
}
export function toCategory(
  doc: WithId<Document>,
): CategoryResponse {
  return {
    id: String(doc._id),
    name: String(doc.name ?? ''),
    slug: String(doc.slug ?? ''),
    description: typeof doc.description === 'string'
      ? doc.description
      : null,
    image: typeof doc.image === 'string'
      ? doc.image
      : null,
    isActive: doc.isActive !== undefined
      ? Boolean(doc.isActive)
      : doc.active !== false,
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
