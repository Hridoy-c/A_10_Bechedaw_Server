import { Router } from 'express';
import { requireAdmin } from '../middleware/require-admin.ts';
import { sellerRouter } from '../modules/seller/seller.routes.ts';
import { userRouter } from '../modules/user/user.routes.ts';

export const adminRouter = Router();

// Everything under /api/admin needs a valid JWT belonging to an admin.
adminRouter.use(requireAdmin);

adminRouter.use('/users', userRouter);
adminRouter.use('/sellers', sellerRouter);
