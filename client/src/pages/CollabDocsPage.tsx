import React from "react";
import { Link, useLocation, useParams } from "wouter";
import {
  ArrowLeft,
  Clock,
  FilePlus2,
  FileText,
  LoaderCircle,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { CollaborativeEditor } from "@/components/CollaborativeEditor";

/**
 * `/docs` — Index of collaborative documents with a "New Document" trigger.
 */
export function CollabDocsListPage() {
  const [, setLocation] = useLocation();
  const docsQuery = trpc.collabDocs.list.useQuery(undefined, { retry: false });

  const createMutation = trpc.collabDocs.create.useMutation({
    onSuccess: (created) => {
      toast.success("New collaborative document created.");
      setLocation(`/docs/${created.id}`);
    },
    onError: (err) => {
      toast.error(`Could not create document: ${err.message}`);
    },
  });

  const docs = docsQuery.data ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <p className="text-sm font-bold uppercase tracking-wider text-[#881337] dark:text-rose-400">
            Real-Time Collaborative Workspace
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-white md:text-3xl">
            Collaborative Documents
          </h1>
          <p className="mt-1 text-base text-slate-600 dark:text-slate-400">
            Draft memos, technical specifications, and BAC notes together in real time with full version history.
          </p>
        </div>

        <button
          type="button"
          onClick={() => createMutation.mutate({})}
          disabled={createMutation.isPending}
          className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#881337] px-6 py-3 text-base font-bold text-white shadow-sm transition-colors hover:bg-[#6b0f2b] disabled:opacity-50"
        >
          {createMutation.isPending ? (
            <LoaderCircle className="h-5 w-5 animate-spin" />
          ) : (
            <FilePlus2 className="h-5 w-5" />
          )}
          New Document
        </button>
      </div>

      {docsQuery.isLoading ? (
        <div className="flex items-center justify-center gap-3 rounded-2xl border-2 border-slate-200 bg-white py-16 text-base text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          <LoaderCircle className="h-5 w-5 animate-spin text-[#881337]" />
          Loading documents...
        </div>
      ) : docsQuery.error ? (
        <div className="rounded-2xl border-2 border-rose-200 bg-rose-50 p-6 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
          <p className="text-base font-bold">Unable to load documents</p>
          <p className="mt-1 text-sm">{docsQuery.error.message}</p>
        </div>
      ) : docs.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 p-12 text-center dark:border-slate-700 dark:bg-slate-900/50">
          <FileText className="mx-auto h-12 w-12 text-slate-400" />
          <h2 className="mt-4 text-xl font-bold text-slate-900 dark:text-white">
            No collaborative documents yet
          </h2>
          <p className="mt-1 text-base text-slate-600 dark:text-slate-400">
            Create your first document to start real-time editing with live cursors and snapshots.
          </p>
          <button
            type="button"
            onClick={() => createMutation.mutate({})}
            disabled={createMutation.isPending}
            className="mt-5 inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#881337] px-6 py-3 text-base font-bold text-white hover:bg-[#6b0f2b]"
          >
            <FilePlus2 className="h-5 w-5" />
            Create First Document
          </button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {docs.map((doc) => (
            <Link
              key={doc.id}
              href={`/docs/${doc.id}`}
              className="group flex flex-col justify-between rounded-2xl border-2 border-slate-200 bg-white p-5 transition-colors hover:border-[#881337] dark:border-slate-800 dark:bg-slate-900 dark:hover:border-rose-500"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#881337]/10 text-[#881337] dark:bg-rose-950/60 dark:text-rose-300">
                  <FileText className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-lg font-bold text-slate-900 group-hover:text-[#881337] dark:text-white dark:group-hover:text-rose-400">
                    {doc.title}
                  </h2>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-400">
                    <Clock className="h-4 w-4 shrink-0" />
                    Updated{" "}
                    {new Date(doc.updatedAt).toLocaleString("en-PH", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * `/docs/:id` — Single collaborative document workspace.
 */
export function CollabDocDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const docQuery = trpc.collabDocs.get.useQuery(
    { id: id ?? "" },
    { enabled: Boolean(id), retry: false }
  );

  if (docQuery.isLoading) {
    return (
      <div className="mx-auto flex max-w-5xl items-center justify-center gap-3 py-20 text-base text-slate-600 dark:text-slate-400">
        <LoaderCircle className="h-6 w-6 animate-spin text-[#881337]" />
        Opening document...
      </div>
    );
  }

  if (docQuery.error || !docQuery.data) {
    return (
      <div className="mx-auto max-w-2xl py-16">
        <div className="rounded-2xl border-2 border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <AlertTriangle className="mx-auto h-12 w-12 text-amber-500" />
          <h1 className="mt-4 text-2xl font-bold text-slate-900 dark:text-white">
            Document Not Found
          </h1>
          <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
            {docQuery.error?.message || "This document does not exist or may have been removed."}
          </p>
          <Link
            href="/docs"
            className="mt-6 inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#881337] px-6 py-3 text-base font-bold text-white hover:bg-[#6b0f2b]"
          >
            <ArrowLeft className="h-5 w-5" />
            Back to All Documents
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="no-print mx-auto max-w-5xl">
        <Link
          href="/docs"
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <ArrowLeft className="h-4 w-4" />
          All Collaborative Documents
        </Link>
      </div>

      <CollaborativeEditor
        key={docQuery.data.document.id}
        document={docQuery.data.document}
        versions={docQuery.data.versions}
        initialUserName={user?.name}
      />
    </div>
  );
}
