import { Router } from 'express';
import { requireAuth } from '../../middleware/require-auth.ts';
import {
  addToWishlistHandler,
  listWishlistHandler,
  removeFromWishlistHandler,
} from './wishlist.controller.ts';

export const wishlistRouter = Router();

// Mounted at /api/wishlist. Every endpoint needs a valid JWT.
wishlistRouter.use(requireAuth);

wishlistRouter.get('/', listWishlistHandler);
wishlistRouter.post('/:listingId', addToWishlistHandler);
wishlistRouter.delete('/:listingId', removeFromWishlistHandler);