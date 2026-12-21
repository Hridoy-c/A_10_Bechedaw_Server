import { Router } from 'express';
import { optionalAuth } from '../../middleware/require-auth.ts';
import { rateLimit } from '../../middleware/rate-limit.ts';
import { chatHandler } from './ai.controller.ts';

// Mounted at /api/ai. Public: signed-in users get order help via optional auth.
export const aiRouter = Router();

aiRouter.post(
  '/chat',
  rateLimit({
    windowMs: 5 * 60_000,
    max: 20,
    message: 'You are sending messages too quickly. Please wait a moment.',
  }),
  optionalAuth,
  chatHandler,
);