import React, { useEffect, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import {
  Bell,
  CheckCheck,
  CheckCircle2,
  FileText,
  Info,
  LoaderCircle,
  Send,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";

interface RealtimeNotificationRow {
  id: string;
  user_id: number;
  type?: string;
  title: string;
  message: string;
  link_url?: string | null;
  is_read?: boolean;
  created_at?: string;
}

function formatRelativeTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 60) return "Just now";
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString("en-PH", { month: "short", day: "numeric" });
}

function NotificationTypeIcon({ type }: { type: string }) {
  switch (type) {
    case "approval":
      return <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
    case "document":
      return <FileText className="h-4 w-4 text-[#881337] dark:text-rose-400" />;
    case "rfq":
      return <Send className="h-4 w-4 text-blue-600 dark:text-blue-400" />;
    case "system":
      return <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />;
    default:
      return <Info className="h-4 w-4 text-slate-500 dark:text-slate-400" />;
  }
}

export const NotificationBell: React.FC = () => {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const notificationsQuery = trpc.notifications.list.useQuery(undefined, {
    enabled: Boolean(user?.id),
    retry: false,
  });

  const realtimeConfig = trpc.procurement.realtime.config.useQuery(undefined, {
    enabled: Boolean(user?.id),
    retry: false,
    staleTime: Infinity,
  });

  const markAsReadMutation = trpc.notifications.markAsRead.useMutation({
    onSuccess: () => {
      void utils.notifications.list.invalidate();
    },
  });

  const markAllAsReadMutation = trpc.notifications.markAllAsRead.useMutation({
    onSuccess: () => {
      void utils.notifications.list.invalidate();
      toast.success("All notifications marked as read.");
    },
  });

  // Close dropdown on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  // ── Live Supabase Realtime Listener (postgres_changes on INSERT) ───────────
  useEffect(() => {
    const userId = user?.id;
    const url = realtimeConfig.data?.url;
    const anonKey = realtimeConfig.data?.anonKey;

    if (!userId || !realtimeConfig.data?.isConfigured || !url || !anonKey) {
      return;
    }

    const client = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const channel = client
      .channel(`procurewise-notifications-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "procurewise",
          table: "notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as RealtimeNotificationRow;
          void utils.notifications.list.invalidate();

          toast(row.title || "New Notification", {
            description: row.message,
            action: row.link_url
              ? {
                  label: "Open",
                  onClick: () => {
                    markAsReadMutation.mutate({ id: row.id });
                    setLocation(row.link_url!);
                  },
                }
              : undefined,
          });
        }
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, realtimeConfig.data?.isConfigured, realtimeConfig.data?.url, realtimeConfig.data?.anonKey]);

  if (!user) return null;

  const items = notificationsQuery.data ?? [];
  const unreadCount = items.filter((item) => !item.isRead).length;
  const badgeText = unreadCount > 9 ? "9+" : String(unreadCount);

  const handleItemClick = (item: (typeof items)[number]) => {
    if (!item.isRead) {
      markAsReadMutation.mutate({ id: item.id });
    }
    setOpen(false);
    if (item.linkUrl) {
      setLocation(item.linkUrl);
    }
  };

  return (
    <div ref={containerRef} className="relative print:hidden">
      {/* Top-Right Notification Bell Trigger */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
        className="relative inline-flex min-h-12 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-3.5 py-2.5 text-base font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
      >
        <Bell className="h-5 w-5 shrink-0 text-[#881337] dark:text-rose-400" aria-hidden="true" />
        <span className="hidden lg:inline">Feed</span>
        {unreadCount > 0 && (
          <span className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full bg-rose-600 px-1.5 text-xs font-bold text-white shadow-xs">
            {badgeText}
          </span>
        )}
      </button>

      {/* Dropdown Feed */}
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-[360px] max-w-[92vw] overflow-hidden rounded-2xl border-2 border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Notifications
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {unreadCount > 0 ? `${unreadCount} unread` : "All caught up"}
              </p>
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                disabled={markAllAsReadMutation.isPending}
                onClick={() => markAllAsReadMutation.mutate()}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-[#881337] transition-colors hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
              >
                {markAllAsReadMutation.isPending ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCheck className="h-3.5 w-3.5" />
                )}
                Mark all read
              </button>
            )}
          </div>

          {/* Feed Items */}
          <div className="max-h-[400px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {notificationsQuery.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
                <LoaderCircle className="h-4 w-4 animate-spin text-[#881337]" />
                Loading notifications...
              </div>
            ) : items.length === 0 ? (
              <div className="px-6 py-10 text-center">
                <Bell className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600" />
                <p className="mt-2 text-sm font-bold text-slate-700 dark:text-slate-300">
                  No notifications yet
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Document updates, approvals, and RFQ alerts will appear here in real time.
                </p>
              </div>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleItemClick(item)}
                  className={`flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                    !item.isRead
                      ? "bg-rose-50/50 dark:bg-rose-950/20"
                      : "bg-transparent"
                  }`}
                >
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800">
                    <NotificationTypeIcon type={item.type} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-bold text-slate-900 dark:text-white">
                        {item.title}
                      </p>
                      {!item.isRead && (
                        <span
                          className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-rose-600"
                          aria-label="Unread"
                        />
                      )}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-600 dark:text-slate-300">
                      {item.message}
                    </p>
                    <p className="mt-1 text-[11px] font-medium text-slate-400">
                      {formatRelativeTime(item.createdAt)}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default NotificationBell;
