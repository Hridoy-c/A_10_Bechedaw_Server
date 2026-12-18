import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import type { ListingInput } from './listing.types.ts';
import {
  createListing,
  deleteListing,
  getListing,
  listMyListings,
  updateListing,
} from './listing.service.ts';

const id = (req: { params: { id?: string | string[] } }) => String(req.params.id);
const body = (req: { body?: unknown }) =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? (req.body as ListingInput)
    : {};

/** GET /api/listings/my-listings */
export const listMyListingsHandler = handle('Could not load listings.', (req, res) =>
  listMyListings(getAuthenticatedUser(res).id, req.query),
);

/** GET /api/listings/:id */
export const getListingHandler = handle('Could not load this listing.', (req, res) =>
  getListing(getAuthenticatedUser(res).id, id(req)),
);

/** POST /api/listings */
export const createListingHandler = handle('Could not create this listing.', (req, res) =>
  createListing(getAuthenticatedUser(res).id, body(req)),
);

/** PATCH /api/listings/:id */
export const updateListingHandler = handle('Could not update this listing.', (req, res) =>
  updateListing(getAuthenticatedUser(res).id, id(req), body(req)),
);

/** DELETE /api/listings/:id */
export const deleteListingHandler = handle('Could not delete this listing.', (req, res) =>
  deleteListing(getAuthenticatedUser(res).id, id(req)),
);
