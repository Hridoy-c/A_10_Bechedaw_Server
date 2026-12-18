import { Router } from 'express';
import { requireAuth } from '../../middleware/require-auth.ts';
import {
  banUserHandler,
  getMeHandler,
  getUserHandler,
  getUserOrdersHandler,
  listUsersHandler,
  patchMeHandler,
  promoteUserHandler,
  unbanUserHandler,
} from './user.controller.ts';

export const userRouter = Router();

// Mounted at /api/admin/users by routes/admin.ts (admin-only)
userRouter.get('/', listUsersHandler);
userRouter.get('/:id', getUserHandler);
userRouter.get('/:id/orders', getUserOrdersHandler);

userRouter.patch('/:id/ban', banUserHandler);
userRouter.patch('/:id/unban', unbanUserHandler);
userRouter.patch('/:id/promote', promoteUserHandler);

export const userSelfRouter = Router();

// Mounted at /api/users. The authenticated user id comes from the JWT, never the body.
userSelfRouter.use(requireAuth);
userSelfRouter.get('/me', getMeHandler);
userSelfRouter.patch('/me', patchMeHandler);
