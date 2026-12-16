/**
 * Collaborative Documents: tRPC procedures.
 *
 * ProcureWise runs on Vite + Express + tRPC, not Next.js, so these procedures
 * do the job the original spec gave to Next.js Server Actions:
 *
 *   Next.js Server Action      ->  tRPC procedure (client hook)
 *   ----------------------------------------------------------------------
 *   page.tsx data fetch        ->  collabDocs.get      (useQuery)
 *   saveDocumentState          ->  collabDocs.saveState (useMutation)
 *   createDocumentVersion      ->  collabDocs.createVersion
 *   restoreDocumentVersion     ->  collabDocs.restoreVersion
 *   revalidatePath(...)        ->  utils.collabDocs.*.invalidate() on the client
 *
 * Every procedure is `protectedProcedure`, so only signed-in users can read
 * or write documents.
 */
import { TRPCError } from "@trpc/server";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { documents, documentVersions, users } from "../drizzle/schema";
import { DEFAULT_DOCUMENT_TITLE, VERSION_LABELS, type TiptapJSON } from "../shared/collabDocs";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { notifyUsers, sendNotification } from "./utils/notify";

// ─── Validation helpers ──────────────────────────────────────────────────────

/** A Tiptap JSON document must at least be an object with `type: "doc"`. */
const tiptapJsonSchema = z
  .object({ type: z.literal("doc") })
  .passthrough()
  .transform((value) => value as TiptapJSON);

const documentIdSchema = z.string().uuid("Invalid document link.");

/** Titles are trimmed. A blank title falls back to "Untitled Document". */
const titleSchema = z
  .string()
  .max(200, "Title must be 200 characters or fewer.")
  .transform((value) => value.trim() || DEFAULT_DOCUMENT_TITLE);

/** base64 Yjs state. Capped at about 20 MB so one request can't exhaust memory. */
const yjsStateSchema = z.string().max(20 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/, "Invalid Yjs state encoding.");

async function requireDb() {
  const db = await getDb();
  if (!db) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The document database is not available right now." });
  }
  return db;
}

async function requireDocument(db: Awaited<ReturnType<typeof requireDb>>, id: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) {
    // tRPC's version of Next.js `notFound()`. The page shows a 404 state.
    throw new TRPCError({ code: "NOT_FOUND", message: "This document does not exist or was deleted." });
  }
  return doc;
}

// ─── Router ──────────────────────────────────────────────────────────────────

