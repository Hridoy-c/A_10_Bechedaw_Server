import 'dotenv/config';
import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ObjectId, type Document } from 'mongodb';
import { db } from '../config/db.ts';

const AUTH_URL = (process.env.AUTH_URL ?? 'http://localhost:3000').replace(/\/$/, '');

// Public keys from Better Auth. Fetched once, cached, and refreshed automatically.
const JWKS = createRemoteJWKSet(new URL(`${AUTH_URL}/api/auth/jwks`));

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  let user: Document | null = null;
  try {
    const { payload } = await jwtVerify(header.slice(7), JWKS, {
      issuer: AUTH_URL,
      audience: AUTH_URL,
    });

    const id = String(payload.id ?? payload.sub ?? '');
    if (ObjectId.isValid(id)) {
      user = await db
        .collection('user')
        .findOne({ _id: new ObjectId(id) }, { projection: { role: 1, banned: 1 } });
    }
  } catch (err) {
    console.error('JWT verify failed:', err);
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }

  if (!user || user.banned) return res.status(401).json({ error: 'Authentication required.' });
  if (user.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });

  next();
}