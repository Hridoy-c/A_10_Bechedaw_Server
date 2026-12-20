import { Router } from 'express';
import { createContactHandler } from './contact.controller.ts';

// Mounted at /api/public/contact. Open to everyone.
export const contactRouter = Router();
contactRouter.post('/', createContactHandler);