
import { Router } from 'express';
import { requireAdmin } from '../middleware/require-admin.ts';
import { sellerRouter } from '../modules/seller/seller.routes.ts';
import { userRouter } from '../modules/user/user.routes.ts';
import { categoryRouter } from '../modules/category/category.routes.ts';

export const adminRouter = Router();

adminRouter.use(requireAdmin);

adminRouter.use('/users', userRouter);
adminRouter.use('/sellers', sellerRouter);
adminRouter.use('/categories', categoryRouter);
