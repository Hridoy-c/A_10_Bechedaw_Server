import { ObjectId } from 'mongodb';

import { db } from '../../config/db.ts';
import { pageMeta, ServiceError, str } from '../../lib/admin-helpers.ts';
import {
  formatNotification,
  notificationDedupeKey,
  notificationOwnerFilter,
  parseNotificationQuery,
  type NotificationQuery,
  type NotificationType,
} from './notification.logic.ts';

const notifications = () => db.collection('notifications');

export type CreateNotificationInput = {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  href?: string | null;
  dedupeKey?: string | null;
};

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

/**
 * Creates one notification for one owner. When a dedupeKey is supplied the
 * unique partial index plus $setOnInsert makes retries idempotent.
 */
export async function createNotification(input: CreateNotificationInput) {
  const userId = str(input.userId);
  const title = str(input.title);
  const message = str(input.message);

  if (!userId) throw new ServiceError('Notification owner is required.', 400);
  if (!title) throw new ServiceError('Notification title is required.', 400);
  if (!message) throw new ServiceError('Notification message is required.', 400);

  const now = new Date();
  const dedupeKey = str(input.dedupeKey) ?? null;
  const doc = {
    userId,
    type: input.type,
    title: title.slice(0, 160),
    message: message.slice(0, 600),
    href: str(input.href)?.slice(0, 400) ?? null,
    readAt: null,
    dedupeKey,
    createdAt: now,
    updatedAt: now,
  };

  if (dedupeKey) {
    try {
      await notifications().updateOne(
        { dedupeKey },
        { $setOnInsert: doc },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }
    return;
  }

  await notifications().insertOne(doc);
}

/**
 * Notification delivery is best-effort after the business write has succeeded.
 * A notification failure must never roll back or break an order/payment action.
 */
export async function notifyUser(input: CreateNotificationInput): Promise<void> {
  try {
    await createNotification(input);
  } catch (error) {
    console.error('[notifications] could not create notification:', error);
  }
}

export { notificationDedupeKey };

export async function listNotifications(
  userId: string,
  query: NotificationQuery = {},
) {
  const { page, limit, skip, unreadOnly } = parseNotificationQuery(query);
  const owner = notificationOwnerFilter(userId);
  const filter = unreadOnly
    ? { $and: [owner, { readAt: null }] }
    : owner;

  const [docs, total, unreadCount] = await Promise.all([
    notifications()
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    notifications().countDocuments(filter),
    notifications().countDocuments({
      $and: [owner, { readAt: null }],
    }),
  ]);

  return {
    data: docs.map(formatNotification),
    unreadCount,
    ...pageMeta(total, page, limit),
  };
}

export async function getUnreadNotificationCount(userId: string) {
  const unreadCount = await notifications().countDocuments({
    $and: [notificationOwnerFilter(userId), { readAt: null }],
  });
  return { unreadCount };
}

export async function markNotificationRead(
  userId: string,
  notificationId: string,
) {
  if (!ObjectId.isValid(notificationId)) {
    throw new ServiceError('Notification not found.', 404);
  }

  const filter = {
    $and: [
      { _id: new ObjectId(notificationId) },
      notificationOwnerFilter(userId),
    ],
  };
  const existing = await notifications().findOne(filter);

  if (!existing) {
    throw new ServiceError('Notification not found.', 404);
  }

  if (!existing.readAt) {
    const now = new Date();
    await notifications().updateOne(filter, {
      $set: { readAt: now, updatedAt: now },
    });
  }

  const [updated, { unreadCount }] = await Promise.all([
    notifications().findOne(filter),
    getUnreadNotificationCount(userId),
  ]);

  if (!updated) {
    throw new ServiceError('Notification not found.', 404);
  }

  return { notification: formatNotification(updated), unreadCount };
}

export async function markAllNotificationsRead(userId: string) {
  const now = new Date();
  const result = await notifications().updateMany(
    { $and: [notificationOwnerFilter(userId), { readAt: null }] },
    { $set: { readAt: now, updatedAt: now } },
  );

  return { modified: result.modifiedCount, unreadCount: 0 };
}
