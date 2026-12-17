import { Router } from 'express';
import { getAllUsersHandler } from './user.controller.ts';

export const userRouter = Router();

// Mounted at /api/v1/user by routes/index.ts
userRouter.get('/', getAllUsersHandler);
