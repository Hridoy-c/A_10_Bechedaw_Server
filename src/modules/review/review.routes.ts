import { Router } from 'express';
import { requireAuth } from '../../middleware/require-auth.ts';
import {
  createReviewHandler,
  deleteReviewHandler,
  listListingReviewsHandler,
  listMyReviewsHandler,
  updateReviewHandler,
} from './review.controller.ts';

export const reviewRouter = Router();

// Mounted at /api/reviews
reviewRouter.get('/listing/:listingId', listListingReviewsHandler);
reviewRouter.get('/my', requireAuth, listMyReviewsHandler);
reviewRouter.post('/', requireAuth, createReviewHandler);
reviewRouter.patch('/:id', requireAuth, updateReviewHandler);
reviewRouter.delete('/:id', requireAuth, deleteReviewHandler);
