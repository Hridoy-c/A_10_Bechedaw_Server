import type { Request, Response } from 'express';
import { ObjectId } from 'mongodb';

/** Throw this from a service to send a specific HTTP status + message. */
export class ServiceError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof ServiceError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error(fallback, error);
  return res.status(500).json({ error: fallback });
}

/** Wraps a service call: 200 + JSON on success, proper error response on failure. */
export function handle(
  fallback: string,
  fn: (req: Request, res: Response) => Promise<unknown>,
) {
  return async (req: Request, res: Response) => {
    try {
      res.status(200).json(await fn(req, res));
    } catch (error) {
      fail(res, error, fallback);
    }
  };
}

/* ------------------------------- validation ------------------------------- */

export function toObjectId(id: string) {
  if (!ObjectId.isValid(id)) throw new ServiceError('Invalid id.', 400);
  return new ObjectId(id);
}

/** A trimmed non-empty string, or undefined. */
export const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** Returns the value if it is one of `allowed`, undefined if missing, otherwise a 400. */
export function oneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T | undefined {
  const v = str(value);
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new ServiceError(`Invalid ${name}. Use one of: ${allowed.join(', ')}.`, 400);
  }
  return v as T;
}

/* ------------------------- pagination, search, match ------------------------- */

export function getPage(query: Request['query']) {
  const page = Math.max(1, Number.parseInt(str(query.page) ?? '1', 10) || 1);
  const limit = Math.min(500, Math.max(1, Number.parseInt(str(query.limit) ?? '10', 10) || 10));
  return { page, limit, skip: (page - 1) * limit };
}

export const pageMeta = (total: number, page: number, limit: number) => ({
  page,
  limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / limit)),
});

/** Case-insensitive "contains" search across fields (user input is regex-escaped). */
export function searchFilter(search: string | undefined, fields: string[]) {
  if (!search) return {};
  const regex = new RegExp(search.slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  return { $or: fields.map((field) => ({ [field]: regex })) };
}

/** Matches documents whose id field is stored as either a string or an ObjectId. */
export function ownerFilter(id: string, fields: string[]) {
  const oid = toObjectId(id);
  return { $or: fields.map((field) => ({ [field]: { $in: [id, oid] } })) };
}
