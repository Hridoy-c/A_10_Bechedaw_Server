import type { Request, Response } from 'express';
import { handle, ServiceError } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import {
  createReview,
  deleteReview,
  deleteReviewByAdmin,
  listAdminReviews,
  listListingReviews,
  listMyReviews,
  listSellerReviews,
  updateReview,
} from './review.service.ts';

function bodyOf(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
}

/** GET /api/reviews/listing/:listingId */
export const listListingReviewsHandler = handle('Could not load reviews.', (req) =>
  listListingReviews(String(req.params.listingId ?? ''), req.query),
);

/** GET /api/reviews/my */
export const listMyReviewsHandler = handle('Could not load your reviews.', (req, res) =>
  listMyReviews(getAuthenticatedUser(res).id, req.query),
);

/** GET /api/reviews/seller */
export const listSellerReviewsHandler = handle('Could not load seller reviews.', (req, res) =>
  listSellerReviews(getAuthenticatedUser(res).id, req.query),
);

/** POST /api/reviews */
export async function createReviewHandler(req: Request, res: Response) {
  try {
    const result = await createReview(getAuthenticatedUser(res), bodyOf(req));
    return res.status(201).json(result);
  } catch (error) {
    if (error instanceof ServiceError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Could not submit review.', error);
    return res.status(500).json({ error: 'Could not submit review.' });
  }
}

/** PATCH /api/reviews/:id */
export const updateReviewHandler = handle('Could not update review.', (req, res) =>
  updateReview(getAuthenticatedUser(res), String(req.params.id ?? ''), bodyOf(req)),
);

/** DELETE /api/reviews/:id */
export const deleteReviewHandler = handle('Could not delete review.', (req, res) =>
  deleteReview(getAuthenticatedUser(res), String(req.params.id ?? '')),
);

/** GET /api/admin/reviews */
export const listAdminReviewsHandler = handle('Could not load reviews.', (req) =>
  listAdminReviews(req.query),
);

/** DELETE /api/admin/reviews/:id */
export const deleteAdminReviewHandler = handle('Could not delete review.', (req) =>
  deleteReviewByAdmin(String(req.params.id ?? '')),
);


