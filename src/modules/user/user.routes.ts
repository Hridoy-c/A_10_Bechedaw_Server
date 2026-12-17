import { Router } from 'express';
import {
  banUserHandler,
  getUserHandler,
  getUserOrdersHandler,
  listUsersHandler,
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
