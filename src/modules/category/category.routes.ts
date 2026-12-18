import { Router } from 'express';
import { requireAdmin } from '../../middleware/require-admin.ts';

import {
  listActiveCategoriesHandler,
  listAllCategoriesHandler,
  createCategoryHandler,
  updateCategoryHandler,
  activateCategoryHandler,
  deactivateCategoryHandler,
  deleteCategoryHandler,
} from './category.controller.ts';

export const categoryRouter = Router();

// Public
categoryRouter.get('/active', listActiveCategoriesHandler);

// Admin only
categoryRouter.use(requireAdmin);

categoryRouter.get('/', listAllCategoriesHandler);
categoryRouter.post('/', createCategoryHandler);
categoryRouter.patch('/:id', updateCategoryHandler);
categoryRouter.patch('/:id/activate', activateCategoryHandler);
categoryRouter.patch('/:id/deactivate', deactivateCategoryHandler);
categoryRouter.delete('/:id', deleteCategoryHandler);