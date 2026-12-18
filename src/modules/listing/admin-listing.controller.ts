import { handle } from '../../lib/admin-helpers.ts';
import {
  deleteAdminListing,
  listAdminListings,
  updateAdminListing,
} from './admin-listing.service.ts';

const id = (req: { params: { id?: string | string[] } }) =>
  String(req.params.id);

const body = (req: { body?: unknown }): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as Record<string, unknown>
    : {};

export const listAdminListingsHandler = handle(
  'Could not load listings.',
  req => listAdminListings(req.query),
);

export const updateAdminListingHandler = handle(
  'Could not update listing.',
  req => updateAdminListing(id(req), body(req)),
);

export const deleteAdminListingHandler = handle(
  'Could not delete listing.',
  req => deleteAdminListing(id(req)),
);