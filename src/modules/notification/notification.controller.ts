import { handle } from '../../lib/admin-helpers.ts';
import { getAuthenticatedUser } from '../../middleware/require-auth.ts';
import {
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from './notification.service.ts';

export const listNotificationsHandler = handle(
  'Could not load notifications.',
  (req, res) =>
    listNotifications(getAuthenticatedUser(res).id, req.query),
);

export const unreadNotificationCountHandler = handle(
  'Could not load unread notifications.',
  (_req, res) => getUnreadNotificationCount(getAuthenticatedUser(res).id),
);

export const markNotificationReadHandler = handle(
  'Could not update this notification.',
  (req, res) =>
    markNotificationRead(
      getAuthenticatedUser(res).id,
      String(req.params.id ?? ''),
    ),
);

export const markAllNotificationsReadHandler = handle(
  'Could not update notifications.',
  (_req, res) => markAllNotificationsRead(getAuthenticatedUser(res).id),
);
