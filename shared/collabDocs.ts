/**
 * Shared types and constants for the collaborative document editor.
 * Imported by the client (editor UI) and the server (tRPC + Drizzle) so both
 * sides agree on the shape of a Tiptap JSON document.
 */

/**
 * Structural copy of Tiptap's `JSONContent`. It's defined here rather than
 * imported from `@tiptap/core` so the server and schema don't depend on an
 * editor package.
 */
export type TiptapJSON = {
  type?: string;
  attrs?: Record<string, any>;
  content?: TiptapJSON[];
  marks?: { type: string; attrs?: Record<string, any>; [key: string]: any }[];
  text?: string;
  [key: string]: any;
};

export const DEFAULT_DOCUMENT_TITLE = "Untitled Document";

/** Debounce window for auto-save, in milliseconds. */
export const AUTOSAVE_DEBOUNCE_MS = 2000;

/** Labels written to `document_versions.label`. */
export const VERSION_LABELS = {
  manual: "Manual Save",
  restoreBackup: "Backup before restore",
} as const;

/** An empty Tiptap document. */
export const EMPTY_TIPTAP_DOC: TiptapJSON = { type: "doc", content: [{ type: "paragraph" }] };
