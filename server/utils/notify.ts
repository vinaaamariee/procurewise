/**
 * Reusable Notification Dispatch Helpers for ProcureWise.
 *
 * Any tRPC mutation can call `sendNotification` or `notifyUsers` to persist
 * in-app alerts into `procurewise.notifications`. Because `procurewise.notifications`
 * is published to `supabase_realtime`, every inserted row immediately triggers
 * a live toast + bell counter update in the recipient's browser.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  notifications,
  type Notification,
  type NotificationType,
} from "../../drizzle/schema";

type DbInstance = NodePgDatabase<any>;

export interface SendNotificationParams {
  db: DbInstance;
  userId: number;
  type?: NotificationType;
  title: string;
  message: string;
  linkUrl?: string | null;
}

export interface NotifyUsersParams {
  db: DbInstance;
  userIds: number[];
  /** Optional user ID of the actor who triggered the event (excluded automatically). */
  excludeUserId?: number;
  type?: NotificationType;
  title: string;
  message: string;
  linkUrl?: string | null;
}

/**
 * Inserts a single notification row for one recipient.
 */
export async function sendNotification({
  db,
  userId,
  type = "info",
  title,
  message,
  linkUrl = null,
}: SendNotificationParams): Promise<Notification> {
  const [created] = await db
    .insert(notifications)
    .values({
      userId,
      type,
      title,
      message,
      linkUrl,
    })
    .returning();

  return created;
}

/**
 * Bulk-inserts notifications for multiple recipients (e.g., all approvers or
 * document collaborators), deduplicating IDs and excluding `excludeUserId`.
 */
export async function notifyUsers({
  db,
  userIds,
  excludeUserId,
  type = "info",
  title,
  message,
  linkUrl = null,
}: NotifyUsersParams): Promise<Notification[]> {
  const uniqueRecipients = Array.from(new Set(userIds)).filter(
    (id) => Number.isInteger(id) && id > 0 && id !== excludeUserId
  );

  if (uniqueRecipients.length === 0) {
    return [];
  }

  return db
    .insert(notifications)
    .values(
      uniqueRecipients.map((userId) => ({
        userId,
        type,
        title,
        message,
        linkUrl,
      }))
    )
    .returning();
}
