import { handle } from '../../lib/admin-helpers.ts';
import { getPublicListing, listPublicListings } from './public-listing.service.ts';

/** GET /api/public/listings */
export const listPublicListingsHandler = handle('Could not load listings.', (req) =>
  listPublicListings(req.query),
);

/** GET /api/public/listings/:id */
export const getPublicListingHandler = handle('Could not load this listing.', (req) =>
  getPublicListing(String(req.params.id)),
);