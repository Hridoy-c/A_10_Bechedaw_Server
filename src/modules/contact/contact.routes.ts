import { Router } from 'express';
import { rateLimit } from '../../middleware/rate-limit.ts';
import { createContactHandler } from './contact.controller.ts';

// Mounted at /api/public/contact. Open to everyone, rate limited.
export const contactRouter = Router();
contactRouter.post(
  '/',
  rateLimit({
    windowMs: 15 * 60_000,
    max: 5,
    message: 'You have sent too many messages. Please try again later.',
  }),
  createContactHandler,
);