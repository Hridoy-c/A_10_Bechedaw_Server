import 'dotenv/config';
import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ObjectId, type Document } from 'mongodb';
import { db } from '../config/db.ts';
import { ServiceError } from '../lib/admin-helpers.ts';

const AUTH_URL = (process.env.AUTH_URL ?? 'http://localhost:3000').replace(/\/$/, '');

// Public keys from Better Auth. Fetched once, cached, and refreshed automatically.
const JWKS = createRemoteJWKSet(new URL(`${AUTH_URL}/api/auth/jwks`));

export type AuthenticatedUser = {
  id: string;
  role: string;
  sellerStatus?: string;
  banned: boolean;
  sellerSuspended: boolean;
};

type AuthResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; status: number; error: string };

export async function authenticate(req: Request): Promise<AuthResult> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }

  try {
    const { payload } = await jwtVerify(header.slice(7), JWKS, {
      issuer: AUTH_URL,
      audience: AUTH_URL,
    });

    const id = String(payload.id ?? payload.sub ?? '');
    if (!ObjectId.isValid(id)) {
      return { ok: false, status: 401, error: 'Authentication required.' };
    }

    const user: Document | null = await db.collection('user').findOne(
      { _id: new ObjectId(id) },
      { projection: { role: 1, banned: 1, sellerStatus: 1, sellerSuspended: 1 } },
    );

    if (!user || user.banned) {
      return { ok: false, status: 401, error: 'Authentication required.' };
    }

    return {
      ok: true,
      user: {
        id,
        role: String(user.role ?? 'user'),
        sellerStatus: typeof user.sellerStatus === 'string' ? user.sellerStatus : undefined,
        banned: Boolean(user.banned),
        sellerSuspended: Boolean(user.sellerSuspended),
      },
    };
  } catch (err) {
    console.error('JWT verify failed:', err);
    return { ok: false, status: 401, error: 'Invalid or expired token.' };
  }
}

function sendFailure(res: Response, result: Extract<AuthResult, { ok: false }>) {
  return res.status(result.status).json({ error: result.error });
}

/** Verifies the Better Auth JWT and stores the database-backed identity on res.locals. */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const result = await authenticate(req);
  if (!result.ok) return sendFailure(res, result);

  res.locals.authUser = result.user;
  next();
}

/** Approved, active sellers only. The id always comes from the verified JWT. */
export async function requireSeller(req: Request, res: Response, next: NextFunction) {
  const result = await authenticate(req);
  if (!result.ok) return sendFailure(res, result);

  if (result.user.role !== 'seller') {
    return res.status(403).json({ error: 'Seller access required.' });
  }
  if (result.user.sellerStatus !== 'approved') {
    return res.status(403).json({ error: 'Approved seller access required.' });
  }
  if (result.user.sellerSuspended) {
    return res.status(403).json({ error: 'This seller account is suspended.' });
  }

  res.locals.authUser = result.user;
  next();
}

export function getAuthenticatedUser(res: Response): AuthenticatedUser {
  const user = res.locals.authUser as AuthenticatedUser | undefined;
  if (!user) throw new ServiceError('Authentication required.', 401);
  return user;
}


/**
 * Optional login. No token or an invalid token means anonymous (continue).
 * A valid token puts the DB-backed identity on res.locals.authUser.
 * Uses the same verifier as every other route, so env vars, role and ban checks match.
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) return next();

  const result = await authenticate(req);
  if (result.ok) res.locals.authUser = result.user;
  next();
}