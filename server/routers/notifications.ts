/**
 * Real-Time User Notifications tRPC Router.
 *
 * Mounted on `appRouter.notifications`. Every procedure is protected and
 * strictly scoped to `ctx.user.id` so users can only view or mark their own
 * alerts.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { notifications } from "../../drizzle/schema";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";

async function requireDb() {
  const db = await getDb();
  if (!db) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Notifications database is unavailable right now.",
    });
  }
  return db;
}

export const notificationsRouter = router({
  /** Fetches the latest 25 notifications for the signed-in user (newest first). */
  list: protectedProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    return db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, ctx.user.id))
      .orderBy(desc(notifications.createdAt))
      .limit(25);
  }),

  /** Marks a single notification as read (scoped to `ctx.user.id`). */
  markAsRead: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const [updated] = await db
        .update(notifications)
        .set({ isRead: true })
        .where(
          and(
            eq(notifications.id, input.id),
            eq(notifications.userId, ctx.user.id)
          )
        )
        .returning();

      if (!updated) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Notification not found.",
        });
      }
      return updated;
    }),

  /** Marks all unread notifications for `ctx.user.id` as read. */
  markAllAsRead: protectedProcedure.mutation(async ({ ctx }) => {
    const db = await requireDb();
    const updated = await db
      .update(notifications)
      .set({ isRead: true })
      .where(
        and(
          eq(notifications.userId, ctx.user.id),
          eq(notifications.isRead, false)
        )
      )
      .returning({ id: notifications.id });

    return { markedCount: updated.length };
  }),
});
