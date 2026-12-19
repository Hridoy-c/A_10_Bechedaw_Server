import type { Request, Response } from 'express';
import { handle, ServiceError } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import { addToWishlist, listWishlist, removeFromWishlist } from './wishlist.service.ts';

const listingId = (req: Request) => String(req.params.listingId);

/** The id always comes from the verified JWT. Buyers and sellers only; admins have no wishlist. */
function wishlistUserId(res: Response) {
  const user = getAuthenticatedUser(res);
  if (user.role === 'admin') throw new ServiceError('Admins do not have a wishlist.', 403);
  return user.id;
}

/** GET /api/wishlist */
export const listWishlistHandler = handle('Could not load your wishlist.', (_req, res) =>
  listWishlist(wishlistUserId(res)),
);

/** POST /api/wishlist/:listingId */
export const addToWishlistHandler = handle('Could not add to your wishlist.', (req, res) =>
  addToWishlist(wishlistUserId(res), listingId(req)),
);

/** DELETE /api/wishlist/:listingId */
export const removeFromWishlistHandler = handle('Could not remove from your wishlist.', (req, res) =>
  removeFromWishlist(wishlistUserId(res), listingId(req)),
);