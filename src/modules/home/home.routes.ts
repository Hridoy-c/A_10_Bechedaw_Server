import { Router } from 'express';
import { getHomeHandler } from './home.controller.ts';

// Mounted at /api/public/home. Read-only and open to everyone.
export const homeRouter = Router();
homeRouter.get('/', getHomeHandler);