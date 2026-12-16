"use client";

import React, { useEffect, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { getCollabTableExtensions } from "./collabTableExtensions";
import { Clock, Eye, History, LoaderCircle, RotateCcw, X } from "lucide-react";
import type { TiptapJSON } from "../../../shared/collabDocs";

export interface DocumentVersionItem {
  id: string;
  documentId: string;
  title: string;
  content: TiptapJSON;
  label: string | null;
  createdAt: Date | string;
}

export interface VersionHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  versions: DocumentVersionItem[];
  isRestoring: boolean;
  onRestore: (version: DocumentVersionItem) => Promise<void> | void;
}

/**
 * Read-only Tiptap preview of a historical snapshot so reviewers see the exact
 * headings, lists, blockquotes, and inline marks before restoring.
 */
function VersionReadOnlyPreview({ content }: { content: TiptapJSON }) {
  const previewEditor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      ...getCollabTableExtensions(false),
    ],
    content,
    editable: false,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class:
          "prose prose-slate dark:prose-invert max-w-none focus:outline-none text-base leading-relaxed",
      },
    },
  });

  useEffect(() => {
    if (previewEditor && content) {
      previewEditor.commands.setContent(content, false);
    }
  }, [previewEditor, content]);

  if (!previewEditor) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
        <LoaderCircle className="h-4 w-4 animate-spin" />
        Rendering preview...
      </div>
    );
  }

  return <EditorContent editor={previewEditor} />;
}

export const VersionHistoryDrawer: React.FC<VersionHistoryDrawerProps> = ({
  open,
  onClose,
  versions,
  isRestoring,
  onRestore,
}) => {
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);

  // Auto-select the newest snapshot when the drawer opens
  useEffect(() => {
    if (open && versions.length > 0) {
      setSelectedVersionId((prev) =>
        prev && versions.some((v) => v.id === prev) ? prev : versions[0].id
      );
    }
  }, [open, versions]);

  // Allow closing with Escape key
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selectedVersion =
    versions.find((v) => v.id === selectedVersionId) ?? versions[0] ?? null;

  const formatTimestamp = (value: Date | string) => {
    const date = value instanceof Date ? value : new Date(value);
    return date.toLocaleString("en-PH", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Document Version History"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-4xl flex-col border-l-2 border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-950"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between gap-4 border-b-2 border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#881337]/10 text-[#881337] dark:bg-rose-950/60 dark:text-rose-300">
              <History className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Version History
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {versions.length} saved {versions.length === 1 ? "snapshot" : "snapshots"} · Newest first
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-12 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 py-2 text-base font-semibold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
            Close
          </button>
        </div>

        {/* Drawer Body */}
        {versions.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
            <History className="h-12 w-12 text-slate-300 dark:text-slate-700" />
            <h3 className="mt-4 text-lg font-bold text-slate-900 dark:text-white">
              No saved versions yet
            </h3>
            <p className="mt-1 max-w-md text-base text-slate-600 dark:text-slate-400">
              Click <strong>Save Version</strong> in the editor toolbar to create a named snapshot you can preview or restore at any time.
            </p>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[300px_1fr]">
            {/* Left Column: Snapshot Timeline */}
            <aside className="overflow-y-auto border-b-2 border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/50 md:border-b-0 md:border-r-2">
              <div className="space-y-2.5">
                {versions.map((version, index) => {
                  const isSelected = selectedVersion?.id === version.id;
                  return (
                    <button
                      key={version.id}
                      type="button"
                      onClick={() => setSelectedVersionId(version.id)}
                      className={`w-full rounded-xl border-2 p-3.5 text-left transition-colors ${
                        isSelected
                          ? "border-[#881337] bg-white shadow-sm dark:border-rose-500 dark:bg-slate-900"
                          : "border-slate-200 bg-white/70 hover:border-slate-300 hover:bg-white dark:border-slate-800 dark:bg-slate-900/40 dark:hover:bg-slate-900"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {version.label || "Manual Save"}
                        </span>
                        {index === 0 && (
                          <span className="text-xs font-bold text-[#881337] dark:text-rose-400">
                            Latest
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 truncate text-base font-bold text-slate-900 dark:text-white">
                        {version.title}
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-400">
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        {formatTimestamp(version.createdAt)}
                      </p>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Column: Read-Only Snapshot Preview & Restore Action */}
            <div className="flex min-h-0 flex-col">
              {selectedVersion && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/40 px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900/30">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-600 dark:text-slate-400">
                        <Eye className="h-4 w-4 text-[#881337] dark:text-rose-400" />
                        Read-only snapshot preview
                      </div>
                      <h3 className="truncate text-base font-bold text-slate-900 dark:text-white">
                        {selectedVersion.title}
                      </h3>
                    </div>

                    <button
                      type="button"
                      disabled={isRestoring}
                      onClick={() => onRestore(selectedVersion)}
                      className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#881337] px-5 py-2.5 text-base font-bold text-white shadow-sm transition-colors hover:bg-[#6b0f2b] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isRestoring ? (
                        <LoaderCircle className="h-5 w-5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-5 w-5" />
                      )}
                      Restore This Version
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-6">
                    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                      Restoring automatically saves a backup snapshot of the current document first and syncs the rollback to all connected peers in real time.
                    </div>
                    <div className="rounded-xl border-2 border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900/60">
                      <VersionReadOnlyPreview content={selectedVersion.content} />
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default VersionHistoryDrawer;
