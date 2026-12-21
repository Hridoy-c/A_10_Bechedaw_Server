import type { NextFunction, Request, Response } from 'express';

type Options = {
  windowMs: number;
  max: number;
  message?: string;
};

/**
 * In-memory limiter, one store per limiter instance (keyed by client IP).
 * Fine for a single server. On serverless or several instances, swap the Map
 * for Redis/Upstash. Set TRUST_PROXY=1 behind a proxy, otherwise every
 * visitor shares one IP.
 */
export function rateLimit({ windowMs, max, message }: Options) {
  const hits = new Map<string, { count: number; reset: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();

    if (hits.size > 5000) {
      for (const [key, value] of hits) if (value.reset < now) hits.delete(key);
    }

    const key = req.ip ?? 'unknown';
    const entry = hits.get(key);

    if (!entry || entry.reset < now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return next();
    }

    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      return res
        .status(429)
        .json({ error: message ?? 'Too many requests. Please try again later.' });
    }

    next();
  };
}