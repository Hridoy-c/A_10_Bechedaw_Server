import { Router } from 'express';

import { requireAuth } from '../../middleware/require-auth.ts';
import { rateLimit } from '../../middleware/rate-limit.ts';
import {
  applySellerHandler,
  sellerApplicationStatusHandler,
} from './seller-application.controller.ts';

export const sellerApplicationRouter = Router();

// Mounted at /api/seller. The applicant id comes from the JWT, never the body.
sellerApplicationRouter.use(requireAuth);
sellerApplicationRouter.post(
  '/apply',
  rateLimit({
    windowMs: 60 * 60_000,
    max: 5,
    message: 'Too many applications. Please try again later.',
  }),
  applySellerHandler,
);
sellerApplicationRouter.get('/application-status', sellerApplicationStatusHandler);
sellerApplicationRouter.get('/application', sellerApplicationStatusHandler);