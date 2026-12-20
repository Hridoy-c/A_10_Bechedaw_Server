import { Router } from 'express';
import { requireAuth, requireSeller } from '../../middleware/require-auth.ts';
import {
  createReviewHandler,
  deleteAdminReviewHandler,
  deleteReviewHandler,
  listAdminReviewsHandler,
  listListingReviewsHandler,
  listMyReviewsHandler,
  listSellerReviewsHandler,
  updateReviewHandler,
} from './review.controller.ts';

export const reviewRouter = Router();

// Mounted at /api/reviews
reviewRouter.get('/listing/:listingId', listListingReviewsHandler);
reviewRouter.get('/my', requireAuth, listMyReviewsHandler);
reviewRouter.get('/seller', requireSeller, listSellerReviewsHandler);
reviewRouter.post('/', requireAuth, createReviewHandler);
reviewRouter.patch('/:id', requireAuth, updateReviewHandler);
reviewRouter.delete('/:id', requireAuth, deleteReviewHandler);

export const adminReviewRouter = Router();

// Mounted at /api/admin/reviews (protected by requireAdmin in routes/admin.ts)
adminReviewRouter.get('/', listAdminReviewsHandler);
adminReviewRouter.delete('/:id', deleteAdminReviewHandler);
