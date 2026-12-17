import { useMemo, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { getNotificationDestination } from "@/lib/notificationDestination";
import { trpc } from "@/lib/trpc";
import {
  ArrowRight,
  Bell,
  CheckCheck,
  Inbox,
  LoaderCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";

interface UnifiedNotificationItem {
  key: string;
  source: "realtime" | "workflow";
  rawId: string | number;
  title: string;
  message: string;
  badgeLabel: string;
  badgeTone: "gold" | "navy" | "neutral";
  isRead: boolean;
  createdAt: Date;
  linkUrl: string;
}

function formatRelativeTime(date: Date): string {
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 60) return "Just now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
}

export default function NotificationsPage() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();
  const [filter, setFilter] = useState<"all" | "unread">("all");

  // Query both the real-time notifications table and legacy workflow alerts
  const realtimeQuery = trpc.notifications.list.useQuery(undefined, {
    retry: false,
  });
  const workflowQuery = trpc.procurement.notifications.list.useQuery(undefined, {
    retry: false,
    refetchInterval: 15_000,
  });

  const markRealtimeRead = trpc.notifications.markAsRead.useMutation({
    onSuccess: () => void utils.notifications.list.invalidate(),
  });
  const markAllRealtimeRead = trpc.notifications.markAllAsRead.useMutation({
    onSuccess: () => void utils.notifications.list.invalidate(),
  });
  const markWorkflowRead = trpc.procurement.notifications.markRead.useMutation({
    onSuccess: () => void utils.procurement.notifications.list.invalidate(),
  });

  const items = useMemo<UnifiedNotificationItem[]>(() => {
    const realtimeItems: UnifiedNotificationItem[] = (realtimeQuery.data ?? []).map((n) => ({
      key: `rt-${n.id}`,
      source: "realtime",
      rawId: n.id,
      title: n.title,
      message: n.message,
      badgeLabel:
        n.type === "approval"
          ? "Approval"
          : n.type === "document"
            ? "Document"
            : n.type === "rfq"
              ? "RFQ"
              : n.type === "system"
                ? "System"
                : "Update",
      badgeTone: n.type === "approval" || n.type === "rfq" ? "gold" : "navy",
      isRead: Boolean(n.isRead),
      createdAt: new Date(n.createdAt),
      linkUrl: n.linkUrl || "/dashboard",
    }));

    const workflowItems: UnifiedNotificationItem[] = (workflowQuery.data ?? []).map((n) => ({
      key: `wf-${n.id}`,
      source: "workflow",
      rawId: n.id,
      title: n.title,
      message: n.body,
      badgeLabel: n.kind.replaceAll("_", " "),
      badgeTone: n.kind === "action_required" || n.kind === "returned" ? "gold" : "navy",
      isRead: Boolean(n.readAt),
      createdAt: new Date(n.createdAt),
      linkUrl: getNotificationDestination(n.entityType, user?.role ?? "end_user"),
    }));

    return [...realtimeItems, ...workflowItems].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
    );
  }, [realtimeQuery.data, workflowQuery.data, user?.role]);

  const unreadItems = useMemo(() => items.filter((i) => !i.isRead), [items]);
  const visibleItems = filter === "unread" ? unreadItems : items;
  const isLoading = realtimeQuery.isLoading && workflowQuery.isLoading;

  const handleOpen = (item: UnifiedNotificationItem) => {
    if (!item.isRead) {
      if (item.source === "realtime") {
        markRealtimeRead.mutate({ id: String(item.rawId) });
      } else {
        markWorkflowRead.mutate({ notificationId: Number(item.rawId) });
      }
    }
    setLocation(item.linkUrl);
  };

  const handleMarkAllRead = async () => {
    try {
      await markAllRealtimeRead.mutateAsync();
      const unreadWorkflow = unreadItems.filter((i) => i.source === "workflow");
      await Promise.all(
        unreadWorkflow.map((i) =>
          markWorkflowRead.mutateAsync({ notificationId: Number(i.rawId) })
        )
      );
      toast.success("All notifications marked as read.");
    } catch {
      toast.error("Could not mark all notifications as read.");
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header & Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white md:text-3xl">
            Notifications
          </h1>
          <p className="mt-1 text-base font-medium text-slate-600 dark:text-slate-400">
            {unreadItems.length > 0
              ? `${unreadItems.length} unread ${unreadItems.length === 1 ? "alert" : "alerts"}`
              : "All caught up"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* All / Unread Pill Tabs */}
          <div className="inline-flex rounded-xl bg-slate-200/80 p-1 text-sm font-bold dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={`min-h-10 rounded-lg px-4 transition-colors ${
                filter === "all"
                  ? "bg-white text-[#881337] shadow-xs dark:bg-slate-900 dark:text-rose-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              All ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter("unread")}
              className={`min-h-10 rounded-lg px-4 transition-colors ${
                filter === "unread"
                  ? "bg-white text-[#881337] shadow-xs dark:bg-slate-900 dark:text-rose-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              Unread ({unreadItems.length})
            </button>
          </div>

          {unreadItems.length > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleMarkAllRead()}
              disabled={markAllRealtimeRead.isPending || markWorkflowRead.isPending}
              className="min-h-12 rounded-xl border-2 px-4 text-sm font-bold"
            >
              <CheckCheck className="h-4 w-4 text-[#881337] dark:text-rose-400" aria-hidden="true" />
              <span>Mark all read</span>
            </Button>
          )}
        </div>
      </div>

      {/* Feed Container */}
      <section className="overflow-hidden rounded-2xl border-2 border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {isLoading ? (
          <div className="flex min-h-60 items-center justify-center gap-3 text-base text-slate-500">
            <LoaderCircle className="h-5 w-5 animate-spin text-[#881337]" />
            <span>Loading notifications...</span>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex min-h-60 flex-col items-center justify-center px-6 py-12 text-center">
            {filter === "unread" ? (
              <Bell className="h-10 w-10 text-slate-300 dark:text-slate-600" />
            ) : (
              <Inbox className="h-10 w-10 text-slate-300 dark:text-slate-600" />
            )}
            <h2 className="mt-3 text-lg font-bold text-slate-900 dark:text-white">
              {filter === "unread" ? "No unread notifications" : "No notifications yet"}
            </h2>
            <p className="mt-1 max-w-sm text-base text-slate-600 dark:text-slate-400">
              {filter === "unread"
                ? "You have reviewed all your alerts."
                : "Approvals, document updates, and RFQ alerts will appear here."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {visibleItems.map((item) => (
              <article
                key={item.key}
                className={`flex flex-wrap items-start justify-between gap-4 p-5 transition-colors ${
                  !item.isRead
                    ? "bg-[#eff6ff] dark:bg-[#1e3a5f]/25"
                    : "bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800/50"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      {item.title}
                    </h3>
                    {!item.isRead && (
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full bg-red-600"
                        aria-label="Unread"
                      />
                    )}
                  </div>

                  <p className="max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300">
                    {item.message}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-bold">
                    <span
                      className={
                        item.badgeTone === "gold"
                          ? "rounded-md border border-[#fcd34d] bg-[#fef3c7] px-2.5 py-0.5 capitalize text-[#92400e] dark:border-amber-700/70 dark:bg-amber-950/60 dark:text-[#fcd34d]"
                          : "rounded-md border border-[#93c5fd] bg-[#e0f2fe] px-2.5 py-0.5 capitalize text-[#1e3a5f] dark:border-blue-800 dark:bg-[#1e3a5f]/50 dark:text-blue-200"
                      }
                    >
                      {item.badgeLabel}
                    </span>
                    <span className="font-medium text-slate-500 dark:text-slate-400">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    variant={!item.isRead ? "default" : "outline"}
                    onClick={() => handleOpen(item)}
                    className={
                      !item.isRead
                        ? "min-h-12 rounded-xl bg-[#881337] px-5 text-base font-bold text-white hover:bg-[#6b0f2b]"
                        : "min-h-12 rounded-xl border-2 px-5 text-base font-bold"
                    }
                  >
                    <span>Open</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
