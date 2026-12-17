"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import CharacterCount from "@tiptap/extension-character-count";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  BookmarkPlus,
  CheckCircle2,
  CloudOff,
  Code2,
  FileSpreadsheet,
  Heading1,
  Heading2,
  Heading3,
  History,
  Italic,
  List,
  ListOrdered,
  LoaderCircle,
  Printer,
  Quote,
  Redo2,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  Users,
  Wifi,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import {
  AUTOSAVE_DEBOUNCE_MS,
  DEFAULT_DOCUMENT_TITLE,
  EMPTY_TIPTAP_DOC,
  VERSION_LABELS,
  type TiptapJSON,
} from "../../../shared/collabDocs";
import {
  VersionHistoryDrawer,
  type DocumentVersionItem,
} from "./VersionHistoryDrawer";
import {
  CELL_SHADING_SWATCHES,
  getCollabTableExtensions,
} from "./collabTableExtensions";

// ─── Collaboration Setup ─────────────────────────────────────────────────────
// Free, self-hosted Yjs WebSocket server URL.
// Start locally with: `pnpm collab:ws` (runs `@y/websocket-server` on port 1234).
// In production (Vercel), set `VITE_YJS_WS_URL=wss://procurewise-yjs-ws.onrender.com`
// (accepts https:// too and auto-upgrades it to wss://).
function resolveYjsWebSocketUrl(): string | null {
  const configured = (import.meta.env.VITE_YJS_WS_URL as string | undefined)?.trim();
  if (configured) {
    return configured
      .replace(/^https:\/\//i, "wss://")
      .replace(/^http:\/\//i, "ws://")
      .replace(/\/+$/, "");
  }
  // Avoid mixed-content `ws://localhost:1234` SecurityErrors on HTTPS deployments
  // when VITE_YJS_WS_URL has not been configured yet; auto-save still works normally.
  if (typeof window !== "undefined" && window.location.protocol === "https:") {
    return null;
  }
  return "ws://localhost:1234";
}

const YJS_WEBSOCKET_URL = resolveYjsWebSocketUrl();

// High-contrast cursor palette for live collaborative selections
const PEER_COLORS = [
  "#881337", // BSC Maroon
  "#1d4ed8", // Cobalt Blue
  "#047857", // Emerald
  "#b45309", // Amber
  "#7c3aed", // Violet
  "#be123c", // Crimson
  "#0f766e", // Teal
  "#c2410c", // Burnt Orange
];

function pickRandomPeerColor(): string {
  return PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
}

function generateFallbackDisplayName(): string {
  return `User #${Math.floor(10 + Math.random() * 90)}`;
}

/** Encode a Yjs binary update into base64 for PostgreSQL `text` storage. */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/** Narrow a Tiptap JSON payload to the root `{ type: "doc" }` shape expected by tRPC. */
function toRootDoc(json: TiptapJSON | null | undefined): { type: "doc"; [key: string]: unknown } {
  const base = json && typeof json === "object" ? json : EMPTY_TIPTAP_DOC;
  return { ...base, type: "doc" };
}

/** Decode a persisted base64 Yjs update back into a Uint8Array. */
function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** One-click editable BSC procurement form templates (inserted into Yjs live). */
const BSC_FORM_TEMPLATES: { id: string; label: string; description: string; html: string }[] = [
  {
    id: "pr-items",
    label: "Purchase Request Item Schedule (Annex A)",
    description: "6-column item, unit, quantity & estimated cost table",
    html: `
      <h3>Purchase Request — Item Schedule (Annex A)</h3>
      <table>
        <tbody>
          <tr>
            <th>Stock / Property No.</th>
            <th>Unit</th>
            <th>Item Description &amp; Technical Specifications</th>
            <th>Quantity</th>
            <th>Unit Cost (PHP)</th>
            <th>Total Cost (PHP)</th>
          </tr>
          <tr>
            <td>1</td>
            <td>Ream</td>
            <td>A4 Bond Paper, 80gsm, White</td>
            <td>20</td>
            <td>250.00</td>
            <td>5,000.00</td>
          </tr>
          <tr>
            <td>2</td>
            <td>Unit</td>
            <td></td>
            <td></td>
            <td></td>
            <td></td>
          </tr>
        </tbody>
      </table>
      <p></p>
    `,
  },
  {
    id: "aoq-table",
    label: "Abstract of Quotations (AOQ) Comparison",
    description: "Compare 3 supplier bids side-by-side",
    html: `
      <h3>Abstract of Quotations (BSC-PRO-QP-95-1 §5.7)</h3>
      <table>
        <tbody>
          <tr>
            <th>Item No.</th>
            <th>Item Description</th>
            <th>Qty / Unit</th>
            <th>Supplier A (PHP)</th>
            <th>Supplier B (PHP)</th>
            <th>Supplier C (PHP)</th>
          </tr>
          <tr>
            <td>1</td>
            <td></td>
            <td></td>
            <td></td>
            <td></td>
            <td></td>
          </tr>
          <tr>
            <td><strong>Total Bid</strong></td>
            <td></td>
            <td></td>
            <td><strong>₱0.00</strong></td>
            <td><strong>₱0.00</strong></td>
            <td><strong>₱0.00</strong></td>
          </tr>
        </tbody>
      </table>
      <p></p>
    `,
  },
  {
    id: "bac-signatories",
    label: "BAC Resolution Signatory Block",
    description: "Official Batanes State College BAC & HoPE signature grid",
    html: `
      <h3>Bids and Awards Committee Signatories</h3>
      <table>
        <tbody>
          <tr>
            <th>Role</th>
            <th>Name &amp; Designation</th>
            <th>Signature / Date</th>
          </tr>
          <tr>
            <td>BAC Chairperson</td>
            <td></td>
            <td></td>
          </tr>
          <tr>
            <td>BAC Vice-Chairperson</td>
            <td></td>
            <td></td>
          </tr>
          <tr>
            <td>BAC Member</td>
            <td></td>
            <td></td>
          </tr>
          <tr>
            <td>Head of Procuring Entity (HoPE)</td>
            <td>DJOVI REGALA DURANTE, DPA — SUC President I</td>
            <td></td>
          </tr>
        </tbody>
      </table>
      <p></p>
    `,
  },
];

const iconBtnClass =
  "group relative inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-slate-300 bg-white p-1.5 text-slate-800 transition-colors hover:border-[#881337] hover:bg-slate-50 hover:text-[#881337] disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-rose-400 dark:hover:text-rose-300";

function TableIconButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={
        danger
          ? "group relative ml-auto inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-rose-300 bg-rose-50 p-1.5 text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
          : iconBtnClass
      }
    >
      {children}
      <span
        role="tooltip"
        className="pointer-events-none absolute -top-9 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white opacity-0 shadow-lg transition-all duration-150 group-hover:-top-10 group-hover:opacity-100 group-focus-visible:-top-10 group-focus-visible:opacity-100 dark:bg-slate-100 dark:text-slate-900"
      >
        {label}
      </span>
    </button>
  );
}

