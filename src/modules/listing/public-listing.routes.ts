import { Router } from 'express';
import {
  getPublicListingHandler,
  getPublicListingStatsHandler,
  listPublicListingsHandler,
  trackListingViewHandler,
} from './public-listing.controller.ts';

export const publicListingRouter = Router();

// Mounted at /api/public/listings. Public reads plus server-side view tracking.
publicListingRouter.get('/', listPublicListingsHandler);
publicListingRouter.get('/stats', getPublicListingStatsHandler);
publicListingRouter.post('/:id/view', trackListingViewHandler);
publicListingRouter.get('/:id', getPublicListingHandler);