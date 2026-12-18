import type { Request } from 'express';
import { handle } from '../../lib/admin-helpers.ts';

import {
  createCategory,
  deleteCategory,
  listCategories,
  listActiveCategories,
  setCategoryActive,
  updateCategory,
} from './category.service.ts';

const getId = (req: Request): string => {
  return String(req.params.id);
};

const getBody = (req: Request): Record<string, unknown> => {
  return req.body &&
    typeof req.body === 'object' &&
    !Array.isArray(req.body)
    ? req.body as Record<string, unknown>
    : {};
};

// GET /api/categories/active
export const listActiveCategoriesHandler = handle(
  'Could not load active categories.',
  () => listActiveCategories(),
);

// GET /api/admin/categories
export const listAllCategoriesHandler = handle(
  'Could not load categories.',
  (req) => listCategories(req.query),
);

// POST /api/admin/categories
export const createCategoryHandler = handle(
  'Could not create category.',
  (req) => createCategory(getBody(req)),
);

// PATCH /api/admin/categories/:id
export const updateCategoryHandler = handle(
  'Could not update category.',
  (req) => updateCategory(getId(req), getBody(req)),
);

// PATCH /api/admin/categories/:id/activate
export const activateCategoryHandler = handle(
  'Could not activate category.',
  (req) => setCategoryActive(getId(req), true),
);

// PATCH /api/admin/categories/:id/deactivate
export const deactivateCategoryHandler = handle(
  'Could not deactivate category.',
  (req) => setCategoryActive(getId(req), false),
);

// DELETE /api/admin/categories/:id
export const deleteCategoryHandler = handle(
  'Could not delete category.',
  (req) => deleteCategory(getId(req)),
);