export const collabDocsRouter = router({
  /** All documents, most recently edited first (for the /docs index page). */
  list: protectedProcedure.query(async () => {
    const db = await requireDb();
    return db
      .select({ id: documents.id, title: documents.title, createdAt: documents.createdAt, updatedAt: documents.updatedAt })
      .from(documents)
      .orderBy(desc(documents.updatedAt));
  }),

  /** Creates an empty document and returns its id so the client can navigate to it. */
  create: protectedProcedure
    .input(z.object({ title: titleSchema.optional() }).optional())
    .mutation(async ({ input }) => {
      const db = await requireDb();
      const [created] = await db
        .insert(documents)
        .values({ title: input?.title ?? DEFAULT_DOCUMENT_TITLE })
        .returning({ id: documents.id });
      return created;
    }),

  /**
   * One document and its version history (newest first).
   * Equivalent to the Server Component fetch in `app/docs/[id]/page.tsx`.
   */
  get: protectedProcedure.input(z.object({ id: documentIdSchema })).query(async ({ input }) => {
    const db = await requireDb();
    const doc = await requireDocument(db, input.id);
    const versions = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, input.id))
      .orderBy(desc(documentVersions.createdAt));
    return { document: doc, versions };
  }),

  /**
   * saveDocumentState: called by the debounced auto-save (2 s after typing
   * stops). It persists both representations:
   *   • content  – Tiptap JSON (for search, exports and previews)
   *   • yjsState – base64 CRDT state, so the next load merges instead of
   *                duplicating text
   */
  saveState: protectedProcedure
    .input(
      z.object({
        id: documentIdSchema,
        title: titleSchema.optional(),
        content: tiptapJsonSchema.optional(),
        yjsState: yjsStateSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await requireDb();
      const [updated] = await db
        .update(documents)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.content !== undefined ? { content: input.content } : {}),
          ...(input.yjsState !== undefined ? { yjsState: input.yjsState } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(documents.id, input.id))
        .returning({ id: documents.id, title: documents.title, updatedAt: documents.updatedAt });
      if (!updated) throw new TRPCError({ code: "NOT_FOUND", message: "This document does not exist or was deleted." });
      return updated;
    }),

  /** createDocumentVersion: adds a snapshot row (the "Save Version" button). */
  createVersion: protectedProcedure
    .input(
      z.object({
        documentId: documentIdSchema,
        title: titleSchema,
        content: tiptapJsonSchema,
        label: z.string().trim().max(120).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      await requireDocument(db, input.documentId);
      const versionLabel = input.label || VERSION_LABELS.manual;
      const [version] = await db
        .insert(documentVersions)
        .values({
          documentId: input.documentId,
          title: input.title,
          content: input.content,
          label: versionLabel,
        })
        .returning();

      // Sample real-time notification integration:
      // 1) Confirm snapshot to the author, and
      // 2) Notify other institutional collaborators/officers with a deep link.
      try {
        const actorName = ctx.user.name || ctx.user.email || "A colleague";
        const linkUrl = `/docs/${input.documentId}`;

        await sendNotification({
          db,
          userId: ctx.user.id,
          type: "document",
          title: "Document Version Saved",
          message: `Snapshot "${versionLabel}" saved for "${input.title}".`,
          linkUrl,
        });

        const peers = await db.select({ id: users.id }).from(users).limit(50);
        await notifyUsers({
          db,
          userIds: peers.map((u) => u.id),
          excludeUserId: ctx.user.id,
          type: "document",
          title: "Document Snapshot Created",
          message: `${actorName} saved version "${versionLabel}" on "${input.title}".`,
          linkUrl,
        });
      } catch (err) {
        console.warn("[collabDocs.createVersion] Non-blocking notification error:", err);
      }

      return version;
    }),

  /**
   * restoreDocumentVersion:
   *   1. Saves a backup snapshot of the *current* editor content first, so a
   *      restore is never destructive.
   *   2. Writes the selected version's content and title onto the document row.
   *   3. Returns the version. The client then calls
   *      `editor.commands.setContent(version.content)`, which goes through Yjs,
   *      so every connected peer sees the rollback live.
   *
   * The backup and the overwrite run in one transaction, so they either both
   * happen or neither does.
   */
  restoreVersion: protectedProcedure
    .input(
      z.object({
        documentId: documentIdSchema,
        versionId: z.string().uuid(),
        currentTitle: titleSchema,
        currentContent: tiptapJsonSchema,
      })
    )
    .mutation(async ({ input }) => {
      const db = await requireDb();
      return db.transaction(async (tx) => {
        const [target] = await tx
          .select()
          .from(documentVersions)
          .where(eq(documentVersions.id, input.versionId))
          .limit(1);
        if (!target || target.documentId !== input.documentId) {
          throw new TRPCError({ code: "NOT_FOUND", message: "That version no longer exists for this document." });
        }

        const [backup] = await tx
          .insert(documentVersions)
          .values({
            documentId: input.documentId,
            title: input.currentTitle,
            content: input.currentContent,
            label: VERSION_LABELS.restoreBackup,
          })
          .returning();

        await tx
          .update(documents)
          .set({ title: target.title, content: target.content, updatedAt: sql`now()` })
          .where(eq(documents.id, input.documentId));

        return { restored: target, backup };
      });
    }),
});