function TableSvgIcon({ type }: {
  type:
    | "row-above"
    | "row-below"
    | "row-del"
    | "col-left"
    | "col-right"
    | "col-del"
    | "merge"
    | "split"
    | "header-row"
    | "header-col";
}) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (type) {
    case "row-above":
      return (
        <svg {...common}>
          <rect x="3" y="13" width="18" height="8" rx="1.5" />
          <path d="M12 3v6M9 6h6" />
        </svg>
      );
    case "row-below":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="8" rx="1.5" />
          <path d="M12 15v6M9 18h6" />
        </svg>
      );
    case "row-del":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="6" rx="1.5" />
          <path d="M9 15l6 6M15 15l-6 6" />
        </svg>
      );
    case "col-left":
      return (
        <svg {...common}>
          <rect x="13" y="3" width="8" height="18" rx="1.5" />
          <path d="M6 9v6M3 12h6" />
        </svg>
      );
    case "col-right":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="8" height="18" rx="1.5" />
          <path d="M18 9v6M15 12h6" />
        </svg>
      );
    case "col-del":
      return (
        <svg {...common}>
          <rect x="4" y="3" width="6" height="18" rx="1.5" />
          <path d="M15 9l6 6M21 9l-6 6" />
        </svg>
      );
    case "merge":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M7 12h3m0 0l-2-2m2 2l-2 2M17 12h-3m0 0l2-2m-2 2l2 2" />
        </svg>
      );
    case "split":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M12 4v16M9 12H6m0 0l2-2m-2 2l2 2M15 12h3m0 0l-2-2m2 2l-2 2" />
        </svg>
      );
    case "header-row":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18" />
          <rect x="3" y="4" width="18" height="6" fill="currentColor" fillOpacity="0.28" />
        </svg>
      );
    case "header-col":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
          <rect x="3" y="4" width="6" height="16" fill="currentColor" fillOpacity="0.28" />
        </svg>
      );
  }
}

export interface CollaborativeDocumentData {
  id: string;
  title: string;
  content: TiptapJSON | null;
  yjsState: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CollaborativeEditorProps {
  document: CollaborativeDocumentData;
  versions: DocumentVersionItem[];
  initialUserName?: string | null;
}

interface ActivePeer {
  clientId: number;
  name: string;
  color: string;
  isSelf: boolean;
}

type SaveStatus = "saved" | "unsaved" | "saving" | "error";
type SyncConnectionStatus = "connecting" | "connected" | "disconnected";

export const CollaborativeEditor: React.FC<CollaborativeEditorProps> = ({
  document: initialDoc,
  versions,
  initialUserName,
}) => {
  const utils = trpc.useUtils();

  // Document & UI state
  const [title, setTitle] = useState(initialDoc.title || DEFAULT_DOCUMENT_TITLE);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [syncStatus, setSyncStatus] = useState<SyncConnectionStatus>("connecting");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versionLabelInput, setVersionLabelInput] = useState("");
  const [showVersionPrompt, setShowVersionPrompt] = useState(false);
  const [showFormTemplates, setShowFormTemplates] = useState(false);
  const [showTableLayout, setShowTableLayout] = useState(false);
  const [showTablePicker, setShowTablePicker] = useState(false);
  const [showPeersMenu, setShowPeersMenu] = useState(false);
  const [hoverGrid, setHoverGrid] = useState<{ rows: number; cols: number }>({ rows: 3, cols: 3 });
  const [customRows, setCustomRows] = useState(4);
  const [customCols, setCustomCols] = useState(4);
  const [includeHeaderRow, setIncludeHeaderRow] = useState(true);

