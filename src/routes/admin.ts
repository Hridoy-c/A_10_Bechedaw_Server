import { Router } from 'express';
import { requireAdmin } from '../middleware/require-admin.ts';
import { categoryRouter } from '../modules/category/category.routes.ts';
import { adminListingRouter } from '../modules/listing/admin-listing.routes.ts';
import { adminOrderRouter } from '../modules/order/order.routes.ts';
import { adminReviewRouter } from '../modules/review/review.routes.ts';
import { sellerRouter } from '../modules/seller/seller.routes.ts';
import { userRouter } from '../modules/user/user.routes.ts';
import { transactionRouter } from '../modules/transaction/transaction.routes.ts';
import { adminOverviewRouter, overviewRouter } from '../modules/overview/overview.routes.ts';

export const adminRouter = Router();

adminRouter.use(requireAdmin);

adminRouter.use('/users', userRouter);
adminRouter.use('/sellers', sellerRouter);

// Admin marketplace management.
adminRouter.use('/categories', categoryRouter);
adminRouter.use('/listings', adminListingRouter);
adminRouter.use('/orders', adminOrderRouter);
adminRouter.use('/reviews', adminReviewRouter);
adminRouter.use('/transactions', transactionRouter);
adminRouter.use('/overview', adminOverviewRouter);