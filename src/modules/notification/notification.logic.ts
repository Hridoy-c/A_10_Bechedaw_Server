import type { Document, WithId } from 'mongodb';

import { ownerFilter } from '../../lib/admin-helpers.ts';

export const NOTIFICATION_TYPES = [
  'order_paid',
  'order_confirmed',
  'order_shipped',
  'order_delivered',
  'order_cancelled',
  'order_refunded',
  'payment_failed',
  'payment_refunded',
  'seller_application_submitted',
  'seller_application_approved',
  'seller_application_rejected',
  'seller_application_suspended',
  'seller_application_reactivated',
  'seller_application_reconsidered',
  'listing_submitted',
  'listing_approved',
  'listing_rejected',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_PAGE_SIZE = 20;
export const NOTIFICATION_MAX_PAGE_SIZE = 50;

export type NotificationQuery = {
  page?: unknown;
  limit?: unknown;
  unread?: unknown;
};

export type NotificationView = {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  href: string | null;
  read: boolean;
  readAt: unknown;
  createdAt: unknown;
};

/** A notification always belongs to one account, stored as string or ObjectId. */
export function notificationOwnerFilter(userId: string): Document {
  return ownerFilter(userId, ['userId']);
}

export function parseNotificationQuery(query: NotificationQuery): {
  page: number;
  limit: number;
  skip: number;
  unreadOnly: boolean;
} {
  const parsedPage = Number.parseInt(String(query.page ?? '1'), 10);
  const parsedLimit = Number.parseInt(String(query.limit ?? NOTIFICATION_PAGE_SIZE), 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const limit = Math.min(
    NOTIFICATION_MAX_PAGE_SIZE,
    Math.max(1, Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : NOTIFICATION_PAGE_SIZE),
  );
  const unread = String(query.unread ?? '').toLowerCase();
  return {
    page,
    limit,
    skip: (page - 1) * limit,
    unreadOnly: unread === 'true' || unread === '1',
  };
}

/** Stable deduplication key for events that can be retried (for example webhooks). */
export function notificationDedupeKey(
  scope: string,
  entityId: string,
  suffix?: string,
): string {
  const parts = [scope.trim(), entityId.trim(), suffix?.trim()].filter(
    (part): part is string => Boolean(part),
  );
  return parts.join(':').slice(0, 200);
}

export function formatNotification(doc: WithId<Document> | Document): NotificationView {
  const type = String(doc.type ?? '');
  return {
    id: String(doc._id ?? ''),
    type: (NOTIFICATION_TYPES as readonly string[]).includes(type)
      ? (type as NotificationType)
      : 'order_cancelled',
    title: String(doc.title ?? 'Notification'),
    message: String(doc.message ?? ''),
    href: typeof doc.href === 'string' && doc.href.trim() ? doc.href.trim() : null,
    read: Boolean(doc.readAt),
    readAt: doc.readAt ?? null,
    createdAt: doc.createdAt ?? null,
  };
}