  // Local peer identity (editable display name + random cursor color)
  const [peerColor] = useState<string>(() => pickRandomPeerColor());
  const [peerName, setPeerName] = useState<string>(
    () => initialUserName?.trim() || generateFallbackDisplayName()
  );
  const [activePeers, setActivePeers] = useState<ActivePeer[]>([]);

  // Refs to avoid stale closures inside debounced timers
  const titleRef = useRef(title);
  titleRef.current = title;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasSeededFallbackRef = useRef(false);

  // ── 1. Initialize Y.Doc & WebsocketProvider per document room ──────────────
  const { ydoc, provider } = useMemo(() => {
    const doc = new Y.Doc();

    // Hydrate persisted CRDT binary history before attaching Tiptap so edits
    // merge cleanly with any other peers in the same room.
    if (initialDoc.yjsState) {
      try {
        Y.applyUpdate(doc, base64ToUint8Array(initialDoc.yjsState));
      } catch (err) {
        console.warn("[CollaborativeEditor] Failed to hydrate persisted yjsState:", err);
      }
    }

    const roomName = `procurewise-doc-${initialDoc.id}`;
    const wsProvider = new WebsocketProvider(
      YJS_WEBSOCKET_URL ?? "wss://localhost.invalid",
      roomName,
      doc,
      {
        connect: Boolean(YJS_WEBSOCKET_URL),
      },
    );

    return { ydoc: doc, provider: wsProvider };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDoc.id]);

  // Clean up WebSocket & Y.Doc on unmount or document switch
  useEffect(() => {
    const handleStatus = (event: { status: SyncConnectionStatus }) => {
      setSyncStatus(event.status);
    };
    provider.on("status", handleStatus);

    return () => {
      provider.off("status", handleStatus);
      provider.destroy();
      ydoc.destroy();
    };
  }, [provider, ydoc]);

  // ── 2. Track connected peers via Yjs Awareness ─────────────────────────────
  useEffect(() => {
    const awareness = provider.awareness;
    awareness.setLocalStateField("user", {
      name: peerName.trim() || "Anonymous",
      color: peerColor,
    });

    const refreshPeers = () => {
      const states = awareness.getStates();
      const list: ActivePeer[] = [];
      states.forEach((state, clientId) => {
        const u = state?.user as { name?: string; color?: string } | undefined;
        if (u?.name) {
          list.push({
            clientId,
            name: u.name,
            color: u.color || "#881337",
            isSelf: clientId === awareness.clientID,
          });
        }
      });
      setActivePeers(list);
    };

    refreshPeers();
    awareness.on("change", refreshPeers);
    return () => {
      awareness.off("change", refreshPeers);
    };
  }, [provider, peerName, peerColor]);

  // ── 3. tRPC Mutations (Save State, Create Version, Restore Version) ────────
  const saveStateMutation = trpc.collabDocs.saveState.useMutation({
    onSuccess: () => {
      setSaveStatus("saved");
    },
    onError: (err) => {
      setSaveStatus("error");
      toast.error(`Auto-save failed: ${err.message}`);
    },
  });

  const createVersionMutation = trpc.collabDocs.createVersion.useMutation({
    onSuccess: () => {
      toast.success("Version snapshot saved.");
      setVersionLabelInput("");
      setShowVersionPrompt(false);
      void utils.collabDocs.get.invalidate({ id: initialDoc.id });
    },
    onError: (err) => {
      toast.error(`Could not save version: ${err.message}`);
    },
  });

  const restoreVersionMutation = trpc.collabDocs.restoreVersion.useMutation({
    onError: (err) => {
      toast.error(`Could not restore version: ${err.message}`);
    },
  });

  // ── 4. Initialize Tiptap Editor with Yjs Collaboration ─────────────────────
  const scheduleAutoSaveRef = useRef<() => void>(() => {});

  const editor = useEditor(
    {
      // Prevent SSR hydration mismatch errors (Next.js / SSR-safe pattern)
      immediatelyRender: false,
      extensions: [
        // IMPORTANT: Disable StarterKit's built-in history because Yjs
        // manages the collaborative undo/redo stack.
        StarterKit.configure({
          history: false,
        }),
        Underline,
        CharacterCount,
        ...getCollabTableExtensions(true),
        Collaboration.configure({
          document: ydoc,
        }),
        CollaborationCursor.configure({
          provider,
          user: {
            name: peerName,
            color: peerColor,
          },
        }),
      ],
      editorProps: {
        attributes: {
          class:
            "prose prose-slate dark:prose-invert max-w-none min-h-[460px] px-8 py-7 text-base leading-relaxed focus:outline-none",
        },
      },
      onUpdate: ({ transaction }) => {
        // Only mark dirty for actual document content changes
        if (transaction.docChanged) {
          scheduleAutoSaveRef.current();
        }
      },
    },
    [ydoc, provider]
  );

