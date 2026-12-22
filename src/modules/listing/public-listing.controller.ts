import { handle } from '../../lib/admin-helpers.ts';
import {
  getPublicListing,
  getPublicListingStats,
  listPublicListings,
  trackListingView,
} from './public-listing.service.ts';

/** GET /api/public/listings */
export const listPublicListingsHandler = handle('Could not load listings.', (req) =>
  listPublicListings(req.query),
);

/** GET /api/public/listings/:id */
export const getPublicListingHandler = handle('Could not load this listing.', (req) =>
  getPublicListing(String(req.params.id)),
);

/** GET /api/public/listings/stats */
export const getPublicListingStatsHandler = handle('Could not load listing statistics.', () =>
  getPublicListingStats(),
);

/** POST /api/public/listings/:id/view */
export const trackListingViewHandler = handle('Could not record listing view.', (req) =>
  trackListingView(String(req.params.id)),
);