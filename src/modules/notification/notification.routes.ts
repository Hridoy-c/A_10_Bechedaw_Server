import { Router } from 'express';

import { requireAuth } from '../../middleware/require-auth.ts';
import {
  listNotificationsHandler,
  markAllNotificationsReadHandler,
  markNotificationReadHandler,
  unreadNotificationCountHandler,
} from './notification.controller.ts';

// Mounted at /api/notifications. Every route is scoped to the JWT owner.
export const notificationRouter = Router();

notificationRouter.use(requireAuth);
notificationRouter.get('/', listNotificationsHandler);
notificationRouter.get('/unread-count', unreadNotificationCountHandler);
notificationRouter.post('/read-all', markAllNotificationsReadHandler);
notificationRouter.patch('/:id/read', markNotificationReadHandler);