  // Keep CollaborationCursor display name synced when the user edits it
  useEffect(() => {
    if (!editor) return;
    provider.awareness.setLocalStateField("user", {
      name: peerName.trim() || "Anonymous",
      color: peerColor,
    });
  }, [editor, provider, peerName, peerColor]);

  // If the document has JSON content in Postgres but no persisted yjsState yet,
  // seed it once after initial room sync (only if the Yjs fragment is still empty).
  useEffect(() => {
    if (!editor || hasSeededFallbackRef.current) return;
    if (initialDoc.yjsState || !initialDoc.content) return;

    const seedIfEmpty = () => {
      if (hasSeededFallbackRef.current) return;
      const fragment = ydoc.getXmlFragment("default");
      if (fragment.length === 0 && initialDoc.content) {
        hasSeededFallbackRef.current = true;
        editor.commands.setContent(initialDoc.content, false);
      }
    };

    if (provider.synced) {
      seedIfEmpty();
    } else {
      provider.once("sync", seedIfEmpty);
    }
  }, [editor, initialDoc.yjsState, initialDoc.content, ydoc, provider]);

  // ── 5. Debounced Auto-Save (2 seconds after edits stop) ────────────────────
  const persistNow = useCallback(
    (overrideTitle?: string) => {
      if (!editor) return;
      setSaveStatus("saving");
      const contentJson = toRootDoc(editor.getJSON() as TiptapJSON);
      const yjsUpdate = Y.encodeStateAsUpdate(ydoc);
      const yjsBase64 = uint8ArrayToBase64(yjsUpdate);

      saveStateMutation.mutate({
        id: initialDoc.id,
        title: (overrideTitle ?? titleRef.current).trim() || DEFAULT_DOCUMENT_TITLE,
        content: contentJson,
        yjsState: yjsBase64,
      });
    },
    [editor, ydoc, initialDoc.id, saveStateMutation]
  );

  const scheduleAutoSave = useCallback(() => {
    setSaveStatus("unsaved");
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      persistNow();
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [persistNow]);

  scheduleAutoSaveRef.current = scheduleAutoSave;

  // Clear pending timer on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value);
    scheduleAutoSave();
  };

  // ── 6. Save Version & Restore Version Handlers ─────────────────────────────
  const handleSaveVersion = () => {
    if (!editor) return;
    const contentJson = toRootDoc(editor.getJSON() as TiptapJSON);
    createVersionMutation.mutate({
      documentId: initialDoc.id,
      title: title.trim() || DEFAULT_DOCUMENT_TITLE,
      content: contentJson,
      label: versionLabelInput.trim() || VERSION_LABELS.manual,
    });
  };

  const handleRestoreVersion = async (version: DocumentVersionItem) => {
    if (!editor) return;
    const currentContent = toRootDoc(editor.getJSON() as TiptapJSON);

    const result = await restoreVersionMutation.mutateAsync({
      documentId: initialDoc.id,
      versionId: version.id,
      currentTitle: title.trim() || DEFAULT_DOCUMENT_TITLE,
      currentContent,
    });

    // Apply restored snapshot through Tiptap -> Yjs so all connected peers
    // immediately receive the rollback in real time.
    editor.commands.setContent(result.restored.content, true);
    setTitle(result.restored.title);

    // Immediately persist the updated Yjs binary state alongside the restored JSON
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const yjsBase64 = uint8ArrayToBase64(Y.encodeStateAsUpdate(ydoc));
    saveStateMutation.mutate({
      id: initialDoc.id,
      title: result.restored.title,
      content: toRootDoc(result.restored.content),
      yjsState: yjsBase64,
    });

    await utils.collabDocs.get.invalidate({ id: initialDoc.id });
    toast.success(`Restored "${result.restored.label || "snapshot"}" and saved a backup of your previous draft.`);
    setHistoryOpen(false);
  };

  // ── 7. Toolbar Button Helper ───────────────────────────────────────────────
  const toolbarBtn = (active: boolean) =>
    `inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border-2 px-2.5 text-sm font-bold transition-colors ${
      active
        ? "border-[#881337] bg-[#881337] text-white shadow-xs"
        : "border-transparent bg-transparent text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:text-slate-200 dark:hover:border-slate-700 dark:hover:bg-slate-800"
    }`;

  const wordCount = editor?.storage.characterCount?.words?.() ?? 0;
  const charCount = editor?.storage.characterCount?.characters?.() ?? 0;

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-12">
      {/* ── Top Document Header (Editable Title + Peer Presence + Save Status) ── */}
      <div className="rounded-2xl border-2 border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 print:border-0 print:p-0 print:shadow-none">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          {/* Editable Document Title (visible in print as the document heading) */}
          <div className="min-w-0 flex-1">
            <label htmlFor="collab-doc-title" className="sr-only">
              Document Title
            </label>
            <input
              id="collab-doc-title"
              type="text"
              value={title}
              onChange={handleTitleChange}
              placeholder={DEFAULT_DOCUMENT_TITLE}
              className="w-full rounded-xl border-2 border-transparent bg-transparent px-2 py-1.5 text-2xl font-bold tracking-tight text-slate-900 transition-colors hover:border-slate-200 focus:border-[#881337] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#881337]/15 dark:text-white dark:hover:border-slate-700 dark:focus:bg-slate-950 print:px-0 print:text-3xl"
            />
          </div>

