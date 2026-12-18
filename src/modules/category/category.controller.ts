import { handle } from '../../lib/admin-helpers.ts'

import {
  activateCategory,
  createCategory,
  deactivateCategory,
  deleteCategory,
  listActiveCategories,
  listAllCategories,
  updateCategory,
} from './category.service.ts'

import type { CategoryInput } from './category.model.ts'

const getId = (req: { params: { id?: string | string[] } }) =>
  String(req.params.id)

function getBody(req: { body?: unknown }): CategoryInput {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return {}
  }

  return req.body as CategoryInput
}

export const listActiveCategoriesHandler = handle(
  'Could not load active categories.',
  () => listActiveCategories(),
)

export const listAllCategoriesHandler = handle(
  'Could not load categories.',
  () => listAllCategories(),
)

export const createCategoryHandler = handle(
  'Could not create category.',
  (req) => createCategory(getBody(req)),
)

export const updateCategoryHandler = handle(
  'Could not update category.',
  (req) => updateCategory(getId(req), getBody(req)),
)

export const activateCategoryHandler = handle(
  'Could not activate category.',
  (req) => activateCategory(getId(req)),
)

export const deactivateCategoryHandler = handle(
  'Could not deactivate category.',
  (req) => deactivateCategory(getId(req)),
)

export const deleteCategoryHandler = handle(
  'Could not delete category.',
  (req) => deleteCategory(getId(req)),
)