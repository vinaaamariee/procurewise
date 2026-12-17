import { describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import { notifyUsers, sendNotification } from "./utils/notify";
import type { TrpcContext } from "./_core/context";

function createAnonymousContext(): TrpcContext {
  return {
    user: null,
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("Collaborative Documents & Realtime Notifications", () => {
  describe("Authentication guards on new tRPC routers", () => {
    it("blocks unauthenticated access to collabDocs endpoints", async () => {
      const caller = appRouter.createCaller(createAnonymousContext());
      await expect(caller.collabDocs.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(
        caller.collabDocs.create({ title: "Unauthorized Doc" }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("blocks unauthenticated access to notifications endpoints", async () => {
      const caller = appRouter.createCaller(createAnonymousContext());
      await expect(caller.notifications.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(caller.notifications.markAllAsRead()).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    });
  });

  describe("Notification dispatch helpers (server/utils/notify.ts)", () => {
    it("sendNotification inserts a single typed notification row with deep link", async () => {
      const inserted: unknown[] = [];
      const mockRow = {
        id: "00000000-0000-0000-0000-000000000001",
        userId: 7,
        type: "approval",
        title: "New PR #PR-2026-0054",
        message: "Ready for Step 5.1 verification.",
        linkUrl: "/officer/pr-verification",
        isRead: false,
        createdAt: new Date(),
      };
      const db = {
        insert: () => ({
          values: (val: unknown) => {
            inserted.push(val);
            return { returning: async () => [mockRow] };
          },
        }),
      } as any;

      const result = await sendNotification({
        db,
        userId: 7,
        type: "approval",
        title: mockRow.title,
        message: mockRow.message,
        linkUrl: mockRow.linkUrl,
      });

      expect(result.id).toBe(mockRow.id);
      expect(inserted).toEqual([
        {
          userId: 7,
          type: "approval",
          title: mockRow.title,
          message: mockRow.message,
          linkUrl: "/officer/pr-verification",
        },
      ]);
    });

    it("notifyUsers deduplicates recipients, excludes actor, and skips empty batches", async () => {
      const valuesSpy = vi.fn(() => ({ returning: async () => [] }));
      const db = { insert: () => ({ values: valuesSpy }) } as any;

      await notifyUsers({
        db,
        userIds: [1, 2, 2, 3, -1, 0],
        excludeUserId: 1,
        type: "document",
        title: "Version Saved",
        message: "A collaborator saved a new snapshot.",
        linkUrl: "/docs/123",
      });

      expect(valuesSpy).toHaveBeenCalledTimes(1);
      expect(valuesSpy).toHaveBeenCalledWith([
        expect.objectContaining({ userId: 2, type: "document", linkUrl: "/docs/123" }),
        expect.objectContaining({ userId: 3, type: "document", linkUrl: "/docs/123" }),
      ]);

      // Empty recipient list after excluding actor should not hit DB
      valuesSpy.mockClear();
      const empty = await notifyUsers({
        db,
        userIds: [1],
        excludeUserId: 1,
        title: "Ignored",
        message: "Self only",
      });
      expect(empty).toEqual([]);
      expect(valuesSpy).not.toHaveBeenCalled();
    });
  });
});
