import { Router } from 'express';
import {
  deleteAdminListingHandler,
  listAdminListingsHandler,
  updateAdminListingHandler,
} from './admin-listing.controller.ts';

export const adminListingRouter = Router();

adminListingRouter.get('/', listAdminListingsHandler);
adminListingRouter.patch('/:id', updateAdminListingHandler);
adminListingRouter.delete('/:id', deleteAdminListingHandler);