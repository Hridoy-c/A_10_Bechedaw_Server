import { Router } from 'express';
import { requireSeller } from '../../middleware/require-auth.ts';
import {
  createListingHandler,
  deleteListingHandler,
  getListingHandler,
  listMyListingsHandler,
  updateListingHandler,
} from './listing.controller.ts';

export const listingRouter = Router();

// Every listing endpoint requires an approved, active seller and uses the JWT user id.
listingRouter.use(requireSeller);

listingRouter.get('/my-listings', listMyListingsHandler);
listingRouter.get('/:id', getListingHandler);
listingRouter.post('/', createListingHandler);
listingRouter.patch('/:id', updateListingHandler);
listingRouter.delete('/:id', deleteListingHandler);