          {/* Right Controls: Save Status, Sync Status, Active Peers, Display Name */}
          <div className="no-print flex flex-wrap items-center gap-2.5">
            {/* Live Auto-Save Status Badge */}
            <span
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-sm font-semibold ${
                saveStatus === "saved"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : saveStatus === "saving"
                    ? "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-300"
                    : saveStatus === "error"
                      ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
                      : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300"
              }`}
            >
              {saveStatus === "saved" && <CheckCircle2 className="h-4 w-4" />}
              {saveStatus === "saving" && <LoaderCircle className="h-4 w-4 animate-spin" />}
              {saveStatus === "error" && <CloudOff className="h-4 w-4" />}
              {saveStatus === "saved"
                ? "Saved"
                : saveStatus === "saving"
                  ? "Saving..."
                  : saveStatus === "error"
                    ? "Save failed"
                    : "Unsaved changes"}
            </span>

            {/* Yjs WebSocket Sync Status Badge */}
            <span
              title={
                syncStatus === "connected"
                  ? `Connected to live sync server (${YJS_WEBSOCKET_URL})`
                  : `Live sync server offline (${YJS_WEBSOCKET_URL}). Run "pnpm collab:ws" to enable multi-user sync. Local edits still auto-save to PostgreSQL.`
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-sm font-semibold ${
                syncStatus === "connected"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {syncStatus === "connected" ? (
                <Wifi className="h-4 w-4" />
              ) : (
                <WifiOff className="h-4 w-4" />
              )}
              {syncStatus === "connected" ? "Live Sync On" : "Local Mode"}
            </span>

            {/* Clickable Active Peers & Cursor Name Popover (keeps header to 1 sleek row) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowPeersMenu((prev) => !prev)}
                aria-expanded={showPeersMenu}
                title="View active editors & edit your cursor name"
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-[#93c5fd] bg-[#e0f2fe]/80 px-3 py-1.5 text-sm font-bold text-[#1e3a5f] transition-colors hover:bg-[#e0f2fe] dark:border-blue-800 dark:bg-[#1e3a5f]/40 dark:text-blue-200"
              >
                <div className="flex -space-x-1.5">
                  {activePeers.slice(0, 4).map((peer) => (
                    <span
                      key={peer.clientId}
                      style={{ backgroundColor: peer.color }}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-white text-[11px] font-bold text-white dark:border-slate-900"
                    >
                      {peer.name.slice(0, 1).toUpperCase()}
                    </span>
                  ))}
                </div>
                <span>
                  {activePeers.length} live {showPeersMenu ? "▴" : "▾"}
                </span>
              </button>

              {showPeersMenu && (
                <div className="absolute right-0 top-full z-40 mt-2 w-72 rounded-2xl border-2 border-slate-200 bg-white p-4 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
                  <div className="space-y-3">
                    <div>
                      <label
                        htmlFor="collab-peer-name"
                        className="mb-1 flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300"
                      >
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: peerColor }}
                          aria-hidden="true"
                        />
                        Your cursor name
                      </label>
                      <input
                        id="collab-peer-name"
                        type="text"
                        value={peerName}
                        onChange={(e) => setPeerName(e.target.value)}
                        maxLength={40}
                        className="min-h-10 w-full rounded-xl border-2 border-slate-300 bg-white px-3 text-sm font-semibold text-slate-900 focus:border-[#881337] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>

                    <div className="border-t border-slate-200 pt-2.5 dark:border-slate-800">
                      <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                        Active Editors ({activePeers.length})
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {activePeers.map((peer) => (
                          <span
                            key={peer.clientId}
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: peer.color }}
                            />
                            {peer.name}
                            {peer.isSelf ? " (You)" : ""}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Main Editor Card (Sticky Toolbar + Prose Canvas + Word Counter) ── */}
      <div className="overflow-hidden rounded-2xl border-2 border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 print:border-0 print:shadow-none">
        {/* Sticky Formatting Toolbar */}
        <div className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b-2 border-slate-200 bg-slate-50/95 px-4 py-2.5 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
          <div className="flex flex-wrap items-center gap-1">
            {/* Text Marks */}
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleBold().run()}
              disabled={!editor}
              title="Bold (Ctrl+B)"
              aria-label="Bold"
              className={toolbarBtn(Boolean(editor?.isActive("bold")))}
            >
              <Bold className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleItalic().run()}
              disabled={!editor}
              title="Italic (Ctrl+I)"
              aria-label="Italic"
              className={toolbarBtn(Boolean(editor?.isActive("italic")))}
            >
              <Italic className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
              disabled={!editor}
              title="Underline (Ctrl+U)"
              aria-label="Underline"
              className={toolbarBtn(Boolean(editor?.isActive("underline")))}
            >
              <UnderlineIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleStrike().run()}
              disabled={!editor}
              title="Strikethrough"
              aria-label="Strikethrough"
              className={toolbarBtn(Boolean(editor?.isActive("strike")))}
            >
              <Strikethrough className="h-4 w-4" />
            </button>

            <span className="mx-1 h-6 w-px bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

            {/* Headings */}
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
              disabled={!editor}
              title="Heading 1"
              aria-label="Heading 1"
              className={toolbarBtn(Boolean(editor?.isActive("heading", { level: 1 })))}
            >
              <Heading1 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
              disabled={!editor}
              title="Heading 2"
              aria-label="Heading 2"
              className={toolbarBtn(Boolean(editor?.isActive("heading", { level: 2 })))}
            >
              <Heading2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
              disabled={!editor}
              title="Heading 3"
              aria-label="Heading 3"
              className={toolbarBtn(Boolean(editor?.isActive("heading", { level: 3 })))}
            >
              <Heading3 className="h-4 w-4" />
            </button>

            <span className="mx-1 h-6 w-px bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

            {/* Lists & Blocks */}
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
              disabled={!editor}
              title="Bullet List"
              aria-label="Bullet List"
              className={toolbarBtn(Boolean(editor?.isActive("bulletList")))}
            >
              <List className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
              disabled={!editor}
              title="Numbered List"
              aria-label="Numbered List"
              className={toolbarBtn(Boolean(editor?.isActive("orderedList")))}
            >
              <ListOrdered className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
              disabled={!editor}
              title="Blockquote"
              aria-label="Blockquote"
              className={toolbarBtn(Boolean(editor?.isActive("blockquote")))}
            >
              <Quote className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
              disabled={!editor}
              title="Code Block"
              aria-label="Code Block"
              className={toolbarBtn(Boolean(editor?.isActive("codeBlock")))}
            >
              <Code2 className="h-4 w-4" />
            </button>

            <span className="mx-1 h-6 w-px bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

            {/* Alignment (works in paragraphs & table cells) */}
            <button
              type="button"
              onClick={() => editor?.chain().focus().setTextAlign("left").run()}
              disabled={!editor}
              title="Align Left"
              aria-label="Align Left"
              className={toolbarBtn(Boolean(editor?.isActive({ textAlign: "left" })))}
            >
              <AlignLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().setTextAlign("center").run()}
              disabled={!editor}
              title="Align Center"
              aria-label="Align Center"
              className={toolbarBtn(Boolean(editor?.isActive({ textAlign: "center" })))}
            >
              <AlignCenter className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().setTextAlign("right").run()}
              disabled={!editor}
              title="Align Right"
              aria-label="Align Right"
              className={toolbarBtn(Boolean(editor?.isActive({ textAlign: "right" })))}
            >
              <AlignRight className="h-4 w-4" />
            </button>

            <span className="mx-1 h-6 w-px bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

            <button
              type="button"
              onClick={() => setShowTableLayout((prev) => !prev)}
              disabled={!editor}
              aria-expanded={showTableLayout}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border-2 px-3 text-sm font-bold transition-colors ${
                showTableLayout
                  ? "border-[#881337] bg-[#881337] text-white shadow-xs"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              }`}
            >
              <Table2 className="h-4 w-4" />
              Table Layout {showTableLayout ? "▴" : "▾"}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowFormTemplates((prev) => !prev)}
                disabled={!editor}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border-2 border-slate-300 bg-white px-3 text-sm font-bold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <FileSpreadsheet className="h-4 w-4 text-[#881337] dark:text-rose-400" />
                BSC Forms
              </button>
              {showFormTemplates && (
                <div className="absolute left-0 top-full z-30 mt-2 w-80 rounded-xl border-2 border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                  <p className="px-2.5 py-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                    Insert Editable Form Table
                  </p>
                  {BSC_FORM_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        editor?.chain().focus().insertContent(tpl.html).run();
                        setShowFormTemplates(false);
                      }}
                      className="w-full rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        {tpl.label}
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-400">
                        {tpl.description}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <span className="mx-1 h-6 w-px bg-slate-300 dark:bg-slate-700" aria-hidden="true" />

            {/* Yjs-Synced Undo / Redo */}
            <button
              type="button"
              onClick={() => editor?.chain().focus().undo().run()}
              disabled={!editor?.can().undo()}
              title="Undo (Yjs synced)"
              aria-label="Undo"
              className={`${toolbarBtn(false)} disabled:cursor-not-allowed disabled:opacity-40`}
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => editor?.chain().focus().redo().run()}
              disabled={!editor?.can().redo()}
              title="Redo (Yjs synced)"
              aria-label="Redo"
              className={`${toolbarBtn(false)} disabled:cursor-not-allowed disabled:opacity-40`}
            >
              <Redo2 className="h-4 w-4" />
            </button>
          </div>

          {/* Right Toolbar Actions: Save Version, History Drawer, Print/PDF */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowVersionPrompt((prev) => !prev)}
              disabled={!editor || createVersionMutation.isPending}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#881337] px-4 py-2 text-sm font-bold text-white shadow-xs transition-colors hover:bg-[#6b0f2b] disabled:opacity-50"
            >
              <BookmarkPlus className="h-4 w-4" />
              Save Version
            </button>

            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <History className="h-4 w-4" />
              History ({versions.length})
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Printer className="h-4 w-4" />
              Print / PDF
            </button>
          </div>
        </div>

        {/* Collapsible Word-Style Table Layout Drawer (only opens when "Table Layout" is toggled) */}
        {showTableLayout && editor && (
          <div className="no-print space-y-2.5 border-b-2 border-slate-200 bg-slate-100/90 px-4 py-3 text-xs font-bold dark:border-slate-800 dark:bg-slate-800/80">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-bold uppercase tracking-wider text-[#881337] dark:text-rose-400">
                Table Layout:
              </span>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowTablePicker((prev) => !prev)}
                  className="min-h-9 rounded-lg bg-[#881337] px-3 text-white hover:bg-[#6b0f2b]"
                >
                  + Insert Table ▾
                </button>
                {showTablePicker && (
                  <div className="absolute left-0 top-full z-30 mt-2 w-64 rounded-xl border-2 border-slate-200 bg-white p-3.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                    <div className="mb-2 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200">
                      <span>Pick Table Size</span>
                      <span className="text-[#881337] dark:text-rose-400">
                        {hoverGrid.rows} × {hoverGrid.cols}
                      </span>
                    </div>

                    {/* 8×8 Word-Style Hover Grid */}
                    <div className="grid grid-cols-8 gap-1">
                      {Array.from({ length: 64 }).map((_, idx) => {
                        const r = Math.floor(idx / 8) + 1;
                        const c = (idx % 8) + 1;
                        const active = r <= hoverGrid.rows && c <= hoverGrid.cols;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onMouseEnter={() => setHoverGrid({ rows: r, cols: c })}
                            onClick={() => {
                              editor
                                .chain()
                                .focus()
                                .insertTable({ rows: r, cols: c, withHeaderRow: includeHeaderRow })
                                .run();
                              setShowTablePicker(false);
                            }}
                            aria-label={`Insert ${r} by ${c} table`}
                            className={`h-5 w-5 rounded-sm border transition-colors ${
                              active
                                ? "border-[#881337] bg-[#881337]/80"
                                : "border-slate-300 bg-slate-50 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-800"
                            }`}
                          />
                        );
                      })}
                    </div>

                    {/* Custom Rows × Columns Inputs */}
                    <div className="mt-3 border-t border-slate-200 pt-2.5 dark:border-slate-700">
                      <p className="mb-1.5 text-[11px] font-semibold text-slate-500">
                        Or enter custom size (up to 30 × 12):
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={customRows}
                          onChange={(e) => setCustomRows(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
                          aria-label="Rows"
                          className="h-9 w-16 rounded-lg border-2 border-slate-300 bg-white px-2 text-center text-sm font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                        <span className="text-slate-500">×</span>
                        <input
                          type="number"
                          min={1}
                          max={12}
                          value={customCols}
                          onChange={(e) => setCustomCols(Math.max(1, Math.min(12, Number(e.target.value) || 1)))}
                          aria-label="Columns"
                          className="h-9 w-16 rounded-lg border-2 border-slate-300 bg-white px-2 text-center text-sm font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            editor
                              .chain()
                              .focus()
                              .insertTable({
                                rows: customRows,
                                cols: customCols,
                                withHeaderRow: includeHeaderRow,
                              })
                              .run();
                            setShowTablePicker(false);
                          }}
                          className="h-9 flex-1 rounded-lg bg-[#881337] px-2.5 text-xs font-bold text-white hover:bg-[#6b0f2b]"
                        >
                          Insert
                        </button>
                      </div>
                      <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={includeHeaderRow}
                          onChange={(e) => setIncludeHeaderRow(e.target.checked)}
                          className="h-4 w-4 accent-[#881337]"
                        />
                        Include header row
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {editor.isActive("table") ? (
                <>
                  <span className="mx-0.5 h-5 w-px bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
                  <TableIconButton
                    label="Insert Row Above"
                    onClick={() => editor.chain().focus().addRowBefore().run()}
                  >
                    <TableSvgIcon type="row-above" />
                  </TableIconButton>
                  <TableIconButton
                    label="Insert Row Below"
                    onClick={() => editor.chain().focus().addRowAfter().run()}
                  >
                    <TableSvgIcon type="row-below" />
                  </TableIconButton>
                  <TableIconButton
                    label="Delete Row"
                    onClick={() => editor.chain().focus().deleteRow().run()}
                  >
                    <TableSvgIcon type="row-del" />
                  </TableIconButton>

                  <span className="mx-0.5 h-5 w-px bg-slate-300 dark:bg-slate-600" aria-hidden="true" />

                  <TableIconButton
                    label="Insert Column Left"
                    onClick={() => editor.chain().focus().addColumnBefore().run()}
                  >
                    <TableSvgIcon type="col-left" />
                  </TableIconButton>
                  <TableIconButton
                    label="Insert Column Right"
                    onClick={() => editor.chain().focus().addColumnAfter().run()}
                  >
                    <TableSvgIcon type="col-right" />
                  </TableIconButton>
                  <TableIconButton
                    label="Delete Column"
                    onClick={() => editor.chain().focus().deleteColumn().run()}
                  >
                    <TableSvgIcon type="col-del" />
                  </TableIconButton>

                  <span className="mx-0.5 h-5 w-px bg-slate-300 dark:bg-slate-600" aria-hidden="true" />

                  <TableIconButton
                    label="Merge Cells"
                    disabled={!editor.can().mergeCells()}
                    onClick={() => editor.chain().focus().mergeCells().run()}
                  >
                    <TableSvgIcon type="merge" />
                  </TableIconButton>
                  <TableIconButton
                    label="Split Cell"
                    disabled={!editor.can().splitCell()}
                    onClick={() => editor.chain().focus().splitCell().run()}
                  >
                    <TableSvgIcon type="split" />
                  </TableIconButton>
                  <TableIconButton
                    label="Toggle Header Row"
                    onClick={() => editor.chain().focus().toggleHeaderRow().run()}
                  >
                    <TableSvgIcon type="header-row" />
                  </TableIconButton>
                  <TableIconButton
                    label="Toggle Header Column"
                    onClick={() => editor.chain().focus().toggleHeaderColumn().run()}
                  >
                    <TableSvgIcon type="header-col" />
                  </TableIconButton>

                  <TableIconButton
                    label="Delete Table"
                    danger
                    onClick={() => editor.chain().focus().deleteTable().run()}
                  >
                    <Trash2 className="h-4 w-4" />
                  </TableIconButton>
                </>
              ) : (
                <span className="ml-2 text-xs font-medium text-slate-600 dark:text-slate-400">
                  Click inside any table cell to edit rows, columns, merging, or cell shading.
                </span>
              )}
            </div>

            {editor.isActive("table") && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                    Cell Shading:
                  </span>
                  {CELL_SHADING_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.label}
                      type="button"
                      title={swatch.label}
                      aria-label={swatch.label}
                      onClick={() =>
                        editor
                          .chain()
                          .focus()
                          .setCellAttribute("backgroundColor", swatch.value)
                          .run()
                      }
                      style={{ backgroundColor: swatch.preview }}
                      className="h-7 w-7 rounded-md border-2 border-slate-400 transition-transform hover:scale-110 focus:border-[#881337] focus:outline-none dark:border-slate-500"
                    />
                  ))}
                </div>
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Tip: Drag any column border to resize · Drag across cells to select &amp; merge · Press Tab to move cells
                </span>
              </div>
            )}
          </div>
        )}

        {/* Optional Snapshot Label Bar when "Save Version" is clicked */}
        {showVersionPrompt && (
          <div className="no-print flex flex-wrap items-center gap-3 border-b-2 border-slate-200 bg-rose-50/70 px-5 py-3 dark:border-slate-800 dark:bg-rose-950/20">
            <label htmlFor="version-label-input" className="text-sm font-bold text-slate-800 dark:text-slate-200">
              Snapshot note (optional):
            </label>
            <input
              id="version-label-input"
              type="text"
              value={versionLabelInput}
              onChange={(e) => setVersionLabelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSaveVersion();
                }
              }}
              placeholder="e.g., Ready for BAC Review"
              className="min-h-11 flex-1 min-w-[220px] rounded-xl border-2 border-slate-300 bg-white px-3.5 text-base text-slate-900 focus:border-[#881337] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
            <button
              type="button"
              onClick={handleSaveVersion}
              disabled={createVersionMutation.isPending}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#881337] px-5 text-sm font-bold text-white hover:bg-[#6b0f2b] disabled:opacity-50"
            >
              {createVersionMutation.isPending && (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              )}
              Confirm Save
            </button>
            <button
              type="button"
              onClick={() => setShowVersionPrompt(false)}
              className="inline-flex min-h-11 items-center rounded-xl border-2 border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Editor Canvas */}
        <div className="collab-editor-canvas bg-white dark:bg-slate-900">
          {!editor ? (
            <div className="flex min-h-[460px] items-center justify-center gap-2 text-base text-slate-500">
              <LoaderCircle className="h-5 w-5 animate-spin text-[#881337]" />
              Initializing collaborative editor...
            </div>
          ) : (
            <EditorContent editor={editor} />
          )}
        </div>

        {/* Footer: Word & Character Counter */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t-2 border-slate-200 bg-slate-50/80 px-6 py-3 text-sm font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400">
          <div className="flex items-center gap-4">
            <span>
              <strong className="text-slate-900 dark:text-white">{wordCount}</strong>{" "}
              {wordCount === 1 ? "word" : "words"}
            </span>
            <span>
              <strong className="text-slate-900 dark:text-white">{charCount}</strong>{" "}
              {charCount === 1 ? "character" : "characters"}
            </span>
          </div>
          <span>Auto-saves 2 seconds after typing stops</span>
        </div>
      </div>

      {/* Slide-Over Version History Drawer */}
      <VersionHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        versions={versions}
        isRestoring={restoreVersionMutation.isPending}
        onRestore={handleRestoreVersion}
      />
    </div>
  );
};

export default CollaborativeEditor;
