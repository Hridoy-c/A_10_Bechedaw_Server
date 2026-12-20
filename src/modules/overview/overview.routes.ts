import { Router } from 'express';
import { requireAuth, requireSeller } from '../../middleware/require-auth.ts';
import { adminOverviewHandler, buyerOverviewHandler, sellerOverviewHandler } from './overview.controller.ts';

// Mounted at /api/overview
export const overviewRouter = Router();
overviewRouter.get('/buyer', requireAuth, buyerOverviewHandler);
overviewRouter.get('/seller', requireSeller, sellerOverviewHandler);

// Mounted at /api/admin/overview (requireAdmin is already applied in routes/admin.ts)
export const adminOverviewRouter = Router();
adminOverviewRouter.get('/', adminOverviewHandler);