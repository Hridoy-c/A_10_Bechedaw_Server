import type { NextFunction, Request, Response } from 'express';
import { authenticate } from './require-auth.ts';

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const result = await authenticate(req);
  if (!result.ok) return res.status(result.status).json({ error: result.error });

  if (result.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required.' });
  }

  res.locals.authUser = result.user;
  next();
}
