import { Router } from 'express';
import { getPublicListingHandler, listPublicListingsHandler } from './public-listing.controller.ts';

export const publicListingRouter = Router();

// Mounted at /api/public/listings. Read-only and open to everyone.
publicListingRouter.get('/', listPublicListingsHandler);
publicListingRouter.get('/:id', getPublicListingHandler);