import { Router } from 'express';
import { chatHandler } from './ai.controller.ts';

// Mounted at /api/ai. Public: signed-in users get order help via an optional JWT.
export const aiRouter = Router();
aiRouter.post('/chat', chatHandler);