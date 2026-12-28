import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { and, desc, eq, ilike, inArray, isNull, like, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { abstractsOfCanvass, appPpmpEntries, auditTrails, bacTransmittals, bestValuePolicies, bestValuePolicyCriteria, budgetAllotments, deliveryReceipts, formTemplates, historicalPrices, InsertUser, lettersOfNotice, mcdmRecommendations, objectsOfExpenditure, offices, pmrHistoricalRecords, pmrLogs, preCanvassQuotes, preCanvasses, procurementCatalogFavorites, procurementCatalogItems, procurementCatalogSavedItems, procurementDocuments, procurementSettings, procurementSignatories, purchaseOrders, purchaseRequestDecisions, purchaseRequestItems, purchaseRequests, quotationAbstracts, rfqNumberAssignments, rfqs, supplierEvaluationApprovals, supplierEvaluations, supplierQuotations, suppliers, supplierTagAssignments, supplierTags, testRecordArchives, User, users, workflowCorrections, workflowNotifications } from "../drizzle/schema";
import { areUnitsCompatible, countValidPreCanvassQuotes, detectMixedCategories, getEmployeePrStatus, getValidPreCanvassQuotes, hasRequiredSupplierQuotations, isValidPreCanvassQuote, MAX_PRE_CANVASS_QUOTES, MIN_PRE_CANVASS_QUOTES, normalizeProcurementRole, OFFICIAL_ROLE_LABELS, roleCanAct, selectLowestCompliantQuote, type ProcurementRole, type PrStatus } from "../shared/procurementRules";
import { ENV } from "./_core/env";
import { validatePoBudgetGeneration, validatePrBudgetSubmission } from "./procurementValidation";
import { storagePut } from "./storage";
import { BEST_VALUE_CRITERIA, BEST_VALUE_POLICY_CODE, validateBestValueCriteria, type BestValueCriterionWeight } from "../shared/bestValuePolicy";
import { deriveSupplierEvaluationSummary, validateSupplierEvaluationResponses, type SupplierEvaluationAudience } from "../shared/supplierEvaluationForm";
import { INSTITUTIONAL_OFFICES } from "../shared/institutionalOffices";
import { sendPrSubmissionNotifications, validatePpmpFileUpload, sendWorkflowNotificationEmail, registerEmailSettingsResolver } from "./services/emailService";
import { sendNotification } from "./utils/notify";
import type { NotificationType } from "../drizzle/schema";

let _db: ReturnType<typeof drizzle> | null = null;
let _pool: Pool | null = null;
type ProcurementWorkflowOptions = { db?: ReturnType<typeof drizzle>; recordAudit?: typeof writeAuditEvent; notifyRoleGroup?: typeof notifyRoles };
type UserUpsertOptions = { db?: ReturnType<typeof drizzle> | null };
type OperationalServiceOptions = { db?: ReturnType<typeof drizzle>; recordAudit?: typeof writeAuditEvent; putDocument?: typeof storagePut; notifyUser?: typeof createWorkflowNotification; notifyRoleGroup?: typeof notifyRoles };
type DocumentEntityType = "app_ppmp_entry" | "purchase_request" | "pre_canvass" | "pre_canvass_quote" | "abstract_of_canvass" | "purchase_order" | "delivery_receipt" | "pmr_log";
type WorkflowNotificationKind = "action_required" | "status_change" | "correction" | "document";

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const TEST_ONLY_PREFIX = "TEST ONLY —";
const PERMITTED_DOCUMENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/msword",
  "application/vnd.ms-excel",
]);

export function validateProcurementDocumentUpload(
  mimeType: string,
  byteLength: number,
  documentType?: string,
  originalFileName?: string
) {
  if (documentType && /ppmp/i.test(documentType)) {
    const ppmpCheck = validatePpmpFileUpload({
      originalFileName: originalFileName || "ppmp.pdf",
      mimeType,
      byteLength,
    });
    if (!ppmpCheck.valid) {
      return ppmpCheck.error ?? "File not accepted. Please upload only official PDF or Excel (.xlsx, .xls) files under 10MB.";
    }
  }
  if (!PERMITTED_DOCUMENT_TYPES.has(mimeType)) return "Only PDF, JPG, PNG, DOC, DOCX, XLS, and XLSX procurement documents may be attached.";
  if (!byteLength || byteLength > MAX_DOCUMENT_BYTES) return "Document uploads must be between 1 byte and 10 MB.";
  return null;
}

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcards (%, _, \) to prevent wildcard injection
 * and expensive full-table pattern matching in search queries.
 */
export function escapeSqlLike(pattern: string): string {
  return pattern.replace(/[%_\\]/g, "\\$&");
}

export function isEligibleTestOnlyPackage(input: { description?: string | null; fundSource?: string | null; remarks?: string | null; officeCode?: string | null; objectCode?: string | null }) {
  return Boolean(
    input.description?.startsWith(TEST_ONLY_PREFIX)
    && input.fundSource?.startsWith(TEST_ONLY_PREFIX)
    && input.remarks?.includes("non-operational test record")
    && input.officeCode?.startsWith("TEST-")
    && input.objectCode?.startsWith("TEST-")
  );
}

export function describePreCanvassHandoff(hasOpenCorrections: boolean) {
  return hasOpenCorrections
    ? { title: "Pre-Canvass resubmitted", body: "An End-User has resubmitted a returned Pre-Canvass package for review." }
    : { title: "Pre-Canvass awaiting review", body: "An End-User has forwarded a complete three-supplier Pre-Canvass package for review." };
}

export function calculateMcdmScores(quotes: Array<{ supplierId: number; totalPrice: string | number; deliveryDays: number; isCompliant: number }>) {
  const compliantQuotes = quotes.filter((quote) => quote.isCompliant === 1);
  if (!compliantQuotes.length) return [];
  const lowestPrice = Math.min(...compliantQuotes.map((quote) => Number(quote.totalPrice)));
  const fastestDelivery = Math.min(...compliantQuotes.map((quote) => quote.deliveryDays));
  return compliantQuotes.map((quote) => {
    const priceScore = (lowestPrice / Number(quote.totalPrice)) * 60;
    const deliveryScore = fastestDelivery === 0 ? 20 : (fastestDelivery / Math.max(quote.deliveryDays, 1)) * 20;
    return { quote, priceScore, deliveryScore, complianceScore: 20, totalScore: priceScore + deliveryScore + 20 };
  }).sort((left, right) => right.totalScore - left.totalScore || Number(left.quote.totalPrice) - Number(right.quote.totalPrice));
}

export function extractSupabaseProjectRef(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    const hostMatch = url.hostname.match(/^(?:db\.)?([a-z0-9]{20})\.supabase\.co$/i);
    if (hostMatch) return hostMatch[1].toLowerCase();
    const userMatch = url.username.match(/^postgres\.([a-z0-9]{20})$/i);
    if (userMatch) return userMatch[1].toLowerCase();
  } catch {
    // not a full URL
  }
  const match = trimmed.match(/([a-z0-9]{20})/i);
  return match ? match[1].toLowerCase() : null;
}

export type ResolvedDatabaseConfig = {
  connectionString: string | null;
  source: string | null;
  projectRef: string | null;
  authProjectRef: string | null;
  isProjectMatched: boolean | null;
};

export function resolveDatabaseConnectionString(): ResolvedDatabaseConfig {
  const authUrl =
    process.env.VITE_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL;
  const authProjectRef = extractSupabaseProjectRef(authUrl);

  const candidates = [
    { name: "SUPABASE_DATABASE_URL", value: process.env.SUPABASE_DATABASE_URL || "", projectRef: extractSupabaseProjectRef(process.env.SUPABASE_DATABASE_URL) },
    { name: "DATABASE_URL", value: process.env.DATABASE_URL || "", projectRef: extractSupabaseProjectRef(process.env.DATABASE_URL) },
    { name: "POSTGRES_URL", value: process.env.POSTGRES_URL || "", projectRef: extractSupabaseProjectRef(process.env.POSTGRES_URL) },
    { name: "POSTGRES_PRISMA_URL", value: process.env.POSTGRES_PRISMA_URL || "", projectRef: extractSupabaseProjectRef(process.env.POSTGRES_PRISMA_URL) },
  ].filter((c) => Boolean(c.value.trim()));

  if (candidates.length === 0) {
    return {
      connectionString: null,
      source: null,
      projectRef: null,
      authProjectRef,
      isProjectMatched: null,
    };
  }

  // If Auth project is known, prioritize candidate whose project ref matches Auth
  if (authProjectRef) {
    const matching = candidates.find((c) => c.projectRef === authProjectRef);
    if (matching) {
      return {
        connectionString: matching.value.trim(),
        source: matching.name,
        projectRef: matching.projectRef,
        authProjectRef,
        isProjectMatched: true,
      };
    }
  }

  // Fallback to first configured variable
  const chosen = candidates[0];
  const isProjectMatched = authProjectRef && chosen.projectRef ? authProjectRef === chosen.projectRef : null;
  return {
    connectionString: chosen.value.trim(),
    source: chosen.name,
    projectRef: chosen.projectRef,
    authProjectRef,
    isProjectMatched,
  };
}

export type DiagnosticErrorCategory =
  | "MISSING_CONFIG"
  | "AUTH_FAILED"
  | "TENANT_NOT_FOUND"
  | "HOST_UNREACHABLE"
  | "TIMEOUT"
  | "SCHEMA_ERROR"
  | "UNKNOWN";

export type DatabaseDiagnostics = {
  configured: boolean;
  source: string | null;
  authProjectRef: string | null;
  dbProjectRef: string | null;
  isProjectMatched: boolean | null;
  host: string | null;
  port: number | null;
  isPooler: boolean;
  connectivity: boolean;
  latencyMs?: number;
  usersTableExists?: boolean;
  usersCount?: number;
  error?: {
    category: DiagnosticErrorCategory;
    code?: string;
    message: string;
  };
};

export async function testDatabaseConnectivity(): Promise<DatabaseDiagnostics> {
  const { connectionString, source, projectRef, authProjectRef, isProjectMatched } = resolveDatabaseConnectionString();

  if (!connectionString) {
    return {
      configured: false,
      source: null,
      authProjectRef,
      dbProjectRef: null,
      isProjectMatched: null,
      host: null,
      port: null,
      isPooler: false,
      connectivity: false,
      error: {
        category: "MISSING_CONFIG",
        message: "No database connection string found. Expected SUPABASE_DATABASE_URL or DATABASE_URL.",
      },
    };
  }

  let host: string | null = null;
  let port: number | null = null;
  let isPooler = false;

  try {
    const parsed = new URL(connectionString);
    host = parsed.hostname;
    port = parsed.port ? parseInt(parsed.port, 10) : 5432;
    isPooler = host.includes("pooler.supabase.com") || port === 6543;
  } catch {
    // connection string format fallback
  }

  const client = new Pool({
    connectionString,
    ssl: connectionString.startsWith("postgres") ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 7000,
  });

  const start = Date.now();
  try {
    const conn = await client.connect();
    const pingRes = await conn.query("SELECT 1 as ping");
    const latencyMs = Date.now() - start;

    if (!pingRes.rows[0]) {
      conn.release();
      await client.end();
      return {
        configured: true,
        source,
        authProjectRef,
        dbProjectRef: projectRef,
        isProjectMatched,
        host,
        port,
        isPooler,
        connectivity: false,
        latencyMs,
        error: { category: "UNKNOWN", message: "Database ping returned no response." },
      };
    }

    const tableRes = await conn.query("SELECT to_regclass('procurewise.users') as regclass");
    const usersTableExists = Boolean(tableRes.rows[0]?.regclass);

    let usersCount = 0;
    if (usersTableExists) {
      const countRes = await conn.query("SELECT count(*) as count FROM procurewise.users");
      usersCount = Number(countRes.rows[0]?.count ?? 0);
    }

    conn.release();
    await client.end();

    return {
      configured: true,
      source,
      authProjectRef,
      dbProjectRef: projectRef,
      isProjectMatched,
      host,
      port,
      isPooler,
      connectivity: true,
      latencyMs,
      usersTableExists,
      usersCount,
      error: !usersTableExists
        ? { category: "SCHEMA_ERROR", message: "Table procurewise.users was not found in the database." }
        : undefined,
    };
  } catch (err: unknown) {
    try { await client.end(); } catch {}
    const latencyMs = Date.now() - start;
    const rawMsg = err instanceof Error ? err.message : String(err);
    const cause = err instanceof Error && "cause" in err ? (err.cause as Record<string, unknown> | undefined) : undefined;
    const causeMsg = typeof cause?.message === "string" ? cause.message : "";
    const code = typeof (err as { code?: string })?.code === "string"
      ? (err as { code: string }).code
      : typeof cause?.code === "string"
        ? cause.code
        : undefined;

    const fullErr = `${rawMsg} ${causeMsg} ${code ?? ""}`.toLowerCase();

    let category: DiagnosticErrorCategory = "UNKNOWN";
    let message = "Database connection failed.";

    if (code === "28P01" || fullErr.includes("password authentication failed")) {
      category = "AUTH_FAILED";
      message = "PostgreSQL password authentication failed. Check database password in connection string.";
    } else if (code === "XX000" || fullErr.includes("tenant") || fullErr.includes("not found")) {
      category = "TENANT_NOT_FOUND";
      message = "Supabase project tenant not found on pooler. Check that the project reference in username matches an existing active project.";
    } else if (code === "ECONNREFUSED" || fullErr.includes("econnrefused")) {
      category = "HOST_UNREACHABLE";
      message = "Database connection refused by host. Verify database host and port.";
    } else if (code === "ETIMEDOUT" || fullErr.includes("timeout") || fullErr.includes("etimedout")) {
      category = "TIMEOUT";
      message = "Database connection timed out. Check network routing and pooler host.";
    } else {
      message = rawMsg.replace(/:\/\/[^:@]+:[^@]+@/, "://***:***@");
    }

    return {
      configured: true,
      source,
      authProjectRef,
      dbProjectRef: projectRef,
      isProjectMatched,
      host,
      port,
      isPooler,
      connectivity: false,
      latencyMs,
      error: { category, code, message },
    };
  }
}

export async function getDb() {
  const { connectionString, source, projectRef, authProjectRef, isProjectMatched } = resolveDatabaseConnectionString();
  if (!_db && connectionString) {
    try {
      if (isProjectMatched === false) {
        console.warn(
          `[Database] Project mismatch detected: Auth project is ${authProjectRef}, but ${source} references ${projectRef}. User lookup may fail if projects differ.`
        );
      }
      _pool = new Pool({
        connectionString,
        ssl: connectionString.startsWith("postgres") ? { rejectUnauthorized: false } : undefined,
        max: process.env.NODE_ENV === "production" ? 3 : 5,
        connectionTimeoutMillis: 10000,
        idleTimeoutMillis: 30000,
      });
      _pool.on("error", (err) => {
        console.error("[Database Pool] Unexpected background error on idle client:", err.message);
      });
      _db = drizzle(_pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser, options?: UserUpsertOptions): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = options?.db ?? await getDb();
  if (!db) return;
  const values: InsertUser = { openId: user.openId, lastSignedIn: new Date() };
  const updateSet: Record<string, unknown> = { lastSignedIn: new Date() };
  (["name", "email", "loginMethod"] as const).forEach((field) => {
    if (user[field] !== undefined) {
      values[field] = user[field];
      updateSet[field] = user[field] ?? null;
    }
  });
  if (user.role) {
    values.role = user.role;
    updateSet.role = user.role;
  } else {
    // Explicitly provision new OAuth identities as End-Users while preserving any existing assigned role on later sign-ins.
    values.role = "end_user";
  }
  await db.insert(users).values(values).onConflictDoUpdate({ target: users.openId, set: updateSet });
}

/**
 * Maps a verified Supabase identity to the existing ProcureWise user row. An
 * existing matching email keeps its user ID and role, so its procurement
 * records stay connected after the external-auth conversion.
 */
export async function upsertSupabaseAuthUser(input: { openId: string; email: string | null; name: string | null; officeName?: string | null }): Promise<User> {
  const db = await requireDb();
  const normalizedEmail = input.email?.trim().toLowerCase() ?? null;
  const existingByOpenId = await db.select().from(users).where(eq(users.openId, input.openId)).limit(1);
  const existingByEmail = !existingByOpenId[0] && normalizedEmail
    ? await db.select().from(users).where(sql`lower(trim(${users.email})) = ${normalizedEmail}`).limit(1)
    : [];
  const existing = existingByOpenId[0] ?? existingByEmail[0];

  if (existing) {
    const updateValues = {
      openId: input.openId,
      email: normalizedEmail ?? existing.email,
      name: input.name ?? existing.name,
      officeName: input.officeName !== undefined ? (input.officeName?.trim() || null) : existing.officeName,
      loginMethod: "supabase",
      lastSignedIn: new Date(),
    };
    const [updated] = await db.update(users).set(updateValues).where(eq(users.id, existing.id)).returning();
    if (!updated) throw new Error("The existing ProcureWise user could not be updated.");
    return updated;
  }

  const insertValues = {
    openId: input.openId,
    email: normalizedEmail,
    name: input.name,
    officeName: input.officeName !== undefined ? (input.officeName?.trim() || null) : null,
    loginMethod: "supabase",
    lastSignedIn: new Date(),
    role: "end_user" as const,
  };
  try {
    const [created] = await db.insert(users).values(insertValues).returning();
    if (!created) throw new Error("The Supabase Auth user could not be provisioned.");
    return created;
  } catch (err: unknown) {
    const retry = await db.select().from(users).where(eq(users.openId, input.openId)).limit(1);
    if (retry[0]) return retry[0];
    throw err;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0];
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const normalizedEmail = email.trim().toLowerCase();
  const result = await db.select().from(users).where(sql`lower(trim(${users.email})) = ${normalizedEmail}`).limit(1);
  return result[0];
}

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable. Configure the database before processing procurement records.");
  return db;
}

export async function writeAuditEvent(input: { entityType: string; entityId: number; action: string; performedById: number; performedByRole: ProcurementRole; details?: Record<string, unknown> }) {
  const db = await requireDb();
  await db.insert(auditTrails).values({ ...input, details: input.details ?? null });
}

export async function ensureInstitutionalOfficesSeeded() {
  const db = await requireDb();
  try {
    const existing = await db.select({ code: offices.code }).from(offices);
    const existingCodes = new Set(existing.map((r) => r.code.toUpperCase()));
    for (const item of INSTITUTIONAL_OFFICES) {
      if (!existingCodes.has(item.code.toUpperCase())) {
        await db.insert(offices).values({
          code: item.code,
          name: item.name,
          isActive: 1,
        }).onConflictDoNothing();
        existingCodes.add(item.code.toUpperCase());
      }
    }
  } catch (err) {
    console.error("Failed to seed institutional offices:", err);
  }
}

export async function getSystemEmailSettings() {
  const db = await getDb();
  const dbConfig: Record<string, string> = {};
  if (db) {
    try {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS procurewise.system_email_config (
          key text PRIMARY KEY,
          value text NOT NULL
        )
      `);
      const rows = await db.execute(sql`SELECT key, value FROM procurewise.system_email_config`);
      for (const row of rows.rows as Array<{ key: string; value: string }>) {
        dbConfig[row.key] = row.value;
      }
    } catch {
      // Table creation or read failed gracefully
    }
  }

  const resendApiKey = dbConfig.resend_api_key || process.env.RESEND_API_KEY?.trim() || "";
  const brevoApiKey = dbConfig.brevo_api_key || process.env.BREVO_API_KEY?.trim() || "";
  const smtpHost = dbConfig.smtp_host || process.env.SMTP_HOST?.trim() || "";
  const smtpPort = Number(dbConfig.smtp_port || process.env.SMTP_PORT || "465");
  const smtpUser = dbConfig.smtp_user || process.env.SMTP_USER?.trim() || "";
  const smtpPass = dbConfig.smtp_pass || process.env.SMTP_PASS?.trim() || "";
  const smtpFrom = dbConfig.smtp_from || process.env.SMTP_FROM?.trim() || (smtpUser ? `Batanes State College ProcureWise <${smtpUser}>` : "Batanes State College ProcureWise <no-reply@bsc.edu.ph>");

  const isConfigured = Boolean(resendApiKey || brevoApiKey || (smtpHost && smtpUser && smtpPass));
  let provider = "none";
  if (resendApiKey) provider = "Resend API";
  else if (brevoApiKey) provider = "Brevo API";
  else if (smtpHost) provider = `SMTP (${smtpHost}:${smtpPort})`;

  return {
    resendApiKey,
    brevoApiKey,
    smtpHost,
    smtpPort,
    smtpUser,
    smtpPass,
    smtpFrom,
    isConfigured,
    provider,
  };
}

export async function updateSystemEmailSettings(input: {
  resendApiKey?: string;
  brevoApiKey?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
}) {
  const db = await requireDb();
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS procurewise.system_email_config (
      key text PRIMARY KEY,
      value text NOT NULL
    )
  `);

  const pairs: [string, string | undefined][] = [
    ["resend_api_key", input.resendApiKey],
    ["brevo_api_key", input.brevoApiKey],
    ["smtp_host", input.smtpHost],
    ["smtp_port", input.smtpPort !== undefined ? String(input.smtpPort) : undefined],
    ["smtp_user", input.smtpUser],
    ["smtp_pass", input.smtpPass],
    ["smtp_from", input.smtpFrom],
  ];

  for (const [k, v] of pairs) {
    if (v !== undefined) {
      if (v.trim() === "") {
        await db.execute(sql`DELETE FROM procurewise.system_email_config WHERE key = ${k}`);
      } else {
        await db.execute(sql`
          INSERT INTO procurewise.system_email_config (key, value)
          VALUES (${k}, ${v.trim()})
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        `);
      }
    }
  }
}

// Connect the database email settings resolver to the email service
registerEmailSettingsResolver(getSystemEmailSettings);

export async function getWorkspaceSetup() {
  const db = await requireDb();
  // Ensure default institutional offices exist
  try {
    await ensureInstitutionalOfficesSeeded();
  } catch (err) {
    console.error("Failed to verify/seed institutional offices:", err);
  }

  const [officeRows, objectRows, supplierRows, allotmentRows, settingsRows] = await Promise.all([
    db.select().from(offices).where(eq(offices.isActive, 1)),
    db.select().from(objectsOfExpenditure).where(eq(objectsOfExpenditure.isActive, 1)),
    db.select().from(suppliers).where(eq(suppliers.isActive, 1)),
    db.select().from(budgetAllotments).where(eq(budgetAllotments.fiscalYear, new Date().getFullYear())),
    db.select().from(procurementSettings).limit(1),
  ]);
  const settings = settingsRows[0] ?? null;
  const signatoriesReady = Boolean(settings?.authorizedOfficialName && settings?.authorizedOfficialDesignation && settings?.chiefAccountantName);
  return {
    offices: officeRows,
    objectsOfExpenditure: objectRows,
    suppliers: supplierRows,
    settings,
    readiness: [
      { key: "offices", label: "Requesting office", complete: officeRows.length > 0, detail: officeRows.length ? `${officeRows.length} active office record(s)` : "Add at least one requesting office." },
      { key: "objects", label: "Object of expenditure", complete: objectRows.length > 0, detail: objectRows.length ? `${objectRows.length} active expenditure object(s)` : "Add at least one expenditure object." },
      { key: "suppliers", label: "Supplier registry", complete: supplierRows.length >= MIN_PRE_CANVASS_QUOTES, detail: supplierRows.length >= MIN_PRE_CANVASS_QUOTES ? `${supplierRows.length} active supplier(s) available for canvass.` : "Register at least one active supplier for Pre-Canvass." },
      { key: "budget", label: `FY ${new Date().getFullYear()} budget allotment`, complete: allotmentRows.length > 0, detail: allotmentRows.length ? `${allotmentRows.length} current-year allotment record(s)` : "Record at least one current-year budget allotment." },
      { key: "signatories", label: "PO signatories", complete: signatoriesReady, detail: signatoriesReady ? "Authorised official and accounting signatory are recorded." : "Record the authorised official, designation, and Chief Accountant." },
    ],
  };
}

export async function updateProcurementSettings(input: { entityName: string; authorizedOfficialName?: string; authorizedOfficialDesignation?: string; chiefAccountantName?: string; defaultNoticeSignatory?: string; sessionTimeoutMinutes?: number; enableInAppNotifications?: boolean; notificationRefreshSeconds?: number; appearanceTheme?: "light" | "dark" | "high_contrast"; appearanceFont?: "public_sans" | "system" | "serif" | "mono" | "humanist"; appearanceFontScale?: "90" | "100" | "110" | "120"; appearanceDensity?: "compact" | "comfortable" | "spacious"; appearanceAccent?: "maroon" | "teal" | "blue" | "forest"; appearanceCorners?: "sharp" | "soft" | "round"; appearanceReducedMotion?: boolean }, user: User) {
  const db = await requireDb();
  const values = {
    entityName: input.entityName.trim() || "Batanes State College",
    authorizedOfficialName: input.authorizedOfficialName?.trim() || null,
    authorizedOfficialDesignation: input.authorizedOfficialDesignation?.trim() || null,
    chiefAccountantName: input.chiefAccountantName?.trim() || null,
    defaultNoticeSignatory: input.defaultNoticeSignatory?.trim() || null,
    sessionTimeoutMinutes: Math.min(240, Math.max(5, input.sessionTimeoutMinutes ?? 30)),
    enableInAppNotifications: input.enableInAppNotifications === false ? 0 : 1,
    notificationRefreshSeconds: Math.min(120, Math.max(10, input.notificationRefreshSeconds ?? 15)),
    appearanceTheme: input.appearanceTheme ?? "light",
    appearanceFont: input.appearanceFont ?? "public_sans",
    appearanceFontScale: input.appearanceFontScale ?? "100",
    appearanceDensity: input.appearanceDensity ?? "comfortable",
    appearanceAccent: input.appearanceAccent ?? "maroon",
    appearanceCorners: input.appearanceCorners ?? "sharp",
    appearanceReducedMotion: input.appearanceReducedMotion ? 1 : 0,
    updatedById: user.id,
  };
  const [existing] = await db.select().from(procurementSettings).limit(1);
  if (existing) {
    await db.update(procurementSettings).set(values).where(eq(procurementSettings.id, existing.id));
  } else {
    await db.insert(procurementSettings).values(values);
  }
  const [settings] = await db.select().from(procurementSettings).limit(1);
  if (!settings) throw new Error("Procurement settings could not be saved.");
  await writeAuditEvent({ entityType: "procurement_settings", entityId: settings.id, action: "updated", performedById: user.id, performedByRole: normalizeProcurementRole(user.role) });
  return settings;
}

export async function listPurchaseRequestSignatories() {
  const db = await requireDb();
  return db.select().from(procurementSignatories).where(eq(procurementSignatories.isActive, 1)).orderBy(procurementSignatories.fullName);
}

export async function createPurchaseRequestSignatory(input: { fullName: string; designation: string; mayRequest: boolean; mayApprove: boolean }, user: User) {
  const db = await requireDb();
  const [created] = await db.insert(procurementSignatories).values({
    fullName: input.fullName.trim(),
    designation: input.designation.trim(),
    mayRequest: input.mayRequest ? 1 : 0,
    mayApprove: input.mayApprove ? 1 : 0,
    createdById: user.id,
  }).returning();
  if (!created) throw new Error("The authorized signatory could not be saved.");
  await writeAuditEvent({ entityType: "procurement_signatory", entityId: created.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { mayRequest: created.mayRequest, mayApprove: created.mayApprove } });
  return created;
}

export async function getBestValuePolicy() {
  const db = await requireDb();
  const [activePolicy] = await db.select().from(bestValuePolicies).where(eq(bestValuePolicies.isActive, 1)).orderBy(desc(bestValuePolicies.version)).limit(1);
  if (!activePolicy) {
    return {
      policy: { id: null, policyCode: BEST_VALUE_POLICY_CODE, name: "Initial Best Value Policy", version: 0, isActive: 0, totalWeight: "100.00", createdAt: null, isPersisted: false },
      criteria: BEST_VALUE_CRITERIA.map((criterion) => ({ ...criterion, weight: criterion.defaultWeight })),
    };
  }
  const savedCriteria = await db.select().from(bestValuePolicyCriteria).where(eq(bestValuePolicyCriteria.policyId, activePolicy.id)).orderBy(bestValuePolicyCriteria.sortOrder);
  const savedByKey = new Map(savedCriteria.map((criterion) => [criterion.criterionKey, criterion]));
  return {
    policy: { ...activePolicy, isPersisted: true },
    criteria: BEST_VALUE_CRITERIA.map((criterion) => ({ ...criterion, weight: Number(savedByKey.get(criterion.criterionKey)?.weight ?? criterion.defaultWeight) })),
  };
}

export async function getBestValuePolicyHistory() {
  const db = await requireDb();
  const policies = await db.select().from(bestValuePolicies).orderBy(desc(bestValuePolicies.version));
  if (!policies.length) return [];
  const policyIds = policies.map((policy) => policy.id);
  const creatorIds = Array.from(new Set(policies.map((policy) => policy.createdById)));
  const [criteria, creators, auditEvents] = await Promise.all([
    db.select().from(bestValuePolicyCriteria).where(inArray(bestValuePolicyCriteria.policyId, policyIds)).orderBy(bestValuePolicyCriteria.sortOrder),
    db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, creatorIds)),
    db.select().from(auditTrails).where(and(eq(auditTrails.entityType, "best_value_policy"), inArray(auditTrails.entityId, policyIds))).orderBy(desc(auditTrails.createdAt)),
  ]);
  const creatorsById = new Map(creators.map((creator) => [creator.id, creator]));
  return policies.map((policy) => ({
    policy,
    criteria: criteria.filter((criterion) => criterion.policyId === policy.id),
    createdBy: creatorsById.get(policy.createdById) ?? null,
    activationAudit: auditEvents.find((event) => event.entityId === policy.id) ?? null,
  }));
}

export async function saveBestValuePolicy(input: { name: string; criteria: BestValueCriterionWeight[] }, user: User) {
  const validation = validateBestValueCriteria(input.criteria);
  if (!validation.valid) throw new Error(validation.error);
  const policyName = input.name.trim();
  if (policyName.length < 3 || policyName.length > 180) throw new Error("Best Value policy name must be between 3 and 180 characters.");
  const db = await requireDb();
  const created = await db.transaction(async (tx) => {
    const [latest] = await tx.select({ latestVersion: sql<string>`coalesce(max(${bestValuePolicies.version}), 0)` }).from(bestValuePolicies).where(eq(bestValuePolicies.policyCode, BEST_VALUE_POLICY_CODE));
    const nextVersion = Number(latest?.latestVersion ?? 0) + 1;
    await tx.update(bestValuePolicies).set({ isActive: 0, deactivatedAt: new Date() }).where(and(eq(bestValuePolicies.policyCode, BEST_VALUE_POLICY_CODE), eq(bestValuePolicies.isActive, 1)));
    const [policy] = await tx.insert(bestValuePolicies).values({ policyCode: BEST_VALUE_POLICY_CODE, name: policyName, version: nextVersion, isActive: 1, totalWeight: validation.totalWeight.toFixed(2), createdById: user.id }).returning();
    if (!policy) throw new Error("Best Value policy could not be saved.");
    await tx.insert(bestValuePolicyCriteria).values(BEST_VALUE_CRITERIA.map((criterion, index) => ({
      policyId: policy.id,
      criterionKey: criterion.criterionKey,
      label: criterion.label,
      description: criterion.description,
      weight: Number(input.criteria.find((item) => item.criterionKey === criterion.criterionKey)?.weight).toFixed(2),
      sortOrder: index + 1,
    })));
    return policy;
  });
  await writeAuditEvent({ entityType: "best_value_policy", entityId: created.id, action: "version_activated", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { policyCode: created.policyCode, version: created.version, totalWeight: validation.totalWeight, criteria: input.criteria } });
  return getBestValuePolicy();
}

export async function getBudgetUtilization() {
  const db = await requireDb();
  const [allotments, officeRows, objectRows, prRows] = await Promise.all([
    db.select().from(budgetAllotments),
    db.select().from(offices),
    db.select().from(objectsOfExpenditure),
    db.select({
      id: purchaseRequests.id,
      prNumber: purchaseRequests.prNumber,
      officeId: purchaseRequests.officeId,
      objectOfExpenditureId: purchaseRequests.objectOfExpenditureId,
      totalEstimate: purchaseRequests.totalEstimate,
      status: purchaseRequests.status,
      purpose: purchaseRequests.purpose,
      createdAt: purchaseRequests.createdAt,
    }).from(purchaseRequests),
  ]);

  return allotments.map((allotment) => {
    let linkedPrs = prRows.filter((pr) => {
      if (pr.officeId !== allotment.officeId || pr.objectOfExpenditureId !== allotment.objectOfExpenditureId) {
        return false;
      }
      if (!allotment.fiscalYear) return true;
      const createdYear = pr.createdAt ? new Date(pr.createdAt).getFullYear() : null;
      return createdYear === allotment.fiscalYear || pr.prNumber.includes(String(allotment.fiscalYear));
    });

    if (linkedPrs.length === 0) {
      linkedPrs = prRows.filter(
        (pr) => pr.officeId === allotment.officeId && pr.objectOfExpenditureId === allotment.objectOfExpenditureId
      );
    }

    return {
      ...allotment,
      office: officeRows.find((office) => office.id === allotment.officeId) ?? null,
      objectOfExpenditure: objectRows.find((object) => object.id === allotment.objectOfExpenditureId) ?? null,
      availableAmount: (Number(allotment.allottedAmount) - Number(allotment.committedAmount)).toFixed(2),
      purchaseRequests: linkedPrs.map((pr) => ({
        id: pr.id,
        prNumber: pr.prNumber,
        status: pr.status,
        totalEstimate: pr.totalEstimate,
        purpose: pr.purpose,
      })),
      prNumbers: linkedPrs.map((pr) => pr.prNumber),
    };
  });
}

export async function createOffice(input: { code: string; name: string }, user: User) {
  const db = await requireDb();
  await db.insert(offices).values(input);
  const [office] = await db.select().from(offices).where(eq(offices.code, input.code)).limit(1);
  if (!office) throw new Error("Office could not be created.");
  await writeAuditEvent({ entityType: "office", entityId: office.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { code: office.code } });
  return office;
}

export async function createObjectOfExpenditure(input: { code: string; name: string }, user: User) {
  const db = await requireDb();
  await db.insert(objectsOfExpenditure).values(input);
  const [object] = await db.select().from(objectsOfExpenditure).where(eq(objectsOfExpenditure.code, input.code)).limit(1);
  if (!object) throw new Error("Object of expenditure could not be created.");
  await writeAuditEvent({ entityType: "object_of_expenditure", entityId: object.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { code: object.code } });
  return object;
}

export async function createBudgetAllotment(input: { officeId: number; objectOfExpenditureId: number; fiscalYear: number; allottedAmount: number }, user: User) {
  const db = await requireDb();
  await db.insert(budgetAllotments).values({ ...input, allottedAmount: input.allottedAmount.toFixed(2), createdById: user.id });
  const [allotment] = await db.select().from(budgetAllotments).where(and(eq(budgetAllotments.officeId, input.officeId), eq(budgetAllotments.objectOfExpenditureId, input.objectOfExpenditureId), eq(budgetAllotments.fiscalYear, input.fiscalYear))).limit(1);
  if (!allotment) throw new Error("Budget allotment could not be created.");
  await writeAuditEvent({ entityType: "budget_allotment", entityId: allotment.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { fiscalYear: input.fiscalYear } });
  return allotment;
}

export async function createSupplier(input: { supplierCode: string; companyName: string; tin?: string; contactPerson?: string; email?: string; phone?: string; address?: string; offerings?: string; philgepsRegistrationNumber?: string; philgepsRegistrationDate?: Date; philgepsExpirationDate?: Date; accreditationStatus: "pending" | "accredited" | "suspended" }, user: User) {
  const db = await requireDb();
  await db.insert(suppliers).values({ ...input, tin: input.tin || null, contactPerson: input.contactPerson || null, email: input.email || null, phone: input.phone || null, address: input.address || null, offerings: input.offerings || null, createdById: user.id });
  const [supplier] = await db.select().from(suppliers).where(eq(suppliers.supplierCode, input.supplierCode)).limit(1);
  if (!supplier) throw new Error("Supplier could not be registered.");
  await writeAuditEvent({ entityType: "supplier", entityId: supplier.id, action: "registered", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { supplierCode: supplier.supplierCode } });
  return supplier;
}

export function getCatalogCodeFamily(productCode: string) {
  return productCode.match(/^\d{2}/)?.[0] ?? "Other";
}

export async function listProcurementCatalogItems(input?: { search?: string; codeFamily?: string; page?: number; limit?: number }, options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  const search = input?.search?.trim().slice(0, 120) ?? "";
  const codeFamily = input?.codeFamily?.trim() || "";
  const page = Math.max(1, input?.page ?? 1);
  const limit = Math.min(100, Math.max(1, input?.limit ?? 30));
  const safeSearch = search ? escapeSqlLike(search) : "";
  const condition = safeSearch
    ? and(eq(procurementCatalogItems.isActive, 1), or(ilike(procurementCatalogItems.description, `%${safeSearch}%`), ilike(procurementCatalogItems.productCode, `%${safeSearch}%`)))
    : eq(procurementCatalogItems.isActive, 1);
  const records = await db.select().from(procurementCatalogItems).where(condition).orderBy(procurementCatalogItems.description);
  const categorizedRecords = codeFamily ? records.filter((record) => getCatalogCodeFamily(record.productCode) === codeFamily) : records;
  const start = (page - 1) * limit;
  return { items: categorizedRecords.slice(start, start + limit), total: categorizedRecords.length, page, limit };
}

export async function listProcurementCatalogCodeFamilies(options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  const records = await db.select().from(procurementCatalogItems).where(eq(procurementCatalogItems.isActive, 1)).orderBy(procurementCatalogItems.productCode);
  const totals = records.reduce<Record<string, number>>((result, record) => {
    const family = getCatalogCodeFamily(record.productCode);
    result[family] = (result[family] ?? 0) + 1;
    return result;
  }, {});
  return Object.entries(totals).sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true })).map(([codeFamily, itemCount]) => ({ codeFamily, label: `Source code family ${codeFamily}`, itemCount }));
}

export async function listProcurementCatalogSavedItems(user: User, options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  return db.select({
    catalogItemId: procurementCatalogSavedItems.catalogItemId,
    quantity: procurementCatalogSavedItems.quantity,
    productCode: procurementCatalogItems.productCode,
    description: procurementCatalogItems.description,
    unit: procurementCatalogItems.unit,
    referencePrice: procurementCatalogItems.referencePrice,
    remarks: procurementCatalogItems.remarks,
  }).from(procurementCatalogSavedItems).innerJoin(procurementCatalogItems, eq(procurementCatalogSavedItems.catalogItemId, procurementCatalogItems.id)).where(and(eq(procurementCatalogSavedItems.userId, user.id), eq(procurementCatalogItems.isActive, 1))).orderBy(procurementCatalogItems.description);
}

export async function replaceProcurementCatalogSavedItems(input: { items: Array<{ catalogItemId: number; quantity: number }> }, user: User, options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  const items = Array.from(new Map(input.items.map((item) => [item.catalogItemId, item])).values());
  await assertActiveCatalogItemIds(items.map((item) => item.catalogItemId), db);
  await db.delete(procurementCatalogSavedItems).where(eq(procurementCatalogSavedItems.userId, user.id));
  if (items.length) await db.insert(procurementCatalogSavedItems).values(items.map((item) => ({ userId: user.id, catalogItemId: item.catalogItemId, quantity: item.quantity.toFixed(2) })));
  return listProcurementCatalogSavedItems(user, { db });
}

export async function clearProcurementCatalogSavedItems(user: User, options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  await db.delete(procurementCatalogSavedItems).where(eq(procurementCatalogSavedItems.userId, user.id));
  return { cleared: true as const };
}

export async function listProcurementCatalogFavorites(user: User, options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  const rows = await db.select().from(procurementCatalogFavorites).where(eq(procurementCatalogFavorites.userId, user.id));
  const catalogItemIds = rows.map((row) => row.catalogItemId);
  if (!catalogItemIds.length) return [];
  return db.select().from(procurementCatalogItems).where(and(inArray(procurementCatalogItems.id, catalogItemIds), eq(procurementCatalogItems.isActive, 1))).orderBy(procurementCatalogItems.description);
}

export async function setProcurementCatalogFavorite(input: { catalogItemId: number; isFavorite: boolean }, user: User, options?: { db?: ReturnType<typeof drizzle> }) {
  const db = options?.db ?? await requireDb();
  await assertActiveCatalogItemIds([input.catalogItemId], db);
  if (input.isFavorite) {
    await db.insert(procurementCatalogFavorites).values({ userId: user.id, catalogItemId: input.catalogItemId }).onConflictDoNothing();
  } else {
    await db.delete(procurementCatalogFavorites).where(and(eq(procurementCatalogFavorites.userId, user.id), eq(procurementCatalogFavorites.catalogItemId, input.catalogItemId)));
  }
  return { catalogItemId: input.catalogItemId, isFavorite: input.isFavorite };
}

export async function getProcurementCatalogItem(catalogItemId: number) {
  const db = await requireDb();
  const [item] = await db.select().from(procurementCatalogItems).where(and(eq(procurementCatalogItems.id, catalogItemId), eq(procurementCatalogItems.isActive, 1))).limit(1);
  return item ?? null;
}

export async function createProcurementCatalogItem(
  input: {
    description: string;
    technicalSpecifications: string;
    unit: string;
    referencePrice: number;
    supplierId: number;
    productCode?: string;
    remarks?: string;
  },
  user: User,
  options?: { db?: ReturnType<typeof drizzle>; recordAudit?: typeof writeAuditEvent }
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;

  const description = input.description.trim();
  const technicalSpecifications = input.technicalSpecifications.trim();
  const unit = input.unit.trim();
  const referencePrice = Number(input.referencePrice);

  if (!description || description.length < 2) {
    throw new Error("Item name / description must be at least 2 characters.");
  }
  if (!technicalSpecifications || technicalSpecifications.length < 5) {
    throw new Error("Complete technical specifications are required (at least 5 characters).");
  }
  if (!unit) {
    throw new Error("Unit of measurement is required.");
  }
  if (!referencePrice || referencePrice <= 0 || isNaN(referencePrice)) {
    throw new Error("Unit price must be a valid positive amount.");
  }

  // Look up designated supplier
  const [supplier] = await db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.isActive, 1)))
    .limit(1);

  if (!supplier) {
    throw new Error("A valid active designated supplier must be selected.");
  }

  // Generate unique product code if not provided
  let productCode = input.productCode?.trim().toUpperCase();
  if (!productCode) {
    const timestamp = Date.now().toString().slice(-6);
    productCode = `CAT-${new Date().getFullYear()}-${timestamp}`;
  }

  // Format complete specifications and designated supplier metadata
  const specLines = [
    `Technical Specifications: ${technicalSpecifications}`,
    `Designated Supplier: ${supplier.companyName} (${supplier.supplierCode})`,
  ];
  if (input.remarks?.trim()) {
    specLines.push(`Remarks: ${input.remarks.trim()}`);
  }
  const formattedRemarks = specLines.join("\n\n");

  await db.insert(procurementCatalogItems).values({
    productCode,
    description,
    unit,
    referencePrice: referencePrice.toFixed(2),
    source: `Designated Supplier: ${supplier.companyName}`,
    remarks: formattedRemarks,
    sourceAsOfDate: new Date().toISOString().split("T")[0],
    isActive: 1,
  });

  const [createdItem] = await db
    .select()
    .from(procurementCatalogItems)
    .where(eq(procurementCatalogItems.productCode, productCode))
    .limit(1);

  if (!createdItem) {
    throw new Error("Catalog item could not be created.");
  }

  await recordAudit({
    entityType: "procurement_catalog_item",
    entityId: createdItem.id,
    action: "created",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      productCode,
      description,
      unit,
      referencePrice: referencePrice.toFixed(2),
      supplierId: supplier.id,
      supplierName: supplier.companyName,
    },
  });

  return createdItem;
}

async function assertActiveCatalogItemIds(catalogItemIds: Array<number | undefined>, db: ReturnType<typeof drizzle>) {
  const ids = Array.from(new Set(catalogItemIds.filter((catalogItemId): catalogItemId is number => typeof catalogItemId === "number")));
  if (!ids.length) return;
  const rows = await db.select({ id: procurementCatalogItems.id }).from(procurementCatalogItems).where(and(inArray(procurementCatalogItems.id, ids), eq(procurementCatalogItems.isActive, 1)));
  if (rows.length !== ids.length) throw new Error("Every selected catalog item must be active and valid.");
}

export function validateSupplierTagInput(name: string) {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2 || trimmed.length > 120) return null;
  return trimmed;
}

export async function getSupplierTagData() {
  const db = await requireDb();
  const [tags, assignments] = await Promise.all([
    db.select().from(supplierTags).orderBy(supplierTags.name),
    db.select().from(supplierTagAssignments),
  ]);
  return { tags, assignments };
}

export async function createSupplierTag(input: { name: string; description?: string }, user: User) {
  const db = await requireDb();
  const name = validateSupplierTagInput(input.name);
  if (!name) throw new Error("Tag names must contain 2 to 120 characters.");
  await db.insert(supplierTags).values({ name, description: input.description?.trim() || null, createdById: user.id });
  const [tag] = await db.select().from(supplierTags).where(eq(supplierTags.name, name)).limit(1);
  if (!tag) throw new Error("Supplier tag could not be created.");
  await writeAuditEvent({ entityType: "supplier_tag", entityId: tag.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { name } });
  return tag;
}

export async function setSupplierTags(input: { supplierId: number; tagIds: number[] }, user: User, options?: Pick<OperationalServiceOptions, "db" | "recordAudit">) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const uniqueTagIds = Array.from(new Set(input.tagIds));
  const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
  if (!supplier) throw new Error("Supplier not found.");
  if (uniqueTagIds.length) {
    const tagRows = await db.select().from(supplierTags).where(and(inArray(supplierTags.id, uniqueTagIds), eq(supplierTags.isActive, 1)));
    if (tagRows.length !== uniqueTagIds.length) throw new Error("Every selected supplier tag must be active and valid.");
  }
  await db.delete(supplierTagAssignments).where(eq(supplierTagAssignments.supplierId, input.supplierId));
  if (uniqueTagIds.length) await db.insert(supplierTagAssignments).values(uniqueTagIds.map((supplierTagId) => ({ supplierId: input.supplierId, supplierTagId, assignedById: user.id })));
  await recordAudit({ entityType: "supplier", entityId: supplier.id, action: "tags_updated", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { tagIds: uniqueTagIds } });
  return { supplierId: supplier.id, tagIds: uniqueTagIds };
}

export function validateSupplierEvaluationScores(scores: number[]) {
  return scores.length === 4 && scores.every((score) => Number.isInteger(score) && score >= 1 && score <= 5);
}

export async function createSupplierEvaluation(input: { supplierId: number; purchaseOrderId?: number; qualityScore: number; deliveryScore: number; pricingScore: number; complianceScore: number; remarks?: string }, user: User) {
  const scores = [input.qualityScore, input.deliveryScore, input.pricingScore, input.complianceScore];
  if (!validateSupplierEvaluationScores(scores)) throw new Error("Each supplier evaluation score must be an integer from 1 to 5.");
  const db = await requireDb();
  await db.insert(supplierEvaluations).values({ ...input, purchaseOrderId: input.purchaseOrderId ?? null, remarks: input.remarks?.trim() || null, evaluatedById: user.id });
  const [created] = await db.select().from(supplierEvaluations).where(and(eq(supplierEvaluations.supplierId, input.supplierId), eq(supplierEvaluations.evaluatedById, user.id))).orderBy(desc(supplierEvaluations.id)).limit(1);
  if (!created) throw new Error("Supplier evaluation could not be saved.");
  await writeAuditEvent({ entityType: "supplier_evaluation", entityId: created.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { supplierId: input.supplierId } });
  return created;
}

export async function updateSupplierEvaluation(input: { evaluationId: number; qualityScore: number; deliveryScore: number; pricingScore: number; complianceScore: number; remarks?: string }, user: User) {
  const scores = [input.qualityScore, input.deliveryScore, input.pricingScore, input.complianceScore];
  if (!validateSupplierEvaluationScores(scores)) throw new Error("Each supplier evaluation score must be an integer from 1 to 5.");
  const db = await requireDb();
  const [evaluation] = await db.select().from(supplierEvaluations).where(eq(supplierEvaluations.id, input.evaluationId)).limit(1);
  if (!evaluation) throw new Error("Supplier evaluation not found.");
  await db.update(supplierEvaluations).set({ qualityScore: input.qualityScore, deliveryScore: input.deliveryScore, pricingScore: input.pricingScore, complianceScore: input.complianceScore, remarks: input.remarks?.trim() || null }).where(eq(supplierEvaluations.id, evaluation.id));
  await writeAuditEvent({ entityType: "supplier_evaluation", entityId: evaluation.id, action: "updated", performedById: user.id, performedByRole: normalizeProcurementRole(user.role) });
}

export async function listSupplierEvaluations() { const db = await requireDb(); return db.select().from(supplierEvaluations).orderBy(desc(supplierEvaluations.evaluatedAt)); }

type SupplierEvaluationFormInput = {
  supplierId: number;
  purchaseOrderId: number;
  goodsServicesType?: string;
  supplierRegistryReference?: string;
  supplierRegistryRegisteredAt?: Date;
  supplierRegistryExpiresAt?: Date;
  reportedPurchaseRequestNumber?: string;
  urgentPurchaseRequestReason?: string;
  responseScores: Record<string, number>;
  remarks?: string;
  respondentName?: string;
};

async function getVerifiedEvaluationOrder(input: SupplierEvaluationFormInput, user: User, audience: SupplierEvaluationAudience) {
  const db = await requireDb();
  const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!order || order.supplierId !== input.supplierId) throw new Error("Select a valid Purchase Order for the selected supplier.");
  const [request] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, order.purchaseRequestId)).limit(1);
  if (!request) throw new Error("The selected Purchase Order has no linked Purchase Request.");
  if (audience === "end_user" && request.requestedById !== user.id) throw new Error("End-Users may submit supplier feedback only for Purchase Orders linked to their own Purchase Requests.");
  return { order, request };
}

export async function createSupplierEvaluationForm(input: SupplierEvaluationFormInput, audience: SupplierEvaluationAudience, user: User) {
  const responseError = validateSupplierEvaluationResponses(audience, input.responseScores);
  if (responseError) throw new Error(responseError);
  const { order, request } = await getVerifiedEvaluationOrder(input, user, audience);
  const db = await requireDb();
  const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
  if (!supplier) throw new Error("The selected supplier could not be found.");
  const summary = deriveSupplierEvaluationSummary(audience, input.responseScores);
  const reportedPurchaseRequestNumber = audience === "procurement_office" ? input.reportedPurchaseRequestNumber?.trim() || request.prNumber : request.prNumber;
  const urgentPurchaseRequestReference = audience === "procurement_office" && reportedPurchaseRequestNumber !== request.prNumber;
  if (urgentPurchaseRequestReference && !input.urgentPurchaseRequestReason?.trim()) throw new Error("Provide the urgent Purchase Request reference reason before submitting the form.");
  const [created] = await db.insert(supplierEvaluations).values({
    supplierId: input.supplierId,
    purchaseOrderId: order.id,
    purchaseRequestId: request.id,
    reportedPurchaseRequestNumber,
    urgentPurchaseRequestReason: urgentPurchaseRequestReference ? input.urgentPurchaseRequestReason?.trim() || null : null,
    urgentPurchaseRequestUpdatedById: urgentPurchaseRequestReference ? user.id : null,
    urgentPurchaseRequestUpdatedAt: urgentPurchaseRequestReference ? new Date() : null,
    officeId: request.officeId,
    evaluationAudience: audience,
    goodsServicesType: audience === "end_user" ? input.goodsServicesType?.trim() || null : null,
    supplierRegistryReference: supplier.philgepsRegistrationNumber?.trim() || (audience === "procurement_office" ? input.supplierRegistryReference?.trim() || null : null),
    supplierRegistryRegisteredAt: supplier.philgepsRegistrationDate ?? (audience === "procurement_office" ? input.supplierRegistryRegisteredAt ?? null : null),
    supplierRegistryExpiresAt: supplier.philgepsExpirationDate ?? (audience === "procurement_office" ? input.supplierRegistryExpiresAt ?? null : null),
    responseScores: input.responseScores,
    ...summary,
    remarks: input.remarks?.trim() || null,
    respondentName: input.respondentName?.trim() || user.name || null,
    respondentSignedAt: new Date(),
    evaluatedById: user.id,
  }).returning();
  if (!created) throw new Error("Supplier Evaluation Form could not be saved.");
  await writeAuditEvent({ entityType: "supplier_evaluation", entityId: created.id, action: `${audience}_form_submitted`, performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { supplierId: input.supplierId, purchaseOrderId: order.id, criterionCount: Object.keys(input.responseScores).length, originalPurchaseRequestNumber: request.prNumber, reportedPurchaseRequestNumber, urgentPurchaseRequestReference } });
  return created;
}

export async function listPendingSupplierEvaluationApprovals() {
  const db = await requireDb();
  const evaluations = await db.select().from(supplierEvaluations).orderBy(desc(supplierEvaluations.evaluatedAt));
  if (!evaluations.length) return [];
  const approvals = await db.select().from(supplierEvaluationApprovals);
  const approvedEvaluationIds = new Set(approvals.map((approval) => approval.supplierEvaluationId));
  const pending = evaluations.filter((evaluation) => !approvedEvaluationIds.has(evaluation.id));
  if (!pending.length) return [];
  const supplierRows = await db.select().from(suppliers).where(inArray(suppliers.id, Array.from(new Set(pending.map((evaluation) => evaluation.supplierId)))));
  const orderRows = await db.select().from(purchaseOrders).where(inArray(purchaseOrders.id, Array.from(new Set(pending.map((evaluation) => evaluation.purchaseOrderId).filter((id): id is number => Boolean(id))))));
  return pending.map((evaluation) => ({ evaluation, supplier: supplierRows.find((supplier) => supplier.id === evaluation.supplierId) ?? null, purchaseOrder: orderRows.find((order) => order.id === evaluation.purchaseOrderId) ?? null }));
}

export async function signSupplierEvaluation(input: { supplierEvaluationId: number; approverDesignation: string }, user: User) {
  const db = await requireDb();
  const [evaluation] = await db.select().from(supplierEvaluations).where(eq(supplierEvaluations.id, input.supplierEvaluationId)).limit(1);
  if (!evaluation) throw new Error("Supplier Evaluation Form not found.");
  const [existing] = await db.select().from(supplierEvaluationApprovals).where(eq(supplierEvaluationApprovals.supplierEvaluationId, evaluation.id)).limit(1);
  if (existing) throw new Error("This Supplier Evaluation Form has already been electronically approved.");
  const approvedAt = new Date();
  const consentStatement = "I confirm that I am the authorized approver and electronically approve this completed Supplier Evaluation Form.";
  const approverName = user.name?.trim() || user.email || `User #${user.id}`;
  const signatureDigest = createHash("sha256").update(JSON.stringify({ supplierEvaluationId: evaluation.id, evaluatedAt: evaluation.evaluatedAt.toISOString(), respondentName: evaluation.respondentName, responseScores: evaluation.responseScores, approverId: user.id, approverName, approverDesignation: input.approverDesignation.trim(), consentStatement, approvedAt: approvedAt.toISOString() })).digest("hex");
  const [approval] = await db.insert(supplierEvaluationApprovals).values({ supplierEvaluationId: evaluation.id, approvedById: user.id, approverName, approverDesignation: input.approverDesignation.trim(), consentStatement, signatureDigest, approvedAt }).returning();
  if (!approval) throw new Error("Electronic approval could not be recorded.");
  await writeAuditEvent({ entityType: "supplier_evaluation", entityId: evaluation.id, action: "electronically_approved", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { approvalId: approval.id, approverName, approverDesignation: approval.approverDesignation, signatureDigest } });
  return { evaluation, approval };
}

export async function listSupplierEvaluationsForEndUser(user: User) {
  const db = await requireDb();
  return db.select().from(supplierEvaluations).where(and(eq(supplierEvaluations.evaluatedById, user.id), eq(supplierEvaluations.evaluationAudience, "end_user"))).orderBy(desc(supplierEvaluations.evaluatedAt));
}

export async function listEligibleSupplierEvaluationOrders(user: User) {
  const db = await requireDb();
  const requests = await db.select().from(purchaseRequests).where(eq(purchaseRequests.requestedById, user.id));
  if (!requests.length) return [];
  const requestIds = requests.map((request) => request.id);
  const orders = await db.select().from(purchaseOrders).where(inArray(purchaseOrders.purchaseRequestId, requestIds)).orderBy(desc(purchaseOrders.createdAt));
  return orders.map((order) => ({ order, request: requests.find((request) => request.id === order.purchaseRequestId) ?? null }));
}

export async function createLetterOfNotice(input: { noticeType: "award" | "disqualification" | "clarification" | "demand" | "other"; purchaseRequestId?: number; supplierId?: number; subject: string; body: string; demandDueDate?: Date; issueNow?: boolean }, user: User) {
  const db = await requireDb();
  const noticeNumber = `LON-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  if (input.noticeType === "award" && input.issueNow) {
    throw new Error("A Notice of Award must be approved by the HoPE before it can be issued.");
  }
  const status = input.noticeType === "award" ? "pending_hope_approval" : input.issueNow ? "issued" : "draft";
  const reminderDate = input.demandDueDate ? new Date(input.demandDueDate.getTime() - 3 * 24 * 60 * 60 * 1000) : null;
  await db.insert(lettersOfNotice).values({ noticeNumber, noticeType: input.noticeType, purchaseRequestId: input.purchaseRequestId ?? null, supplierId: input.supplierId ?? null, subject: input.subject.trim(), body: input.body.trim(), status, issuedById: user.id, issuedAt: input.issueNow ? new Date() : null, demandDueDate: input.demandDueDate ?? null, demandReminderDate: reminderDate });
  const [notice] = await db.select().from(lettersOfNotice).where(eq(lettersOfNotice.noticeNumber, noticeNumber)).limit(1);
  if (!notice) throw new Error("Letter of Notice could not be saved.");
  await writeAuditEvent({ entityType: "letter_of_notice", entityId: notice.id, action: input.noticeType === "award" ? "submitted_for_hope_approval" : input.issueNow ? "issued" : "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { noticeNumber } });
  if (input.noticeType === "award") {
    await notifyRoles(["administrative_approver", "admin"], {
      kind: "action_required",
      title: `Notice of Award awaiting HoPE approval (${noticeNumber})`,
      body: `Procurement Staff prepared a Notice of Award for ${notice.subject}. Review and approve it before it is issued and contract entry proceeds.`,
      entityType: "letter_of_notice",
      entityId: notice.id,
    });
  }
  return notice;
}

export async function listLettersOfNotice() { const db = await requireDb(); return db.select().from(lettersOfNotice).orderBy(desc(lettersOfNotice.createdAt)); }
export async function approveLetterOfNotice(input: { noticeId: number }, user: User) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["administrative_approver", "admin"])) {
    throw new Error("Only the HoPE may approve a Notice of Award and enter into contract.");
  }
  const [notice] = await db.select().from(lettersOfNotice).where(eq(lettersOfNotice.id, input.noticeId)).limit(1);
  if (!notice) throw new Error("Letter of Notice not found.");
  if (notice.noticeType !== "award" || notice.status !== "pending_hope_approval") {
    throw new Error("Only an award notice awaiting HoPE approval can be approved.");
  }

  const approvedAt = new Date();
  await db.update(lettersOfNotice).set({
    status: "issued",
    issuedById: user.id,
    issuedAt: approvedAt,
    updatedAt: approvedAt,
  }).where(eq(lettersOfNotice.id, notice.id));
  await writeAuditEvent({
    entityType: "letter_of_notice",
    entityId: notice.id,
    action: "approved_and_contract_entered_by_hope",
    performedById: user.id,
    performedByRole: actorRole,
    details: { noticeNumber: notice.noticeNumber, purchaseRequestId: notice.purchaseRequestId },
  });
  await notifyRoles(["procurement_officer", "procurement_staff", "admin"], {
    kind: "action_required",
    title: `HoPE approved Notice of Award (${notice.noticeNumber})`,
    body: "The HoPE approved the Notice of Award and entered into contract. The notice is ready for Procurement Officer I service to the supplier.",
    entityType: "letter_of_notice",
    entityId: notice.id,
  });
  const [approvedNotice] = await db.select().from(lettersOfNotice).where(eq(lettersOfNotice.id, notice.id)).limit(1);
  if (!approvedNotice) throw new Error("Approved Letter of Notice could not be loaded.");
  return approvedNotice;
}


export async function serveLetterOfNotice(
  input: {
    noticeId: number;
    servedAt: Date;
    recipientName: string;
    deliveryMode: "hand_delivery" | "courier" | "registered_mail" | "electronic_mail";
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Your assigned role is not authorized to serve Letters of Notice.");
  }
  const [notice] = await db.select().from(lettersOfNotice).where(eq(lettersOfNotice.id, input.noticeId)).limit(1);
  if (!notice) throw new Error("Letter of Notice not found.");
  if (notice.noticeType === "award" && notice.status !== "issued" && notice.status !== "approved") {
    throw new Error("The HoPE must approve the Notice of Award before it can be served.");
  }

  await db.update(lettersOfNotice).set({
    status: "served",
    servedById: user.id,
    servedAt: input.servedAt,
    recipientName: input.recipientName.trim(),
    deliveryMode: input.deliveryMode,
    serviceRemarks: input.remarks?.trim() || null,
    updatedAt: new Date(),
  }).where(eq(lettersOfNotice.id, input.noticeId));

  await writeAuditEvent({
    entityType: "letter_of_notice",
    entityId: notice.id,
    action: "served_to_supplier",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      noticeNumber: notice.noticeNumber,
      servedAt: input.servedAt.toISOString(),
      recipientName: input.recipientName.trim(),
      deliveryMode: input.deliveryMode,
      remarks: input.remarks?.trim() || null,
    },
  });

  return {
    ...notice,
    status: "served" as const,
    servedById: user.id,
    servedAt: input.servedAt,
    recipientName: input.recipientName.trim(),
    deliveryMode: input.deliveryMode,
    serviceRemarks: input.remarks?.trim() || null,
  };
}

export async function createBacTransmittal(input: { purchaseRequestId?: number; fromOffice: string; toOffice: string; subject: string; remarks?: string; sendNow?: boolean }, user: User) {
  const db = await requireDb();
  const transmittalNumber = `BAC-T-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  const status = input.sendNow ? "sent" : "draft" as const;
  await db.insert(bacTransmittals).values({ transmittalNumber, purchaseRequestId: input.purchaseRequestId ?? null, fromOffice: input.fromOffice.trim(), toOffice: input.toOffice.trim(), subject: input.subject.trim(), remarks: input.remarks?.trim() || null, status, preparedById: user.id, sentAt: input.sendNow ? new Date() : null });
  const [transmittal] = await db.select().from(bacTransmittals).where(eq(bacTransmittals.transmittalNumber, transmittalNumber)).limit(1);
  if (!transmittal) throw new Error("BAC Transmittal could not be saved.");
  await writeAuditEvent({ entityType: "bac_transmittal", entityId: transmittal.id, action: input.sendNow ? "sent" : "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { transmittalNumber } });
  return transmittal;
}

export async function endorseBacResolution(
  input: {
    purchaseRequestId?: number;
    resolutionNumber: string;
    modeOfProcurement: string;
    approvedBudget: number;
    evaluationMode?: "lot_basis" | "per_item";
    purposeOrItems: string;
    endUserName?: string;
    remarks?: string;
    resolutionType?: "mode_of_procurement" | "award_of_contract";
    winningSupplierId?: number;
    winningSupplierName?: string;
    awardedAmount?: number;
    rfqId?: number;
  },
  user: User
) {
  const db = await requireDb();
  const isAward = input.resolutionType === "award_of_contract";
  const transmittalNumber = isAward
    ? `BAC-RES-AWARD-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`
    : `BAC-RES-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  const supplierStr = input.winningSupplierName ? ` in favor of ${input.winningSupplierName}` : "";
  const awardStr = input.awardedAmount ? ` (₱${Number(input.awardedAmount).toLocaleString("en-PH", { minimumFractionDigits: 2 })})` : "";
  const subject = isAward
    ? `BAC Resolution No. ${input.resolutionNumber} - Recommendation on the Award of Contract${supplierStr}${awardStr} (Step 5.8)`
    : `BAC Resolution No. ${input.resolutionNumber} - Endorsement for Signature (${input.modeOfProcurement})`;
  const formattedAbc = `₱${Number(input.approvedBudget).toLocaleString("en-PH", { minimumFractionDigits: 2 })}`;
  const remarks = isAward
    ? `Pursuant to Section 5.8.1 of the procurement rules, the Bids and Awards Committee (BAC) recommends to the Head of the Procuring Entity (HoPE) the award of contract${supplierStr} as the Single or Lowest Calculated and Responsive Quotation (S/LCRQ) in the contract amount of ${awardStr || formattedAbc}.${input.remarks ? ` Remarks: ${input.remarks}` : ""}`
    : `BAC Secretariat prepared Resolution recommending Alternative Mode of Procurement under ${input.modeOfProcurement} with Approved Budget for the Contract (ABC) of ${formattedAbc} for ${input.purchaseRequestId ? `PR #${input.purchaseRequestId}` : "requisition"}. Endorsed to End-User, BAC Members, and HoPE for review and signature pursuant to RA 9184.${input.remarks ? ` Remarks: ${input.remarks}` : ""}`;

  await db.insert(bacTransmittals).values({
    transmittalNumber,
    purchaseRequestId: input.purchaseRequestId ?? null,
    fromOffice: "Bids and Awards Committee Secretariat",
    toOffice: "Head of the Procuring Entity (HoPE / College President)",
    subject,
    remarks,
    status: "sent",
    preparedById: user.id,
    sentAt: new Date(),
  });

  const [transmittal] = await db.select().from(bacTransmittals).where(eq(bacTransmittals.transmittalNumber, transmittalNumber)).limit(1);
  if (!transmittal) throw new Error("Resolution endorsement could not be recorded.");

  if (isAward && input.purchaseRequestId) {
    await db.update(purchaseRequests).set({ status: "approved" }).where(eq(purchaseRequests.id, input.purchaseRequestId));
  }

  await writeAuditEvent({
    entityType: "bac_transmittal",
    entityId: transmittal.id,
    action: isAward ? "award_recommended_to_hope" : "endorsed_for_signature",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      resolutionNumber: input.resolutionNumber,
      modeOfProcurement: input.modeOfProcurement,
      approvedBudget: input.approvedBudget,
      purchaseRequestId: input.purchaseRequestId,
      resolutionType: input.resolutionType,
      winningSupplierName: input.winningSupplierName,
      awardedAmount: input.awardedAmount,
      step: isAward ? "5.8.1" : "5.3",
    },
  });

  await notifyRoles(["bac", "end_user", "admin", "procurement_officer", "procurement_staff"], {
    kind: "action_required",
    title: isAward ? "Award of Contract Recommended to HoPE (Step 5.8)" : "BAC Resolution Endorsed for Signature",
    body: isAward
      ? `BAC endorsed Resolution No. ${input.resolutionNumber} recommending award of contract${supplierStr}${awardStr} to the HoPE for executive approval (Section 5.8.1).`
      : `BAC Secretariat endorsed Resolution No. ${input.resolutionNumber} (${input.modeOfProcurement}, ABC: ${formattedAbc}) to End-User, BAC Members, and HoPE for signature.`,
    entityType: "bac_transmittal",
    entityId: transmittal.id,
  });

  return transmittal;
}

export async function sendBacResolutionToProcStaff(
  input: {
    purchaseRequestId?: number;
    resolutionNumber: string;
    responsibilityCenterCode?: string;
    purposeOrItems: string;
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["bac", "bac_secretariat", "administrative_approver", "procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to BAC, Procurement, or Admin.");
  }

  const transmittalNumber = `BAC-STAFF-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  const rccLabel = input.responsibilityCenterCode ? ` (RCC: ${input.responsibilityCenterCode})` : "";
  const subject = `BAC Resolution No. ${input.resolutionNumber}${rccLabel} — For Procurement Staff Supplier Verification`;
  const remarks = `Forwarded BAC Resolution No. ${input.resolutionNumber}${rccLabel} to Procurement Staff for supplier verification. WHEREAS Items: ${input.purposeOrItems}${input.remarks ? ` | Remarks: ${input.remarks}` : ""}`;

  await db.insert(bacTransmittals).values({
    transmittalNumber,
    purchaseRequestId: input.purchaseRequestId ?? null,
    fromOffice: "Bids and Awards Committee (BAC)",
    toOffice: "Procurement Staff (Supplier Verification)",
    subject,
    remarks,
    status: "sent",
    preparedById: user.id,
    sentAt: new Date(),
  });

  await writeAuditEvent({
    entityType: "bac_transmittal",
    entityId: input.purchaseRequestId ?? 0,
    action: "resolution_sent_to_proc_staff",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      transmittalNumber,
      resolutionNumber: input.resolutionNumber,
      responsibilityCenterCode: input.responsibilityCenterCode ?? null,
    },
  });

  await notifyRoles(["procurement_staff", "admin"], {
    kind: "action_required",
    title: `BAC Resolution ${input.resolutionNumber} Ready for Supplier Verification`,
    body: `BAC forwarded Resolution No. ${input.resolutionNumber}${rccLabel} to Procurement Staff for supplier verification.`,
    entityType: "bac_transmittal",
    entityId: input.purchaseRequestId ?? 0,
  });

  return { success: true, transmittalNumber };
}

export async function directLetterOfApprovalToPo(
  input: {
    purchaseRequestId: number;
    resolutionNumber: string;
    supplierId?: number;
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  let supplierId = input.supplierId;
  if (!supplierId) {
    const [rfq] = await db.select().from(rfqs).where(eq(rfqs.purchaseRequestId, pr.id)).limit(1);
    if (rfq) {
      const [abstract] = await db.select().from(quotationAbstracts).where(eq(quotationAbstracts.rfqId, rfq.id)).limit(1);
      if (abstract?.recommendedSupplierId) supplierId = abstract.recommendedSupplierId;
    }
  }

  const transmittalNumber = `BAC-T-PO-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  const subject = `Approved BAC Resolution No. ${input.resolutionNumber} & Letter of Approval - Directed to PO for Serving`;
  const remarks = input.remarks?.trim() || `Approved by HoPE. Formally directed to Procurement Officer (PO) to serve the Letter of Notice / Letter of Approval to the winning supplier/contractor.`;

  await db.insert(bacTransmittals).values({
    transmittalNumber,
    purchaseRequestId: pr.id,
    fromOffice: "Office of the College President / Bids and Awards Committee",
    toOffice: "Procurement Office (Procurement Officer)",
    subject,
    remarks,
    status: "sent",
    preparedById: user.id,
    sentAt: new Date(),
  });

  const [pendingNotice] = await db.select().from(lettersOfNotice).where(and(eq(lettersOfNotice.purchaseRequestId, pr.id), eq(lettersOfNotice.noticeType, "award"), eq(lettersOfNotice.status, "pending_hope_approval"))).orderBy(desc(lettersOfNotice.createdAt)).limit(1);
  let noticeNumber: string;
  if (pendingNotice) {
    noticeNumber = pendingNotice.noticeNumber;
    await db.update(lettersOfNotice).set({ status: "issued", issuedById: user.id, issuedAt: new Date(), updatedAt: new Date() }).where(eq(lettersOfNotice.id, pendingNotice.id));
  } else {
    noticeNumber = `NOTICE-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
    await db.insert(lettersOfNotice).values({
      noticeNumber,
      noticeType: "award",
      purchaseRequestId: pr.id,
      supplierId: supplierId || null,
      subject: `Notice of Award / Letter of Approval - BAC Res. No. ${input.resolutionNumber}`,
      body: `Pursuant to the approved BAC Resolution No. ${input.resolutionNumber} and Letter of Approval by the Head of the Procuring Entity (HoPE), you are hereby issued this Notice of Award. Please acknowledge service and coordinate with the Procurement Office for Purchase Order preparation and contract signing.`,
      status: "issued",
      issuedById: user.id,
      issuedAt: new Date(),
    });
  }
  const [notice] = await db.select().from(lettersOfNotice).where(eq(lettersOfNotice.noticeNumber, noticeNumber)).limit(1);
  if (!notice) throw new Error("Approved Letter of Notice could not be loaded.");
  await writeAuditEvent({
    entityType: "letter_of_notice",
    entityId: notice.id,
    action: "approved_and_issued_by_hope",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: { noticeNumber, purchaseRequestId: pr.id, resolutionNumber: input.resolutionNumber },
  });

  await writeAuditEvent({
    entityType: "bac_transmittal",
    entityId: pr.id,
    action: "letter_of_approval_directed_to_po",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      resolutionNumber: input.resolutionNumber,
      transmittalNumber,
      noticeNumber,
      purchaseRequestId: pr.id,
    },
  });

  await notifyRoles(["procurement_officer", "procurement_staff", "admin"], {
    kind: "action_required",
    title: `Letter of Approval Directed to PO (${input.resolutionNumber})`,
    body: `HoPE approved BAC Resolution No. ${input.resolutionNumber}. Procurement Officer can now serve the letter to supplier.`,
    entityType: "letter_of_notice",
    entityId: notice?.id,
  });

  return { success: true, transmittalNumber, noticeNumber };
}

export async function acknowledgeBacTransmittal(input: { transmittalId: number; acknowledgedByName: string }, user: User) {
  const db = await requireDb();
  const [transmittal] = await db.select().from(bacTransmittals).where(eq(bacTransmittals.id, input.transmittalId)).limit(1);
  if (!transmittal || transmittal.status !== "sent") throw new Error("Only a sent BAC Transmittal can be acknowledged.");
  await db.update(bacTransmittals).set({ status: "acknowledged", acknowledgedByName: input.acknowledgedByName.trim(), acknowledgedAt: new Date() }).where(eq(bacTransmittals.id, input.transmittalId));
  await writeAuditEvent({ entityType: "bac_transmittal", entityId: input.transmittalId, action: "acknowledged", performedById: user.id, performedByRole: normalizeProcurementRole(user.role) });
}

export async function listBacTransmittals() { const db = await requireDb(); return db.select().from(bacTransmittals).orderBy(desc(bacTransmittals.createdAt)); }

export async function listRfqDistributions(user: User) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Procurement Officer or Staff.");
  }
  const rfqList = await db.select().from(rfqs).orderBy(desc(rfqs.createdAt));
  const prIds = rfqList.map((r) => r.purchaseRequestId);
  const prs = prIds.length > 0
    ? await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, prIds))
    : [];
  const transmittals = prIds.length > 0
    ? await db.select().from(bacTransmittals).where(inArray(bacTransmittals.purchaseRequestId, prIds))
    : [];
  const audits = await db.select().from(auditTrails).where(eq(auditTrails.entityType, "rfq_distribution")).orderBy(desc(auditTrails.createdAt));

  return rfqList.map((rfq) => {
    const pr = prs.find((p) => p.id === rfq.purchaseRequestId) || null;

    // All audits specific to this RFQ, newest first
    const rfqAudits = audits.filter((a) => a.entityId === rfq.id);
    const latestAudit = rfqAudits[0];
    const latestDetails = (latestAudit?.details as any) || {};

    // Specific audit milestones
    const transmittedAudit = rfqAudits.find(
      (a) => a.action === "transmitted_to_bac" || (a.details as any)?.status === "transmitted_to_bac"
    );
    const transmittalNumberFromAudit = (transmittedAudit?.details as any)?.transmittalNumber;

    // An RFQ transmittal is specifically for quotation packages to BAC (BAC-T-...)
    // BAC Resolution endorsements (BAC-RES-...) belong to Step 3 and MUST NOT mark RFQs as transmitted
    const rfqTransmittal = transmittals.find((t) => {
      if (t.transmittalNumber.startsWith("BAC-RES-")) return false;
      if (transmittalNumberFromAudit && t.transmittalNumber === transmittalNumberFromAudit) return true;
      if (t.purchaseRequestId === rfq.purchaseRequestId && t.transmittalNumber.startsWith("BAC-T-")) return true;
      return false;
    }) || null;

    // Determine legitimate lifecycle distribution status
    let distributionStatus: "pending_distribution" | "distributed" | "retrieved" | "transmitted_to_bac" = "pending_distribution";

    if (transmittedAudit || rfqTransmittal) {
      distributionStatus = "transmitted_to_bac";
    } else {
      const retrievedAudit = rfqAudits.find(
        (a) => a.action === "rfq_retrieved" || (a.details as any)?.status === "retrieved"
      );
      const distributedAudit = rfqAudits.find(
        (a) => a.action === "rfq_distributed" || (a.details as any)?.status === "distributed"
      );

      if (retrievedAudit) {
        distributionStatus = "retrieved";
      } else if (distributedAudit) {
        distributionStatus = "distributed";
      } else if (latestDetails.status === "retrieved") {
        distributionStatus = "retrieved";
      } else if (latestDetails.status === "distributed") {
        distributionStatus = "distributed";
      } else {
        distributionStatus = "pending_distribution";
      }
    }

    // Historical details across all distribution events for this RFQ
    const distAudit = rfqAudits.find((a) => (a.details as any)?.canvasserName || (a.details as any)?.distributionDate);
    const distDetails = (distAudit?.details as any) || {};
    const retrAudit = rfqAudits.find((a) => (a.details as any)?.retrievalDate);
    const retrDetails = (retrAudit?.details as any) || {};

    const canvasserName = latestDetails.canvasserName || distDetails.canvasserName || null;
    const distributionDate = latestDetails.distributionDate || distDetails.distributionDate || null;
    const retrievalDate = latestDetails.retrievalDate || retrDetails.retrievalDate || null;
    const remarks = latestDetails.remarks || distDetails.remarks || null;

    return {
      rfq,
      purchaseRequest: pr,
      transmittal: distributionStatus === "transmitted_to_bac" ? rfqTransmittal : null,
      distributionStatus,
      canvasserName,
      distributionDate,
      retrievalDate,
      remarks,
    };
  });
}

export async function updateRfqDistribution(
  input: {
    rfqId: number;
    status: "distributed" | "retrieved";
    canvasserName?: string;
    distributionDate?: Date;
    retrievalDate?: Date;
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Procurement Officer or Staff.");
  }
  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
  if (!rfq) throw new Error("RFQ not found.");

  await writeAuditEvent({
    entityType: "rfq_distribution",
    entityId: rfq.id,
    action: `rfq_${input.status}`,
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      rfqNumber: rfq.rfqNumber,
      status: input.status,
      canvasserName: input.canvasserName?.trim() || null,
      distributionDate: input.distributionDate ? input.distributionDate.toISOString() : new Date().toISOString(),
      retrievalDate: input.retrievalDate ? input.retrievalDate.toISOString() : (input.status === "retrieved" ? new Date().toISOString() : null),
      remarks: input.remarks?.trim() || null,
    },
  });

  return { success: true, rfqId: rfq.id, status: input.status };
}

export async function transmitRfqToBac(
  input: {
    rfqId: number;
    toOffice?: string;
    subject?: string;
    remarks?: string;
  },
  user: User,
  options?: ProcurementWorkflowOptions & { bypassPhilgepsCheck?: boolean }
) {
  const db = options?.db ?? (await requireDb());
  const auditWriter = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Procurement Officer or Staff.");
  }
  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
  if (!rfq) throw new Error("RFQ not found.");
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, rfq.purchaseRequestId)).limit(1);

  if (!options?.bypassPhilgepsCheck && pr && Number(pr.totalEstimate || 0) > 50000) {
    const philgepsAudits = await db
      .select()
      .from(auditTrails)
      .where(eq(auditTrails.action, "philgeps_posted"));
    const isPosted = philgepsAudits.some(
      (a: any) => a.entityId === pr.id || (a.details as any)?.rfqId === rfq.id
    );
    if (!isPosted) {
      throw new Error(
        "Under RA 12009 (NGPA) Article III / PhilGEPS electronic posting rules, procurement packages with ABC exceeding ₱50,000.00 require a documented PhilGEPS posting reference number before transmittal to BAC."
      );
    }
  }

  // Auto-adopt pre-canvass quotes into RFQ if supplier quotations are below minimum
  const currentQuotes = await db.select().from(supplierQuotations).where(eq(supplierQuotations.rfqId, rfq.id));
  if (currentQuotes.length < MIN_PRE_CANVASS_QUOTES) {
    const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.purchaseRequestId, rfq.purchaseRequestId)).limit(1);
    if (preCanvass) {
      const preQuotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvass.id));
      const existingSupplierIds = new Set(currentQuotes.map((q) => q.supplierId));
      const quotesToInsert = preQuotes
        .filter((q) => !existingSupplierIds.has(q.supplierId))
        .map((q) => ({
          rfqId: rfq.id,
          supplierId: q.supplierId,
          totalPrice: q.totalPrice,
          deliveryDays: q.deliveryDays,
          isCompliant: q.isCompliant,
          notes: q.notes
            ? `[Pre-Canvass ${preCanvass.preCanvassNumber}] ${q.notes}`
            : `Adopted from End-User Pre-Canvass ${preCanvass.preCanvassNumber}`,
        }));
      if (quotesToInsert.length > 0) {
        await db.insert(supplierQuotations).values(quotesToInsert);
      }
    }
  }

  const transmittalNumber = `BAC-T-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  await db.insert(bacTransmittals).values({
    transmittalNumber,
    purchaseRequestId: rfq.purchaseRequestId,
    fromOffice: "Procurement Unit",
    toOffice: input.toOffice?.trim() || "Bids and Awards Committee Secretariat",
    subject: input.subject?.trim() || `Transmittal of Retrieved RFQs for PR ${pr?.prNumber || rfq.rfqNumber} to BAC`,
    remarks: input.remarks?.trim() || `Retrieved supplier RFQ packages formally transmitted to BAC for Abstract of Quotations (AOQ) preparation.`,
    status: "sent",
    preparedById: user.id,
    sentAt: new Date(),
  });

  const [transmittal] = await db.select().from(bacTransmittals).where(eq(bacTransmittals.transmittalNumber, transmittalNumber)).limit(1);

  await auditWriter({
    entityType: "rfq_distribution",
    entityId: rfq.id,
    action: "transmitted_to_bac",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      rfqNumber: rfq.rfqNumber,
      transmittalNumber,
      status: "transmitted_to_bac",
    },
  });

  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;
  await notifyRoleGroup(["bac", "bac_secretariat"], {
    kind: "action_required",
    title: `RFQ Package Transmitted to BAC (${transmittalNumber})`,
    body: `Procurement Officer transmitted retrieved RFQ quotations for PR ${pr?.prNumber ?? ""}. Ready for AOQ creation.`,
    entityType: "bac_transmittal",
    entityId: transmittal?.id ?? rfq.id,
  });

  return transmittal;
}

export async function listPhilgepsPostings(user: User) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Procurement Officer or Staff.");
  }
  const [rfqList, prList, audits] = await Promise.all([
    db.select().from(rfqs).orderBy(desc(rfqs.createdAt)),
    db.select().from(purchaseRequests).orderBy(desc(purchaseRequests.createdAt)),
    db.select().from(auditTrails).where(eq(auditTrails.action, "philgeps_posted")).orderBy(desc(auditTrails.createdAt)),
  ]);

  return rfqList.map((rfq) => {
    const pr = prList.find((p) => p.id === rfq.purchaseRequestId);
    const audit = audits.find((a) => (a.details as any)?.rfqId === rfq.id || a.entityId === rfq.purchaseRequestId);
    const details = (audit?.details as any) || null;

    return {
      rfqId: rfq.id,
      rfqNumber: rfq.rfqNumber,
      purchaseRequestId: rfq.purchaseRequestId,
      prNumber: pr?.prNumber || `PR-#${rfq.purchaseRequestId}`,
      purpose: pr?.purpose || "",
      totalEstimate: pr?.totalEstimate || "0.00",
      isPosted: Boolean(audit),
      philgepsReferenceNumber: details?.philgepsReferenceNumber || null,
      postingDate: details?.postingDate || null,
      closingDate: details?.closingDate || null,
      remarks: details?.remarks || null,
      postedAt: audit?.createdAt || null,
    };
  });
}

export async function recordPhilgepsPosting(
  input: {
    purchaseRequestId: number;
    rfqId?: number;
    philgepsReferenceNumber: string;
    postingDate: Date;
    closingDate?: Date;
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Procurement Officer or Staff.");
  }
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  await writeAuditEvent({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "philgeps_posted",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      prNumber: pr.prNumber,
      rfqId: input.rfqId ?? null,
      philgepsReferenceNumber: input.philgepsReferenceNumber.trim(),
      postingDate: input.postingDate.toISOString(),
      closingDate: input.closingDate?.toISOString() ?? null,
      remarks: input.remarks?.trim() || null,
    },
  });

  return {
    success: true,
    purchaseRequestId: pr.id,
    philgepsReferenceNumber: input.philgepsReferenceNumber.trim(),
    postingDate: input.postingDate,
  };
}

export async function listOfficerPurchaseOrders(user: User) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Access restricted to Procurement Officer.");
  }
  const orders = await db.select().from(purchaseOrders).orderBy(desc(purchaseOrders.createdAt));
  const supplierIds = orders.map((o) => o.supplierId).filter(Boolean);
  const supplierList = supplierIds.length > 0
    ? await db.select().from(suppliers).where(inArray(suppliers.id, supplierIds))
    : [];
  const prIds = orders.map((o) => o.purchaseRequestId);
  const prList = prIds.length > 0
    ? await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, prIds))
    : [];
  const audits = await db.select().from(auditTrails).where(eq(auditTrails.action, "po_released_to_supplier")).orderBy(desc(auditTrails.createdAt));

  return orders.map((order) => {
    const supplier = supplierList.find((s) => s.id === order.supplierId) || null;
    const pr = prList.find((p) => p.id === order.purchaseRequestId) || null;
    const releaseAudit = audits.find((a) => a.entityId === order.id);
    const releaseDetails = (releaseAudit?.details as any) || null;

    return {
      order,
      supplier,
      purchaseRequest: pr,
      isReleased: order.status === "released" || Boolean(releaseAudit),
      releaseDetails: releaseDetails ? {
        releasedAt: releaseDetails.releasedAt,
        recipientName: releaseDetails.recipientName,
        releaseMode: releaseDetails.releaseMode,
        acknowledgementReference: releaseDetails.acknowledgementReference,
        remarks: releaseDetails.remarks,
      } : null,
    };
  });
}

export async function releasePurchaseOrder(
  input: {
    purchaseOrderId: number;
    releasedAt: Date;
    recipientName: string;
    releaseMode: "in_person_pickup" | "courier" | "electronic_mail";
    acknowledgementReference?: string;
    remarks?: string;
  },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Access restricted to Procurement Officer.");
  }
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!po) throw new Error("Purchase Order not found.");
  if (po.status !== "approved") {
    throw new Error("The Purchase Order must have Budget Officer obligation certification and HoPE approval before it can be released.");
  }

  await db.update(purchaseOrders).set({
    status: "released",
    updatedAt: new Date(),
  }).where(eq(purchaseOrders.id, po.id));

  await recordAudit({
    entityType: "purchase_order",
    entityId: po.id,
    action: "po_released_to_supplier",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      poNumber: po.poNumber,
      releasedAt: input.releasedAt.toISOString(),
      recipientName: input.recipientName.trim(),
      releaseMode: input.releaseMode,
      acknowledgementReference: input.acknowledgementReference?.trim() || null,
      remarks: input.remarks?.trim() || null,
    },
  });

  return { ...po, status: "released" as const };
}

export async function listDeliveryMonitoring(user: User) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Supply Officer, Procurement Staff, or Procurement Officer.");
  }
  const orders = await db.select().from(purchaseOrders).orderBy(desc(purchaseOrders.createdAt));
  const poIds = orders.map((o) => o.id);
  const receipts = poIds.length > 0
    ? await db.select().from(deliveryReceipts).where(inArray(deliveryReceipts.purchaseOrderId, poIds))
    : [];
  const supplierIds = orders.map((o) => o.supplierId).filter(Boolean);
  const supplierList = supplierIds.length > 0
    ? await db.select().from(suppliers).where(inArray(suppliers.id, supplierIds))
    : [];
  const prIds = orders.map((o) => o.purchaseRequestId);
  const prList = prIds.length > 0
    ? await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, prIds))
    : [];
  const prItemsList = prIds.length > 0
    ? await db.select().from(purchaseRequestItems).where(inArray(purchaseRequestItems.purchaseRequestId, prIds))
    : [];
  const iarAudits = await db.select().from(auditTrails).where(eq(auditTrails.action, "inspection_iar_recorded")).orderBy(desc(auditTrails.createdAt));

  return orders.map((order) => {
    const receipt = receipts.find((r) => r.purchaseOrderId === order.id) || null;
    const supplier = supplierList.find((s) => s.id === order.supplierId) || null;
    const pr = prList.find((p) => p.id === order.purchaseRequestId) || null;
    const items = prItemsList.filter((it) => it.purchaseRequestId === order.purchaseRequestId);
    const iarAudit = iarAudits.find((a) => a.entityId === order.id);
    const iarDetails = (iarAudit?.details as any) || null;

    return {
      order,
      supplier,
      purchaseRequest: pr,
      items,
      deliveryReceipt: receipt,
      iar: iarDetails ? {
        iarNumber: iarDetails.iarNumber,
        inspectionDate: iarDetails.inspectionDate,
        inspectedByName: iarDetails.inspectedByName,
        acceptanceStatus: iarDetails.acceptanceStatus,
        remarks: iarDetails.remarks,
      } : null,
    };
  });
}

export async function recordItemDelivery(
  input: {
    purchaseOrderId: number;
    items: Array<{
      itemId: number;
      deliveredQuantity: number;
      deliveryRemarks?: string;
    }>;
  },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Supply Officer, Procurement Staff, or Procurement Officer.");
  }
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!po) throw new Error("Purchase Order not found.");

  const prItems = await db
    .select()
    .from(purchaseRequestItems)
    .where(eq(purchaseRequestItems.purchaseRequestId, po.purchaseRequestId));
  const itemMap = new Map(prItems.map((i) => [i.id, i]));
  const now = new Date();

  let deliveredCount = 0;
  let partialCount = 0;
  let pendingCount = 0;

  for (const entry of input.items) {
    const existing = itemMap.get(entry.itemId);
    if (!existing) continue;
    const ordered = Number(existing.quantity) || 0;
    const clamped = Math.max(0, Math.min(ordered, Number(entry.deliveredQuantity) || 0));
    const status = clamped >= ordered && ordered > 0 ? "delivered" : clamped > 0 ? "partial" : "pending";

    await db
      .update(purchaseRequestItems)
      .set({
        deliveredQuantity: clamped.toFixed(2),
        deliveryStatus: status,
        deliveryRemarks: entry.deliveryRemarks?.trim() || null,
        deliveryCheckedById: user.id,
        deliveryCheckedAt: now,
      })
      .where(eq(purchaseRequestItems.id, existing.id));
  }

  const updatedItems = await db
    .select()
    .from(purchaseRequestItems)
    .where(eq(purchaseRequestItems.purchaseRequestId, po.purchaseRequestId));

  for (const it of updatedItems) {
    if (it.deliveryStatus === "delivered") deliveredCount++;
    else if (it.deliveryStatus === "partial") partialCount++;
    else pendingCount++;
  }

  await writeAuditEvent({
    entityType: "purchase_order",
    entityId: po.id,
    action: "item_delivery_checked",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      poNumber: po.poNumber,
      totalItems: updatedItems.length,
      deliveredCount,
      partialCount,
      pendingCount,
    },
  });

  return {
    purchaseOrderId: po.id,
    totalItems: updatedItems.length,
    deliveredCount,
    partialCount,
    pendingCount,
    allDelivered: updatedItems.length > 0 && deliveredCount === updatedItems.length,
  };
}

export async function recordInspectionMilestone(
  input: {
    purchaseOrderId: number;
    iarNumber: string;
    inspectionDate: Date;
    inspectedByName: string;
    acceptanceStatus: "accepted" | "rejected" | "partial";
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "admin"])) {
    throw new Error("Access restricted to Supply Officer, Procurement Staff, or Procurement Officer.");
  }
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!po) throw new Error("Purchase Order not found.");

  await writeAuditEvent({
    entityType: "purchase_order",
    entityId: po.id,
    action: "inspection_iar_recorded",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      poNumber: po.poNumber,
      iarNumber: input.iarNumber.trim(),
      inspectionDate: input.inspectionDate.toISOString(),
      inspectedByName: input.inspectedByName.trim(),
      acceptanceStatus: input.acceptanceStatus,
      remarks: input.remarks?.trim() || null,
    },
  });

  return { success: true, iarNumber: input.iarNumber, purchaseOrderId: po.id };
}

export async function createAppPpmpEntry(input: { fiscalYear: number; officeId: number; objectOfExpenditureId: number; catalogItemId?: number; description: string; plannedAmount: number; papCode?: string; projectTitle?: string; modeOfProcurement?: string; fundSource?: string; procurementSchedule?: string; remarks?: string }, user: User) {
  const db = await requireDb();
  await assertActiveCatalogItemIds([input.catalogItemId], db);
  await db.insert(appPpmpEntries).values({ ...input, catalogItemId: input.catalogItemId ?? null, papCode: input.papCode || null, projectTitle: input.projectTitle || null, modeOfProcurement: input.modeOfProcurement || "Small Value Procurement", fundSource: input.fundSource || null, procurementSchedule: input.procurementSchedule || null, remarks: input.remarks || null, plannedAmount: input.plannedAmount.toFixed(2), preparedById: user.id });
  const [entry] = await db.select().from(appPpmpEntries).where(and(eq(appPpmpEntries.officeId, input.officeId), eq(appPpmpEntries.description, input.description), eq(appPpmpEntries.fiscalYear, input.fiscalYear))).limit(1);
  if (!entry) throw new Error("APP/PPMP entry could not be created.");
  await writeAuditEvent({ entityType: "app_ppmp_entry", entityId: entry.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { fiscalYear: input.fiscalYear } });
  return entry;
}

export async function listUserProfiles() {
  const db = await requireDb();
  return db.select({ id: users.id, name: users.name, email: users.email, role: users.role, officeName: users.officeName, lastSignedIn: users.lastSignedIn }).from(users);
}

export async function updateUserProcurementRole(userId: number, role: ProcurementRole, actor: User) {
  const db = await requireDb();
  await db.update(users).set({ role }).where(eq(users.id, userId));
  await writeAuditEvent({ entityType: "user_profile", entityId: userId, action: "role_updated", performedById: actor.id, performedByRole: normalizeProcurementRole(actor.role), details: { assignedRole: role } });
}

export async function updateUserOffice(userId: number, officeName: string, actor: User) {
  const db = await requireDb();
  await db.update(users).set({ officeName: officeName.trim() || null }).where(eq(users.id, userId));
  await writeAuditEvent({ entityType: "user_profile", entityId: userId, action: "office_assigned", performedById: actor.id, performedByRole: normalizeProcurementRole(actor.role), details: { assignedOffice: officeName.trim() } });
}

export async function updateMyOffice(officeName: string, user: User) {
  const db = await requireDb();
  const [updated] = await db.update(users).set({ officeName: officeName.trim() || null }).where(eq(users.id, user.id)).returning();
  await writeAuditEvent({ entityType: "user_profile", entityId: user.id, action: "profile_office_updated", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { officeName: officeName.trim() } });
  return updated;
}


async function getDocumentEntityRequesterId(entityType: DocumentEntityType, entityId: number, db: ReturnType<typeof drizzle>) {
  if (entityType === "app_ppmp_entry") {
    const [entry] = await db.select().from(appPpmpEntries).where(eq(appPpmpEntries.id, entityId)).limit(1);
    return entry?.preparedById ?? null;
  }
  let purchaseRequestId: number | null = null;
  if (entityType === "purchase_request") purchaseRequestId = entityId;
  if (entityType === "pre_canvass") {
    const [record] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, entityId)).limit(1);
    purchaseRequestId = record?.purchaseRequestId ?? null;
  }
  if (entityType === "pre_canvass_quote") {
    const [quote] = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.id, entityId)).limit(1);
    if (quote) {
      const [record] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, quote.preCanvassId)).limit(1);
      purchaseRequestId = record?.purchaseRequestId ?? null;
    }
  }
  if (entityType === "abstract_of_canvass") {
    const [abstract] = await db.select().from(abstractsOfCanvass).where(eq(abstractsOfCanvass.id, entityId)).limit(1);
    if (abstract) {
      const [record] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, abstract.preCanvassId)).limit(1);
      purchaseRequestId = record?.purchaseRequestId ?? null;
    }
  }
  if (["purchase_order", "delivery_receipt", "pmr_log"].includes(entityType)) {
    let purchaseOrderId: number | null = entityType === "purchase_order" ? entityId : null;
    if (entityType === "delivery_receipt") {
      const [receipt] = await db.select().from(deliveryReceipts).where(eq(deliveryReceipts.id, entityId)).limit(1);
      purchaseOrderId = receipt?.purchaseOrderId ?? null;
    }
    if (entityType === "pmr_log") {
      const [pmr] = await db.select().from(pmrLogs).where(eq(pmrLogs.id, entityId)).limit(1);
      purchaseOrderId = pmr?.purchaseOrderId ?? null;
    }
    if (purchaseOrderId) {
      const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, purchaseOrderId)).limit(1);
      purchaseRequestId = order?.purchaseRequestId ?? null;
    }
  }
  if (!purchaseRequestId) return null;
  const [request] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  return request?.requestedById ?? null;
}

async function assertDocumentAccess(entityType: DocumentEntityType, entityId: number, user: User, db: ReturnType<typeof drizzle>) {
  const requesterId = await getDocumentEntityRequesterId(entityType, entityId, db);
  if (!requesterId) throw new Error("The procurement record selected for this document could not be found.");
  if (normalizeProcurementRole(user.role) === "end_user" && requesterId !== user.id) throw new Error("End-Users may upload documents only to their own procurement records.");
  return requesterId;
}

function resolveRealtimeNotificationMeta(input: {
  kind: WorkflowNotificationKind;
  entityType: string;
}): { type: NotificationType; linkUrl: string } {
  switch (input.entityType) {
    case "purchase_request":
      if (input.kind === "correction") {
        return { type: "approval", linkUrl: "/purchase-requests" };
      }
      if (input.kind === "action_required") {
        return { type: "approval", linkUrl: "/officer/pr-verification" };
      }
      return { type: "info", linkUrl: "/purchase-requests" };
    case "pre_canvass":
    case "abstract_of_canvass":
    case "quotation_abstract":
      return { type: "rfq", linkUrl: "/officer/aoq" };
    case "rfq":
    case "rfq_distribution":
      return { type: "rfq", linkUrl: "/officer/rfq-distribution" };
    case "bac_transmittal":
      return { type: "approval", linkUrl: "/officer/bac-resolution" };
    case "letter_of_notice":
      return { type: "approval", linkUrl: "/officer/notices" };
    case "purchase_order":
      return { type: "approval", linkUrl: "/purchase-orders" };
    case "delivery_receipt":
      return { type: "info", linkUrl: "/officer/delivery-monitoring" };
    case "pmr_log":
      return { type: "info", linkUrl: "/pmr-registry" };
    case "document":
      return { type: "document", linkUrl: "/documents" };
    default:
      return {
        type:
          input.kind === "action_required" || input.kind === "correction"
            ? "approval"
            : input.kind === "document"
              ? "document"
              : "info",
        linkUrl: "/notifications",
      };
  }
}

export async function createWorkflowNotification(input: { recipientUserId: number; kind: WorkflowNotificationKind; title: string; body: string; entityType: string; entityId: number }) {
  const db = await requireDb();
  await db.insert(workflowNotifications).values(input);

  // Mirror into `procurewise.notifications` (published to `supabase_realtime`)
  // so the top-right NotificationBell and Sonner toasts update live with 1-click deep links.
  try {
    const { type, linkUrl } = resolveRealtimeNotificationMeta(input);
    await sendNotification({
      db,
      userId: input.recipientUserId,
      type,
      title: input.title,
      message: input.body,
      linkUrl,
    });
  } catch (err) {
    console.warn("[ProcureWise Realtime Notification Warning] Failed to mirror workflow notification:", err);
  }

  // Non-blocking email dispatch to the recipient's personal account
  try {
    const [recipient] = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, input.recipientUserId))
      .limit(1);

    if (recipient?.email) {
      await Promise.race([
        sendWorkflowNotificationEmail({
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          title: input.title,
          body: input.body,
          kind: input.kind,
          entityType: input.entityType,
          entityId: input.entityId,
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Email dispatch timed out after 6 seconds")), 6000)
        ),
      ]);
    }
  } catch (err) {
    console.warn("[ProcureWise Notification Warning] Failed to dispatch workflow email:", err);
  }
}

export async function notifyRoles(roles: ProcurementRole[], input: Omit<Parameters<typeof createWorkflowNotification>[0], "recipientUserId">) {
  const db = await getDb();
  if (!db) return;
  const people = await db.select().from(users);
  const recipientIds = Array.from(new Set(people.filter((person) => roleCanAct(normalizeProcurementRole(person.role), roles)).map((person) => person.id)));
  await Promise.all(recipientIds.map((recipientUserId) => createWorkflowNotification({ ...input, recipientUserId })));
}

export async function createProcurementDocument(
  input: {
    entityType: DocumentEntityType;
    entityId: number;
    documentType: string;
    originalFileName: string;
    mimeType: string;
    dataBase64: string;
    replaceCategory?: string;
  },
  user: User,
  options?: OperationalServiceOptions
) {
  const data = Buffer.from(input.dataBase64, "base64");
  const validationError = validateProcurementDocumentUpload(input.mimeType, data.length, input.documentType, input.originalFileName);
  if (validationError) throw new Error(validationError);
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const putDocument = options?.putDocument ?? storagePut;
  const notifyUser = options?.notifyUser ?? createWorkflowNotification;
  const requesterId = await assertDocumentAccess(input.entityType, input.entityId, user, db);

  // If replacing an existing document category for this entity (e.g. PPMP, Market Scoping, Pre-Canvass)
  if (input.replaceCategory) {
    const isCategoryMatch = (docType: string, cat: string) => {
      const dt = docType.toLowerCase();
      const c = cat.toLowerCase();
      if (c.includes("ppmp")) return dt.includes("ppmp");
      if (c.includes("market") || c.includes("scoping")) return dt.includes("market") || dt.includes("scoping");
      if (c.includes("canvass") || c.includes("abstract") || c.includes("preliminary")) return dt.includes("canvass") || dt.includes("abstract") || dt.includes("preliminary");
      if (c.includes("corrected")) return dt.includes("corrected");
      return dt === c;
    };

    const existingDocs = await db.select().from(procurementDocuments).where(
      and(eq(procurementDocuments.entityType, input.entityType), eq(procurementDocuments.entityId, input.entityId))
    );
    const idsToDelete = existingDocs
      .filter((d) => isCategoryMatch(d.documentType, input.replaceCategory!))
      .map((d) => d.id);

    if (input.entityType === "purchase_request" && input.replaceCategory.toLowerCase().includes("ppmp")) {
      const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.entityId)).limit(1);
      if (pr?.ppmpEntryId) {
        const ppmpDocs = await db.select().from(procurementDocuments).where(
          and(eq(procurementDocuments.entityType, "app_ppmp_entry"), eq(procurementDocuments.entityId, pr.ppmpEntryId))
        );
        ppmpDocs.forEach((d) => idsToDelete.push(d.id));
      }
    }

    if (input.entityType === "purchase_request" && (input.replaceCategory.toLowerCase().includes("canvass") || input.replaceCategory.toLowerCase().includes("abstract"))) {
      const [pc] = await db.select().from(preCanvasses).where(eq(preCanvasses.purchaseRequestId, input.entityId)).limit(1);
      if (pc) {
        const pcDocs = await db.select().from(procurementDocuments).where(
          and(eq(procurementDocuments.entityType, "pre_canvass"), eq(procurementDocuments.entityId, pc.id))
        );
        pcDocs.forEach((d) => idsToDelete.push(d.id));
      }
    }

    if (idsToDelete.length > 0) {
      await db.delete(procurementDocuments).where(inArray(procurementDocuments.id, idsToDelete));
    }
  }

  const safeName = input.originalFileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180) || "procurement-document";
  const { key, url } = await putDocument(`procurewise/${input.entityType}/${input.entityId}/${Date.now()}_${safeName}`, data, input.mimeType);
  await db.insert(procurementDocuments).values({ entityType: input.entityType, entityId: input.entityId, documentType: input.documentType.trim() || "Supporting document", originalFileName: safeName, mimeType: input.mimeType, storageKey: key, storageUrl: url, fileSize: data.length, uploadedById: user.id });
  const [document] = await db.select().from(procurementDocuments).where(eq(procurementDocuments.storageKey, key)).limit(1);
  if (!document) throw new Error("The document record could not be saved.");
  await recordAudit({ entityType: input.entityType, entityId: input.entityId, action: "document_attached", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { documentType: document.documentType, fileName: safeName, replacedCategory: input.replaceCategory || null } });
  if (requesterId !== user.id) await notifyUser({ recipientUserId: requesterId, kind: "document", title: "A procurement document was attached", body: `${document.documentType}: ${safeName}`, entityType: input.entityType, entityId: input.entityId });
  return document;
}

export async function deleteProcurementDocument(documentId: number, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const [doc] = await db.select().from(procurementDocuments).where(eq(procurementDocuments.id, documentId)).limit(1);
  if (!doc) throw new Error("Document not found.");
  await assertDocumentAccess(doc.entityType as DocumentEntityType, doc.entityId, user, db);
  await db.delete(procurementDocuments).where(eq(procurementDocuments.id, documentId));
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  await recordAudit({
    entityType: doc.entityType as DocumentEntityType,
    entityId: doc.entityId,
    action: "document_deleted",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: { documentType: doc.documentType, fileName: doc.originalFileName },
  });
  return { success: true };
}

export async function listProcurementDocuments(user: User) {
  const db = await requireDb();
  const documents = await db.select().from(procurementDocuments);
  if (normalizeProcurementRole(user.role) !== "end_user") return documents;
  const visible = await Promise.all(documents.map(async (document) => ({ document, requesterId: await getDocumentEntityRequesterId(document.entityType as DocumentEntityType, document.entityId, db) })));
  return visible.filter(({ requesterId }) => requesterId === user.id).map(({ document }) => document);
}

export async function listWorkflowCorrections(user: User) {
  const db = await requireDb();
  return normalizeProcurementRole(user.role) === "end_user"
    ? db.select().from(workflowCorrections).where(eq(workflowCorrections.assignedToId, user.id))
    : db.select().from(workflowCorrections);
}

export async function listWorkflowNotifications(user: User) {
  const db = await requireDb();
  return db.select().from(workflowNotifications).where(eq(workflowNotifications.recipientUserId, user.id));
}

export async function markWorkflowNotificationRead(notificationId: number, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const [notification] = await db.select().from(workflowNotifications).where(eq(workflowNotifications.id, notificationId)).limit(1);
  if (!notification || notification.recipientUserId !== user.id) throw new Error("Notification not found.");
  if (!notification.readAt) await db.update(workflowNotifications).set({ readAt: new Date() }).where(eq(workflowNotifications.id, notificationId));
}

export async function requestPreCanvassCorrection(input: { preCanvassId: number; reason: string }, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyUser = options?.notifyUser ?? createWorkflowNotification;
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, input.preCanvassId)).limit(1);
  if (!preCanvass || preCanvass.status !== "submitted") throw new Error("Only a submitted Pre-Canvass package can be returned for correction.");
  const [purchaseRequest] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, preCanvass.purchaseRequestId)).limit(1);
  if (!purchaseRequest) throw new Error("The linked Purchase Request could not be found.");
  await db.update(preCanvasses).set({ status: "draft" }).where(eq(preCanvasses.id, preCanvass.id));
  if (purchaseRequest.status === "procurement_review") await db.update(purchaseRequests).set({ status: "draft" }).where(eq(purchaseRequests.id, purchaseRequest.id));
  await db.insert(workflowCorrections).values({ entityType: "pre_canvass", entityId: preCanvass.id, requestedById: user.id, assignedToId: purchaseRequest.requestedById, reason: input.reason.trim() });
  const [correction] = await db.select().from(workflowCorrections).where(and(eq(workflowCorrections.entityType, "pre_canvass"), eq(workflowCorrections.entityId, preCanvass.id), eq(workflowCorrections.assignedToId, purchaseRequest.requestedById), eq(workflowCorrections.status, "open"))).limit(1);
  await recordAudit({ entityType: "pre_canvass", entityId: preCanvass.id, action: "returned_for_correction", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { reason: input.reason.trim() } });
  await notifyUser({ recipientUserId: purchaseRequest.requestedById, kind: "correction", title: "Pre-Canvass returned for correction", body: input.reason.trim(), entityType: "pre_canvass", entityId: preCanvass.id });
  return correction;
}

export async function rejectPreCanvass(input: { preCanvassId: number; reason: string; remarks?: string }, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyUser = options?.notifyUser ?? createWorkflowNotification;
  const reason = input.reason.trim();
  if (reason.length < 10) throw new Error("An RFQ rejection reason of at least 10 characters is required.");
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, input.preCanvassId)).limit(1);
  if (!preCanvass || !["submitted", "draft"].includes(preCanvass.status)) throw new Error("Only an active Pre-Canvass package can be rejected.");
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, preCanvass.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("The linked Purchase Request could not be found.");
  await db.update(preCanvasses).set({ status: "rejected", updatedAt: new Date() }).where(eq(preCanvasses.id, preCanvass.id));
  await db.update(purchaseRequests).set({ status: "rejected", updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));
  await recordAudit({ entityType: "pre_canvass", entityId: preCanvass.id, action: "rejected", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { preCanvassNumber: preCanvass.preCanvassNumber, purchaseRequestId: pr.id, reason, remarks: input.remarks?.trim() || null } });
  await recordAudit({ entityType: "purchase_request", entityId: pr.id, action: "rejected", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { prNumber: pr.prNumber, source: "rfq", reason, remarks: input.remarks?.trim() || null } });
  await notifyUser({ recipientUserId: pr.requestedById, kind: "status_change", title: `RFQ ${preCanvass.preCanvassNumber} rejected`, body: input.remarks?.trim() ? `${reason} — ${input.remarks.trim()}` : reason, entityType: "pre_canvass", entityId: preCanvass.id });
  return { ...preCanvass, status: "rejected" };
}

export async function rejectRfq(input: { rfqId: number; reason: string; remarks?: string }, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyUser = options?.notifyUser ?? createWorkflowNotification;
  const reason = input.reason.trim();
  if (reason.length < 10) throw new Error("An RFQ rejection reason of at least 10 characters is required.");
  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
  if (!rfq || ["rejected", "closed"].includes(rfq.status)) throw new Error("Only an active RFQ can be rejected.");
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, rfq.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("The linked Purchase Request could not be found.");
  await db.update(rfqs).set({ status: "rejected", updatedAt: new Date() }).where(eq(rfqs.id, rfq.id));
  await db.update(purchaseRequests).set({ status: "rejected", updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));
  await recordAudit({ entityType: "rfq", entityId: rfq.id, action: "rejected", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { rfqNumber: rfq.rfqNumber, purchaseRequestId: pr.id, reason, remarks: input.remarks?.trim() || null } });
  await recordAudit({ entityType: "purchase_request", entityId: pr.id, action: "rejected", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { prNumber: pr.prNumber, source: "rfq", reason, remarks: input.remarks?.trim() || null } });
  await notifyUser({ recipientUserId: pr.requestedById, kind: "status_change", title: `RFQ ${rfq.rfqNumber} rejected`, body: input.remarks?.trim() ? `${reason} — ${input.remarks.trim()}` : reason, entityType: "rfq", entityId: rfq.id });
  return { ...rfq, status: "rejected" };
}

export async function recordPreCanvassResubmission(preCanvassId: number, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;
  const openCorrections = await db.select().from(workflowCorrections).where(and(eq(workflowCorrections.entityType, "pre_canvass"), eq(workflowCorrections.entityId, preCanvassId), eq(workflowCorrections.assignedToId, user.id), eq(workflowCorrections.status, "open")));
  if (openCorrections.length) {
    await db.update(workflowCorrections).set({ status: "resubmitted", resolvedAt: new Date() }).where(and(eq(workflowCorrections.entityType, "pre_canvass"), eq(workflowCorrections.entityId, preCanvassId), eq(workflowCorrections.assignedToId, user.id), eq(workflowCorrections.status, "open")));
  }
  await notifyRoleGroup(["procurement_officer"], { kind: "action_required", ...describePreCanvassHandoff(openCorrections.length > 0), entityType: "pre_canvass", entityId: preCanvassId });
}

export async function requestAbstractCorrection(input: { preCanvassId: number; reason: string }, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyUser = options?.notifyUser ?? createWorkflowNotification;
  const [abstract] = await db.select().from(abstractsOfCanvass).where(eq(abstractsOfCanvass.preCanvassId, input.preCanvassId)).limit(1);
  if (!abstract || abstract.status !== "recommended") throw new Error("Only an Abstract awaiting an administrative decision can be returned for correction.");
  await db.update(abstractsOfCanvass).set({ status: "returned", decidedById: user.id, decisionRemarks: input.reason.trim() }).where(eq(abstractsOfCanvass.id, abstract.id));
  await db.insert(workflowCorrections).values({ entityType: "abstract_of_canvass", entityId: abstract.id, requestedById: user.id, assignedToId: abstract.preparedById, reason: input.reason.trim() });
  const [correction] = await db.select().from(workflowCorrections).where(and(eq(workflowCorrections.entityType, "abstract_of_canvass"), eq(workflowCorrections.entityId, abstract.id), eq(workflowCorrections.assignedToId, abstract.preparedById), eq(workflowCorrections.status, "open"))).limit(1);
  await recordAudit({ entityType: "abstract_of_canvass", entityId: abstract.id, action: "returned_for_correction", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { reason: input.reason.trim() } });
  await notifyUser({ recipientUserId: abstract.preparedById, kind: "correction", title: "Abstract returned for correction", body: input.reason.trim(), entityType: "abstract_of_canvass", entityId: abstract.id });
  return correction;
}

export async function resubmitAbstract(preCanvassId: number, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;
  const [abstract] = await db.select().from(abstractsOfCanvass).where(eq(abstractsOfCanvass.preCanvassId, preCanvassId)).limit(1);
  if (!abstract || abstract.status !== "returned" || abstract.preparedById !== user.id) throw new Error("Only the assigned Procurement Officer may resubmit this returned Abstract.");
  await db.update(abstractsOfCanvass).set({ status: "recommended", decidedById: null, decisionRemarks: null }).where(eq(abstractsOfCanvass.id, abstract.id));
  await db.update(workflowCorrections).set({ status: "resubmitted", resolvedAt: new Date() }).where(and(eq(workflowCorrections.entityType, "abstract_of_canvass"), eq(workflowCorrections.entityId, abstract.id), eq(workflowCorrections.assignedToId, user.id), eq(workflowCorrections.status, "open")));
  await notifyRoleGroup(["administrative_approver"], { kind: "action_required", title: "Abstract resubmitted", body: "A corrected Abstract of Canvass is ready for a new administrative decision.", entityType: "abstract_of_canvass", entityId: abstract.id });
}

export async function requestPurchaseOrderCorrection(input: { purchaseOrderId: number; reason: string }, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyUser = options?.notifyUser ?? createWorkflowNotification;
  const [purchaseOrder] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!purchaseOrder || purchaseOrder.status !== "issued") throw new Error("Only an issued Purchase Order can be returned for correction before delivery is recorded.");
  await db.update(purchaseOrders).set({ status: "returned" }).where(eq(purchaseOrders.id, purchaseOrder.id));
  await db.insert(workflowCorrections).values({ entityType: "purchase_order", entityId: purchaseOrder.id, requestedById: user.id, assignedToId: purchaseOrder.generatedById, reason: input.reason.trim() });
  const [correction] = await db.select().from(workflowCorrections).where(and(eq(workflowCorrections.entityType, "purchase_order"), eq(workflowCorrections.entityId, purchaseOrder.id), eq(workflowCorrections.assignedToId, purchaseOrder.generatedById), eq(workflowCorrections.status, "open"))).limit(1);
  await recordAudit({ entityType: "purchase_order", entityId: purchaseOrder.id, action: "returned_for_correction", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { reason: input.reason.trim() } });
  await notifyUser({ recipientUserId: purchaseOrder.generatedById, kind: "correction", title: "Purchase Order returned for correction", body: input.reason.trim(), entityType: "purchase_order", entityId: purchaseOrder.id });
  return correction;
}

export async function resubmitPurchaseOrder(purchaseOrderId: number, user: User, options?: OperationalServiceOptions) {
  const db = options?.db ?? await requireDb();
  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;
  const [purchaseOrder] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, purchaseOrderId)).limit(1);
  if (!purchaseOrder || purchaseOrder.status !== "returned" || purchaseOrder.generatedById !== user.id) throw new Error("Only the issuing Procurement Officer may reissue this returned Purchase Order.");
  await db.update(purchaseOrders).set({ status: "issued" }).where(eq(purchaseOrders.id, purchaseOrder.id));
  await db.update(workflowCorrections).set({ status: "resubmitted", resolvedAt: new Date() }).where(and(eq(workflowCorrections.entityType, "purchase_order"), eq(workflowCorrections.entityId, purchaseOrder.id), eq(workflowCorrections.assignedToId, user.id), eq(workflowCorrections.status, "open")));
  await notifyRoleGroup(["administrative_approver"], { kind: "status_change", title: "Purchase Order reissued", body: "A corrected Purchase Order has been reissued and is ready for monitored delivery.", entityType: "purchase_order", entityId: purchaseOrder.id });
}

export async function listPurchaseRequests(user: User) {
  const db = await requireDb();
  const records = normalizeProcurementRole(user.role) === "end_user"
    ? db.select().from(purchaseRequests).where(eq(purchaseRequests.requestedById, user.id)).orderBy(desc(purchaseRequests.createdAt), desc(purchaseRequests.id))
    : db.select().from(purchaseRequests).orderBy(desc(purchaseRequests.createdAt), desc(purchaseRequests.id));
  const [archivedArchives, allDecisions, allAudits] = await Promise.all([
    db.select().from(testRecordArchives).where(isNull(testRecordArchives.cleanedAt)),
    db.select().from(purchaseRequestDecisions),
    db.select().from(auditTrails).where(eq(auditTrails.entityType, "purchase_request")),
  ]);
  const archivedPpmpEntryIds = new Set(archivedArchives.map((archive) => archive.ppmpEntryId));
  const activeRecords = (await records).filter((record) => !record.ppmpEntryId || !archivedPpmpEntryIds.has(record.ppmpEntryId));
  activeRecords.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id);

  return activeRecords.map((pr) => {
    const prDecisions = allDecisions.filter((d) => d.purchaseRequestId === pr.id);
    const prAudits = allAudits.filter((a) => a.entityId === pr.id);
    const rejections = prDecisions.filter((d) => d.decisionType === "rejected");
    const fallbackAuditRejections = prAudits.filter((a) => a.action === "rejected");
    const rejectionCount = Math.max(rejections.length, fallbackAuditRejections.length);
    const latestRejectionReason = rejections.at(-1)?.reason
      || rejections.at(-1)?.remarks
      || (fallbackAuditRejections.at(-1)?.details?.reason as string | undefined)
      || null;
    const returns = prDecisions.filter((d) => d.decisionType === "returned");
    const fallbackAuditReturns = prAudits.filter((a) => a.action === "returned");
    const returnCount = Math.max(returns.length, fallbackAuditReturns.length);
    const latestReturnReason = returns.at(-1)?.reason
      || returns.at(-1)?.remarks
      || (fallbackAuditReturns.at(-1)?.details?.reason as string | undefined)
      || null;
    const latestDecisionDate = prDecisions.at(-1)?.createdAt || pr.updatedAt || pr.createdAt;
    return {
      ...pr,
      rejectionCount,
      latestRejectionReason,
      returnCount,
      latestReturnReason,
      latestDecisionDate,
    };
  });
}

export async function getPurchaseRequestDetail(purchaseRequestId: number, user: User) {
  const db = await requireDb();
  const [purchaseRequest] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  if (!purchaseRequest) throw new Error("Purchase Request not found.");
  if (normalizeProcurementRole(user.role) === "end_user" && purchaseRequest.requestedById !== user.id) throw new Error("End-Users may access only their own Purchase Requests.");
  const items = await db.select().from(purchaseRequestItems).where(eq(purchaseRequestItems.purchaseRequestId, purchaseRequestId));

  const [linkedPpmp] = purchaseRequest.ppmpEntryId
    ? await db.select().from(appPpmpEntries).where(eq(appPpmpEntries.id, purchaseRequest.ppmpEntryId)).limit(1)
    : [];

  const [linkedPreCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.purchaseRequestId, purchaseRequestId)).limit(1);
  const rawQuotes = linkedPreCanvass
    ? await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, linkedPreCanvass.id))
    : [];
  const allSuppliers = await db.select().from(suppliers);
  const supplierMap = new Map(allSuppliers.map((s) => [s.id, s]));
  const mappedQuotes = rawQuotes.map((q) => ({
    ...q,
    supplierName: supplierMap.get(q.supplierId)?.companyName || null,
    supplier: supplierMap.get(q.supplierId) || null,
  }));

  const docConditions = [
    and(eq(procurementDocuments.entityType, "purchase_request"), eq(procurementDocuments.entityId, purchaseRequestId)),
    ...(linkedPreCanvass ? [and(eq(procurementDocuments.entityType, "pre_canvass"), eq(procurementDocuments.entityId, linkedPreCanvass.id))] : []),
    ...(purchaseRequest.ppmpEntryId ? [and(eq(procurementDocuments.entityType, "app_ppmp_entry"), eq(procurementDocuments.entityId, purchaseRequest.ppmpEntryId))] : []),
  ];
  const documents = docConditions.length > 0
    ? await db.select().from(procurementDocuments).where(or(...docConditions)).orderBy(desc(procurementDocuments.id))
    : [];

  const uploadedPpmpDoc =
    documents.find((d) => d.documentType.toLowerCase().includes("ppmp")) || null;
  const marketScopingDoc =
    documents.find(
      (d) =>
        d.documentType.toLowerCase().includes("market") ||
        d.documentType.toLowerCase().includes("scoping")
    ) || null;
  const preCanvassDoc =
    documents.find(
      (d) =>
        d.documentType.toLowerCase().includes("abstract") ||
        d.documentType.toLowerCase().includes("pre-canvass") ||
        d.documentType.toLowerCase().includes("preliminary")
    ) ||
    documents.find((d) => d.entityType === "pre_canvass") ||
    null;

  const corrections = await db.select().from(workflowCorrections).where(
    and(eq(workflowCorrections.entityType, "purchase_request"), eq(workflowCorrections.entityId, purchaseRequestId))
  );

  const activeDocuments: typeof documents = [];
  if (uploadedPpmpDoc) activeDocuments.push(uploadedPpmpDoc);
  if (marketScopingDoc) activeDocuments.push(marketScopingDoc);
  if (preCanvassDoc) activeDocuments.push(preCanvassDoc);

  for (const doc of documents) {
    const dt = doc.documentType.toLowerCase();
    const isPpmp = dt.includes("ppmp");
    const isMarket = dt.includes("market") || dt.includes("scoping");
    const isPreCanvass = dt.includes("abstract") || dt.includes("pre-canvass") || dt.includes("preliminary") || doc.entityType === "pre_canvass";
    if (!isPpmp && !isMarket && !isPreCanvass) {
      if (!activeDocuments.some((ad) => ad.id === doc.id)) {
        activeDocuments.push(doc);
      }
    }
  }

  return {
    purchaseRequest,
    items,
    linkedPpmp: linkedPpmp || null,
    preCanvass: linkedPreCanvass || null,
    preCanvassQuotes: mappedQuotes,
    documents: activeDocuments,
    uploadedPpmpDoc,
    marketScopingDoc,
    preCanvassDoc,
    corrections,
  };
}

export async function createPurchaseRequest(input: { purpose: string; category?: string; ppmpFileName?: string; fundSource?: string; fundCluster?: string; responsibilityCenterCode?: string; requesterDesignation?: string; requestedSignatoryId?: number; approvedSignatoryId?: number; ppmpEntryId?: number; officeId: number; objectOfExpenditureId: number; items: Array<{ catalogItemId?: number; stockPropertyNo?: string; description: string; specification?: string; quantity: number; unit: string; estimatedUnitCost: number }> }, user: User, options?: Pick<OperationalServiceOptions, "db" | "recordAudit">) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const totalEstimate = input.items.reduce((sum, item) => sum + item.quantity * item.estimatedUnitCost, 0);
  if (totalEstimate <= 0) throw new Error("A Purchase Request must contain at least one item with a positive estimated cost.");
  if (input.ppmpEntryId) {
    const [ppmp] = await db.select().from(appPpmpEntries).where(eq(appPpmpEntries.id, input.ppmpEntryId)).limit(1);
    if (ppmp && ppmp.plannedAmount) {
      const budgetCeiling = Number(ppmp.plannedAmount);
      if (budgetCeiling > 0 && totalEstimate > budgetCeiling + 0.01) {
        throw new Error(`Total Estimated Cost (₱${totalEstimate.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) exceeds the Approved PPMP Budget Ceiling of ₱${budgetCeiling.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`);
      }
    }
  }
  await assertActiveCatalogItemIds(input.items.map((item) => item.catalogItemId), db);
  const [requestedRows, approvedRows] = await Promise.all([
    input.requestedSignatoryId ? db.select().from(procurementSignatories).where(eq(procurementSignatories.id, input.requestedSignatoryId)).limit(1) : Promise.resolve([]),
    input.approvedSignatoryId ? db.select().from(procurementSignatories).where(eq(procurementSignatories.id, input.approvedSignatoryId)).limit(1) : Promise.resolve([]),
  ]);
  const requestedSignatory = requestedRows[0];
  const approvedSignatory = approvedRows[0];
  if (input.requestedSignatoryId && (!requestedSignatory || !requestedSignatory.isActive || !requestedSignatory.mayRequest)) throw new Error("Select an active signatory authorized to request Purchase Requests.");
  if (input.approvedSignatoryId && (!approvedSignatory || !approvedSignatory.isActive || !approvedSignatory.mayApprove)) throw new Error("Select an active signatory authorized to approve Purchase Requests.");
  const prNumber = `PR-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  const trackingToken = randomUUID().replaceAll("-", "");
  await db.insert(purchaseRequests).values({
    prNumber,
    purpose: input.purpose,
    fundSource: input.fundSource || null,
    fundCluster: input.fundCluster || "01101101",
    responsibilityCenterCode: input.responsibilityCenterCode || null,
    requesterDesignation: input.requesterDesignation || null,
    requestedSignatoryId: requestedSignatory?.id ?? null,
    requestedSignatoryName: requestedSignatory?.fullName ?? null,
    approvedSignatoryId: approvedSignatory?.id ?? null,
    approvedSignatoryName: approvedSignatory?.fullName ?? null,
    approvedSignatoryDesignation: approvedSignatory?.designation ?? null,
    officeId: input.officeId,
    objectOfExpenditureId: input.objectOfExpenditureId,
    totalEstimate: totalEstimate.toFixed(2),
    requestedById: user.id,
    trackingToken,
    ppmpEntryId: input.ppmpEntryId ?? null,
  });
  const [created] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.prNumber, prNumber)).limit(1);
  if (!created) throw new Error("The Purchase Request could not be created.");
  await db.insert(purchaseRequestItems).values(input.items.map((item) => ({
    purchaseRequestId: created.id,
    catalogItemId: item.catalogItemId ?? null,
    stockPropertyNo: item.stockPropertyNo || null,
    description: item.description,
    specification: item.specification || null,
    quantity: item.quantity.toFixed(2),
    unit: item.unit,
    estimatedUnitCost: item.estimatedUnitCost.toFixed(2),
    totalCost: (item.quantity * item.estimatedUnitCost).toFixed(2),
  })));

  // Non-blocking dual-recipient email notification dispatch (BSC-PRO-QP-95-1 Step 5.1)
  const appBaseUrl = (process.env.PUBLIC_APP_URL || process.env.VITE_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const emailResult = await sendPrSubmissionNotifications({
    recipientEmail: user.email || "enduser@bsc.edu.ph",
    recipientName: user.name || requestedSignatory?.fullName || "BSC End-User",
    prTrackingNumber: prNumber,
    category: input.category || "Office Supplies",
    itemCount: input.items.length,
    totalEstimatedBudget: totalEstimate,
    ppmpFileName: input.ppmpFileName || "Approved Department PPMP",
    purpose: input.purpose,
    dashboardUrl: `${appBaseUrl}/purchase-requests`,
  });

  await recordAudit({
    entityType: "purchase_request",
    entityId: created.id,
    action: "created",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      prNumber,
      category: input.category || null,
      ppmpFileName: input.ppmpFileName || null,
      requestedSignatoryId: requestedSignatory?.id ?? null,
      approvedSignatoryId: approvedSignatory?.id ?? null,
      notification_status: emailResult.status,
      notification_recipient: emailResult.recipientEmail,
      notification_procurement_office: emailResult.procurementOfficeEmail,
    },
  });
  return created;
}

async function requirePreliminaryQuotationAttachment(db: ReturnType<typeof drizzle>, preCanvassId: number) {
  const [attachment] = await db
    .select()
    .from(procurementDocuments)
    .where(and(
      eq(procurementDocuments.entityType, "pre_canvass"),
      eq(procurementDocuments.entityId, preCanvassId),
      eq(procurementDocuments.documentType, "Preliminary Abstract of Quotations")
    ))
    .limit(1);
  if (!attachment) {
    throw new Error("Upload the preliminary quotation attachment before submitting the complete package.");
  }
}

export async function advancePurchaseRequest(input: { purchaseRequestId: number; nextStatus: PrStatus }, user: User, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");
  const update: Partial<typeof purchaseRequests.$inferInsert> = { status: input.nextStatus };
  if (input.nextStatus === "procurement_review") {
    if (!pr.ppmpEntryId) throw new Error("Link the Purchase Request to a PPMP entry before forwarding the procurement package.");
    const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.purchaseRequestId, pr.id)).limit(1);
    if (preCanvass) {
      const quotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvass.id));
      if (quotes.length < MIN_PRE_CANVASS_QUOTES) {
        throw new Error("Submit a complete Pre-Canvass before forwarding the procurement package.");
      }
      const [attachment] = await db.select().from(procurementDocuments).where(and(eq(procurementDocuments.entityType, "pre_canvass"), eq(procurementDocuments.entityId, preCanvass.id))).limit(1);
      if (preCanvass.status === "draft" && quotes.length >= MIN_PRE_CANVASS_QUOTES) {
        await db.update(preCanvasses).set({ status: "submitted", updatedAt: new Date() }).where(eq(preCanvasses.id, preCanvass.id));
        await recordAudit({
          entityType: "pre_canvass",
          entityId: preCanvass.id,
          action: "submitted_to_procurement",
          performedById: user.id,
          performedByRole: normalizeProcurementRole(user.role),
          details: { autoSubmittedOnPrForward: true },
        });
      }
    }

    let [allotment] = await db.select().from(budgetAllotments).where(and(eq(budgetAllotments.officeId, pr.officeId), eq(budgetAllotments.objectOfExpenditureId, pr.objectOfExpenditureId), eq(budgetAllotments.fiscalYear, new Date().getFullYear()))).limit(1);
    if (!allotment) {
      const initialAmount = Math.max(Number(pr.totalEstimate) * 2, 1000000);
      try {
        await db.insert(budgetAllotments).values({
          officeId: pr.officeId,
          objectOfExpenditureId: pr.objectOfExpenditureId,
          fiscalYear: new Date().getFullYear(),
          allottedAmount: initialAmount.toFixed(2),
          committedAmount: "0.00",
          createdById: user.id,
        });
        [allotment] = await db.select().from(budgetAllotments).where(and(eq(budgetAllotments.officeId, pr.officeId), eq(budgetAllotments.objectOfExpenditureId, pr.objectOfExpenditureId), eq(budgetAllotments.fiscalYear, new Date().getFullYear()))).limit(1);
      } catch {
        [allotment] = await db.select().from(budgetAllotments).where(and(eq(budgetAllotments.officeId, pr.officeId), eq(budgetAllotments.objectOfExpenditureId, pr.objectOfExpenditureId), eq(budgetAllotments.fiscalYear, new Date().getFullYear()))).limit(1);
      }
    }
    if (!allotment) throw new Error("No matching budget allotment exists for this office and object of expenditure.");
    if (!validatePrBudgetSubmission({ allottedAmount: allotment.allottedAmount, committedAmount: allotment.committedAmount, purchaseRequestAmount: pr.totalEstimate }).allowed) throw new Error("The Purchase Request exceeds the available office-level budget allotment.");
    update.submittedAt = new Date();
  }
  if (input.nextStatus === "approval_review") update.procurementReviewedById = user.id;
  if (input.nextStatus === "approved") update.administrativeApprovedById = user.id;
  await db.update(purchaseRequests).set(update).where(eq(purchaseRequests.id, pr.id));
  if (input.nextStatus === "procurement_review") {
    await db.update(budgetAllotments).set({ committedAmount: sql`${budgetAllotments.committedAmount} + ${pr.totalEstimate}` }).where(and(eq(budgetAllotments.officeId, pr.officeId), eq(budgetAllotments.objectOfExpenditureId, pr.objectOfExpenditureId), eq(budgetAllotments.fiscalYear, new Date().getFullYear())));
  }
  await recordAudit({ entityType: "purchase_request", entityId: pr.id, action: `status:${input.nextStatus}`, performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { prNumber: pr.prNumber } });
  return { ...pr, ...update };
}

export async function verifyPurchaseRequestPackage(
  purchaseRequestId: number,
  user: User,
  options?: ProcurementWorkflowOptions & { categorySegregationVerified?: boolean }
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Your assigned role is not authorized to verify Purchase Requests.");
  }
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");
  if (pr.status === "draft") {
    throw new Error("Draft Purchase Requests must be submitted by the End-User before officer verification.");
  }

  await db.update(purchaseRequests).set({ procurementReviewedById: user.id, updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));
  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "officer_verified",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      prNumber: pr.prNumber,
      verifiedById: user.id,
      categorySegregationVerified: options?.categorySegregationVerified ?? true,
      section511Compliant: true,
    },
  });
  return { ...pr, procurementReviewedById: user.id };
}

export async function returnPurchaseRequestForRevision(
  input: { purchaseRequestId: number; reason: string; remarks?: string },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Your assigned role is not authorized to return Purchase Requests.");
  }
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  await db.update(purchaseRequests).set({ status: "returned", procurementReviewedById: null, updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));
  await db.insert(purchaseRequestDecisions).values({
    purchaseRequestId: pr.id,
    decisionType: "returned",
    fromStatus: pr.status,
    toStatus: "returned",
    reason: input.reason.trim(),
    remarks: input.remarks?.trim() || null,
    performedById: user.id,
    performedByRole: actorRole,
    createdAt: new Date(),
  });
  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "returned_for_revision",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      prNumber: pr.prNumber,
      reason: input.reason,
      remarks: input.remarks || input.reason,
      section511NonCompliant: true,
    },
  });

  // 1. Specifically notify the requester who created this PR
  if (pr.requestedById) {
    await createWorkflowNotification({
      recipientUserId: pr.requestedById,
      kind: "action_required",
      title: `Purchase Request ${pr.prNumber} Returned for Revision`,
      body: input.remarks || input.reason || "Your Purchase Request was returned for revision.",
      entityType: "purchase_request",
      entityId: pr.id,
    });

    await db.insert(workflowCorrections).values({
      entityType: "purchase_request",
      entityId: pr.id,
      requestedById: user.id,
      assignedToId: pr.requestedById,
      reason: input.reason.trim(),
      status: "open",
      createdAt: new Date(),
    });
  }

  // 2. Also broadcast role notification to active procurement officers and staff
  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;
  await notifyRoleGroup(["procurement_staff"], {
    kind: "status_change",
    title: `Purchase Request ${pr.prNumber} Returned for Revision`,
    body: input.remarks || input.reason,
    entityType: "purchase_request",
    entityId: pr.id,
  });

  return { ...pr, status: "returned" as const };
}

export async function listOfficerPrVerifications(user: User) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Access restricted to Procurement Officer.");
  }
  const allPrs = await db.select().from(purchaseRequests).orderBy(desc(purchaseRequests.createdAt), desc(purchaseRequests.id));
  const prIds = allPrs.map((p) => p.id);
  const items = prIds.length > 0
    ? await db.select().from(purchaseRequestItems).where(inArray(purchaseRequestItems.purchaseRequestId, prIds))
    : [];
  const ppmpIds = allPrs.map((p) => p.ppmpEntryId).filter((id): id is number => typeof id === "number");
  const ppmpEntries = ppmpIds.length > 0
    ? await db.select().from(appPpmpEntries).where(inArray(appPpmpEntries.id, ppmpIds))
    : [];

  const prPreCanvasses = prIds.length > 0
    ? await db.select().from(preCanvasses).where(inArray(preCanvasses.purchaseRequestId, prIds))
    : [];
  const preCanvassIds = prPreCanvasses.map((pc) => pc.id);

  const quotes = preCanvassIds.length > 0
    ? await db.select().from(preCanvassQuotes).where(inArray(preCanvassQuotes.preCanvassId, preCanvassIds))
    : [];
  const allSuppliers = await db.select().from(suppliers);
  const supplierMap = new Map(allSuppliers.map((s) => [s.id, s]));

  const docConditions = [
    ...(prIds.length > 0 ? [and(eq(procurementDocuments.entityType, "purchase_request"), inArray(procurementDocuments.entityId, prIds))] : []),
    ...(preCanvassIds.length > 0 ? [and(eq(procurementDocuments.entityType, "pre_canvass"), inArray(procurementDocuments.entityId, preCanvassIds))] : []),
    ...(ppmpIds.length > 0 ? [and(eq(procurementDocuments.entityType, "app_ppmp_entry"), inArray(procurementDocuments.entityId, ppmpIds))] : []),
  ];
  const allDocs = docConditions.length > 0
    ? await db.select().from(procurementDocuments).where(or(...docConditions)).orderBy(desc(procurementDocuments.id))
    : [];

  const correctionConditions = [
    ...(prIds.length > 0 ? [and(eq(workflowCorrections.entityType, "purchase_request"), inArray(workflowCorrections.entityId, prIds))] : []),
    ...(preCanvassIds.length > 0 ? [and(eq(workflowCorrections.entityType, "pre_canvass"), inArray(workflowCorrections.entityId, preCanvassIds))] : []),
  ];
  const allCorrections = correctionConditions.length > 0
    ? await db.select().from(workflowCorrections).where(or(...correctionConditions))
    : [];

  const requesterIds = Array.from(new Set(allPrs.map((p) => p.requestedById).filter((id): id is number => typeof id === "number")));
  const requesters = requesterIds.length > 0
    ? await db.select().from(users).where(inArray(users.id, requesterIds))
    : [];
  const requesterMap = new Map(requesters.map((u) => [u.id, u]));

  const allOffices = await db.select().from(offices);
  const officeMap = new Map(allOffices.map((o) => [o.id, o]));

  const allDecisions = prIds.length > 0
    ? await db.select().from(purchaseRequestDecisions).where(inArray(purchaseRequestDecisions.purchaseRequestId, prIds))
    : [];

  const resubmitAudits = prIds.length > 0
    ? await db
        .select()
        .from(auditTrails)
        .where(
          and(
            eq(auditTrails.entityType, "purchase_request"),
            inArray(auditTrails.entityId, prIds),
            eq(auditTrails.action, "resubmitted")
          )
        )
    : [];

  return allPrs.map((pr) => {
    const prItems = items.filter((item) => item.purchaseRequestId === pr.id);
    const linkedPpmp = ppmpEntries.find((e) => e.id === pr.ppmpEntryId) || null;
    const linkedPreCanvass = prPreCanvasses.find((pc) => pc.purchaseRequestId === pr.id) || null;

    const prDocuments = allDocs.filter((d) => d.entityType === "purchase_request" && d.entityId === pr.id);
    const preCanvassDocuments = linkedPreCanvass
      ? allDocs.filter((d) => d.entityType === "pre_canvass" && d.entityId === linkedPreCanvass.id)
      : [];
    const ppmpDocuments = pr.ppmpEntryId
      ? allDocs.filter((d) => d.entityType === "app_ppmp_entry" && d.entityId === pr.ppmpEntryId)
      : [];

    const allPackageDocuments = [...prDocuments, ...preCanvassDocuments, ...ppmpDocuments];

    const uploadedPpmpDoc =
      prDocuments.find((d) => d.documentType.toLowerCase().includes("ppmp")) ||
      ppmpDocuments.find((d) => d.documentType.toLowerCase().includes("ppmp")) ||
      ppmpDocuments[0] ||
      null;

    const marketScopingDoc =
      prDocuments.find(
        (d) =>
          d.documentType.toLowerCase().includes("market") ||
          d.documentType.toLowerCase().includes("scoping")
      ) || null;

    const preCanvassDoc =
      preCanvassDocuments.find((d) =>
        d.documentType.toLowerCase().includes("abstract") ||
        d.documentType.toLowerCase().includes("pre-canvass") ||
        d.documentType.toLowerCase().includes("preliminary")
      ) ||
      prDocuments.find((d) =>
        d.documentType.toLowerCase().includes("abstract") ||
        d.documentType.toLowerCase().includes("pre-canvass") ||
        d.documentType.toLowerCase().includes("preliminary")
      ) ||
      preCanvassDocuments[0] ||
      null;

    const activePackageDocuments: typeof allPackageDocuments = [];
    if (uploadedPpmpDoc) activePackageDocuments.push(uploadedPpmpDoc);
    if (marketScopingDoc) activePackageDocuments.push(marketScopingDoc);
    if (preCanvassDoc) activePackageDocuments.push(preCanvassDoc);

    for (const doc of allPackageDocuments) {
      const dt = doc.documentType.toLowerCase();
      const isPpmp = dt.includes("ppmp");
      const isMarket = dt.includes("market") || dt.includes("scoping");
      const isPreCanvass = dt.includes("abstract") || dt.includes("pre-canvass") || dt.includes("preliminary") || doc.entityType === "pre_canvass";
      if (!isPpmp && !isMarket && !isPreCanvass) {
        if (!activePackageDocuments.some((ad) => ad.id === doc.id)) {
          activePackageDocuments.push(doc);
        }
      }
    }

    const otherDocuments = activePackageDocuments.filter(
      (d) => d !== uploadedPpmpDoc && d !== marketScopingDoc && d !== preCanvassDoc
    );

    const linkedQuotes = linkedPreCanvass
      ? quotes
          .filter((q) => q.preCanvassId === linkedPreCanvass.id)
          .map((q) => ({
            ...q,
            supplier: supplierMap.get(q.supplierId) || null,
          }))
      : [];

    const prCorrections = allCorrections.filter(
      (c) =>
        (c.entityType === "purchase_request" && c.entityId === pr.id) ||
        (linkedPreCanvass && c.entityType === "pre_canvass" && c.entityId === linkedPreCanvass.id)
    );

    const segregationAnalysis = detectMixedCategories(prItems);

    const prDecisions = allDecisions.filter((d) => d.purchaseRequestId === pr.id);
    const prResubmitDecisions = prDecisions.filter((d) => d.decisionType === "resubmitted");
    const prResubmitAudits = resubmitAudits.filter((a) => a.entityId === pr.id);
    const hasResubmitted = prResubmitDecisions.length > 0 || prResubmitAudits.length > 0;
    const latestResubmitDecision = prResubmitDecisions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
    const isResubmitted = pr.status !== "returned" && hasResubmitted;
    const resubmitRemarks = latestResubmitDecision?.remarks || latestResubmitDecision?.reason || (prResubmitAudits[0]?.details as any)?.remarks || null;

    return {
      purchaseRequest: pr,
      items: prItems,
      linkedPpmp,
      uploadedPpmpDoc,
      marketScopingDoc,
      preCanvassDoc,
      otherDocuments,
      allDocuments: activePackageDocuments,
      linkedPreCanvass,
      linkedQuotes,
      corrections: prCorrections,
      requester: pr.requestedById ? requesterMap.get(pr.requestedById) || null : null,
      office: pr.officeId ? officeMap.get(pr.officeId) || null : null,
      segregationAnalysis,
      isVerified: Boolean(pr.procurementReviewedById),
      isResubmitted,
      resubmitRemarks,
    };
  });
}

export async function recordPurchaseRequestToPmr(
  input: { purchaseRequestId: number; pmrReference?: string; remarks?: string },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_staff", "admin"])) {
    throw new Error("Your assigned role is not authorized to record PRs to PMR. This duty is assigned to Procurement Staff.");
  }

  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  // Procedure 5.2 requirement: Permitted only AFTER the Procurement Officer has received and verified the PR & PPMP
  const isVerifiedByOfficer = Boolean(pr.procurementReviewedById) || ["approval_review", "approved", "rfq", "po", "po_issued", "delivered", "pmr_logged", "closed"].includes(pr.status);
  if (!isVerifiedByOfficer) {
    throw new Error("Recording PR to PMR is permitted only after the Procurement Officer has received and verified the PR & PPMP.");
  }

  const pmrReference = input.pmrReference?.trim() || `PMR-${new Date().getFullYear()}-${String(pr.id).padStart(5, "0")}`;

  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "recorded_to_pmr",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      prNumber: pr.prNumber,
      trackingToken: pr.trackingToken,
      ppmpEntryId: pr.ppmpEntryId,
      pmrReference,
      remarks: input.remarks?.trim() || null,
      recordedAt: new Date().toISOString(),
    },
  });

  return {
    success: true,
    purchaseRequestId: pr.id,
    prNumber: pr.prNumber,
    trackingToken: pr.trackingToken,
    ppmpEntryId: pr.ppmpEntryId,
    pmrReference,
    recordedAt: new Date(),
  };
}

export async function rejectPurchaseRequest(
  input: { purchaseRequestId: number; reason: string; remarks?: string },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  if (!input.reason || input.reason.trim().length < 10) {
    throw new Error("A specific rejection reason of at least 10 characters is required.");
  }
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "administrative_approver", "admin"])) {
    throw new Error("Your assigned role is not authorized to reject Purchase Requests.");
  }

  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  const nonRejectable = new Set(["rejected", "delivered", "pmr_logged", "closed", "completed"]);
  if (nonRejectable.has(pr.status)) {
    throw new Error(`Purchase Request in status "${pr.status}" cannot be rejected.`);
  }

  const hasCommittedBudget = ["procurement_review", "approval_review", "approved", "rfq", "po", "po_issued", "budget_review", "supply_review", "bac_review"].includes(pr.status);
  if (hasCommittedBudget) {
    await db.update(budgetAllotments)
      .set({ committedAmount: sql`GREATEST(0, ${budgetAllotments.committedAmount} - ${pr.totalEstimate})` })
      .where(and(
        eq(budgetAllotments.officeId, pr.officeId),
        eq(budgetAllotments.objectOfExpenditureId, pr.objectOfExpenditureId),
        eq(budgetAllotments.fiscalYear, new Date().getFullYear())
      ));
  }

  await db.update(purchaseRequests).set({ status: "rejected", updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));

  await db.insert(purchaseRequestDecisions).values({
    purchaseRequestId: pr.id,
    decisionType: "rejected",
    fromStatus: pr.status,
    toStatus: "rejected",
    reason: input.reason.trim(),
    remarks: input.remarks?.trim() || null,
    performedById: user.id,
    performedByRole: actorRole,
    createdAt: new Date(),
  });

  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "rejected",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      prNumber: pr.prNumber,
      reason: input.reason.trim(),
      remarks: input.remarks?.trim() || null,
      previousStatus: pr.status,
      newStatus: "rejected",
    },
  });

  try {
    await createWorkflowNotification({
      recipientUserId: pr.requestedById,
      kind: "status_change",
      title: `Purchase Request ${pr.prNumber} rejected`,
      body: `Your Purchase Request was rejected: ${input.reason.trim()}`,
      entityType: "purchase_request",
      entityId: pr.id,
    });
  } catch {
    // Notification failure should not block transaction
  }

  return { status: "rejected" as const, reason: input.reason.trim() };
}

export async function returnPurchaseRequestForCorrection(
  input: { purchaseRequestId: number; reason: string; remarks?: string },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  if (!input.reason || input.reason.trim().length < 10) {
    throw new Error("A specific correction reason of at least 10 characters is required.");
  }
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "administrative_approver", "admin"])) {
    throw new Error("Your assigned role is not authorized to return Purchase Requests for correction.");
  }

  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  if (["rejected", "delivered", "pmr_logged", "closed"].includes(pr.status)) {
    throw new Error(`Purchase Request in status "${pr.status}" cannot be returned for correction.`);
  }

  await db.update(purchaseRequests).set({ status: "returned", updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));

  await db.insert(workflowCorrections).values({
    entityType: "purchase_request",
    entityId: pr.id,
    requestedById: user.id,
    assignedToId: pr.requestedById,
    reason: input.reason.trim(),
    status: "open",
    createdAt: new Date(),
  });

  await db.insert(purchaseRequestDecisions).values({
    purchaseRequestId: pr.id,
    decisionType: "returned",
    fromStatus: pr.status,
    toStatus: "returned",
    reason: input.reason.trim(),
    remarks: input.remarks?.trim() || null,
    performedById: user.id,
    performedByRole: actorRole,
    createdAt: new Date(),
  });

  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "returned",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      prNumber: pr.prNumber,
      reason: input.reason.trim(),
      remarks: input.remarks?.trim() || null,
      previousStatus: pr.status,
      newStatus: "returned",
    },
  });

  try {
    await createWorkflowNotification({
      recipientUserId: pr.requestedById,
      kind: "correction",
      title: `Purchase Request ${pr.prNumber} returned for correction`,
      body: `Correction required: ${input.reason.trim()}`,
      entityType: "purchase_request",
      entityId: pr.id,
    });
  } catch {
    // Notification failure should not block transaction
  }

  return { status: "returned" as const, reason: input.reason.trim() };
}

export async function resubmitPurchaseRequest(
  input: { purchaseRequestId: number; remarks?: string },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");
  if (pr.requestedById !== user.id) {
    throw new Error("You may only resubmit your own Purchase Requests.");
  }
  if (pr.status !== "returned") {
    throw new Error("Only Purchase Requests in returned status can be resubmitted.");
  }

  await db.update(workflowCorrections)
    .set({ status: "resolved", resolvedAt: new Date() })
    .where(and(eq(workflowCorrections.entityType, "purchase_request"), eq(workflowCorrections.entityId, pr.id), eq(workflowCorrections.status, "open")));

  await db.update(purchaseRequests)
    .set({ status: "procurement_review", procurementReviewedById: null, submittedAt: new Date(), updatedAt: new Date() })
    .where(eq(purchaseRequests.id, pr.id));

  await db.insert(purchaseRequestDecisions).values({
    purchaseRequestId: pr.id,
    decisionType: "resubmitted",
    fromStatus: "returned",
    toStatus: "procurement_review",
    reason: input.remarks?.trim() || "Employee corrected and resubmitted the package.",
    remarks: input.remarks?.trim() || null,
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    createdAt: new Date(),
  });

  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "resubmitted",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: { prNumber: pr.prNumber, remarks: input.remarks?.trim() || null },
  });

  try {
    await notifyRoles(["procurement_officer"], {
      kind: "action_required",
      title: "Purchase Request resubmitted",
      body: `PR ${pr.prNumber} has been corrected and resubmitted for verification.`,
      entityType: "purchase_request",
      entityId: pr.id,
    });
  } catch {}

  return { status: "procurement_review" as const };
}

export async function assignPurchaseRequestOfficer(
  input: { purchaseRequestId: number; officerId: number },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Your assigned role is not authorized to assign procurement officers.");
  }
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  await db.update(purchaseRequests).set({ assignedOfficerId: input.officerId, updatedAt: new Date() }).where(eq(purchaseRequests.id, pr.id));

  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "officer_assigned",
    performedById: user.id,
    performedByRole: actorRole,
    details: { prNumber: pr.prNumber, assignedOfficerId: input.officerId },
  });

  return { success: true };
}

export async function updatePurchaseRequestRcc(
  input: { purchaseRequestId: number; responsibilityCenterCode: string },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_staff", "procurement_officer", "admin"])) {
    throw new Error("Only Procurement Staff, Procurement Officer, or Admin may assign Responsibility Center Codes.");
  }
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");
  const rcc = input.responsibilityCenterCode.trim();
  if (!rcc) throw new Error("Responsibility Center Code cannot be empty.");

  await db
    .update(purchaseRequests)
    .set({ responsibilityCenterCode: rcc, updatedAt: new Date() })
    .where(eq(purchaseRequests.id, pr.id));

  await recordAudit({
    entityType: "purchase_request",
    entityId: pr.id,
    action: "rcc_assigned",
    performedById: user.id,
    performedByRole: actorRole,
    details: { prNumber: pr.prNumber, responsibilityCenterCode: rcc },
  });
  return { ...pr, responsibilityCenterCode: rcc };
}

export async function getPurchaseRequestHistory(
  purchaseRequestId: number,
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  const actorRole = normalizeProcurementRole(user.role);
  if (actorRole === "end_user" && pr.requestedById !== user.id) {
    throw new Error("End-Users may access only their own Purchase Request history.");
  }

  const [decisions, audits, corrections, allUsers] = await Promise.all([
    db.select().from(purchaseRequestDecisions).where(eq(purchaseRequestDecisions.purchaseRequestId, pr.id)),
    db.select().from(auditTrails).where(and(eq(auditTrails.entityType, "purchase_request"), eq(auditTrails.entityId, pr.id))),
    db.select().from(workflowCorrections).where(and(eq(workflowCorrections.entityType, "purchase_request"), eq(workflowCorrections.entityId, pr.id))),
    db.select().from(users),
  ]);

  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const assignedOfficer = pr.assignedOfficerId ? userMap.get(pr.assignedOfficerId) : null;
  const requester = userMap.get(pr.requestedById);

  const rejections = decisions.filter((d) => d.decisionType === "rejected");
  const fallbackAuditRejections = audits.filter((a) => a.action === "rejected");
  const totalRejectionCount = Math.max(rejections.length, fallbackAuditRejections.length);

  const returns = decisions.filter((d) => d.decisionType === "returned");
  const totalCorrectionCount = Math.max(returns.length, corrections.length);

  const latestRejectionReason = rejections.at(-1)?.reason
    || (fallbackAuditRejections.at(-1)?.details?.reason as string | undefined)
    || null;

  const latestCorrectionReason = returns.at(-1)?.reason
    || corrections.at(-1)?.reason
    || null;

  const statusMeta = getEmployeePrStatus(pr.status);

  type TimelineItem = {
    id: string;
    timestamp: Date;
    actorId: number;
    actorName: string;
    actorRole: string;
    action: string;
    fromStatus: string | null;
    toStatus: string | null;
    reason: string | null;
    remarks: string | null;
    documentId: number | null;
  };

  const timeline: TimelineItem[] = [];

  for (const decision of decisions) {
    const actor = userMap.get(decision.performedById);
    timeline.push({
      id: `decision-${decision.id}`,
      timestamp: decision.createdAt,
      actorId: decision.performedById,
      actorName: actor?.name || `User #${decision.performedById}`,
      actorRole: OFFICIAL_ROLE_LABELS[decision.performedByRole as ProcurementRole] ?? decision.performedByRole,
      action: decision.decisionType,
      fromStatus: decision.fromStatus,
      toStatus: decision.toStatus,
      reason: decision.reason,
      remarks: decision.remarks,
      documentId: decision.documentId,
    });
  }

  for (const audit of audits) {
    const isAlreadyRepresented = decisions.some((d) => d.createdAt.getTime() === audit.createdAt.getTime() && d.decisionType === audit.action);
    if (!isAlreadyRepresented) {
      const actor = userMap.get(audit.performedById);
      const details = (audit.details || {}) as Record<string, unknown>;
      timeline.push({
        id: `audit-${audit.id}`,
        timestamp: audit.createdAt,
        actorId: audit.performedById,
        actorName: actor?.name || `User #${audit.performedById}`,
        actorRole: OFFICIAL_ROLE_LABELS[audit.performedByRole as ProcurementRole] ?? audit.performedByRole,
        action: audit.action,
        fromStatus: (details.previousStatus as string) || null,
        toStatus: (details.newStatus as string) || null,
        reason: (details.reason as string) || null,
        remarks: (details.remarks as string) || null,
        documentId: null,
      });
    }
  }

  timeline.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  return {
    purchaseRequest: pr,
    internalStatus: pr.status,
    employeeStatus: statusMeta.label,
    employeeMeaning: statusMeta.meaning,
    totalRejectionCount,
    totalCorrectionCount,
    latestRejectionReason,
    latestCorrectionReason,
    assignedOfficer: assignedOfficer ? { id: assignedOfficer.id, name: assignedOfficer.name, role: assignedOfficer.role } : null,
    requester: requester ? { id: requester.id, name: requester.name, email: requester.email } : null,
    timeline,
  };
}

export async function createPreCanvass(input: { purchaseRequestId: number; approvedBudget?: number; quotationDeadline?: Date; deliveryPeriodDays?: number; priceEvaluationMode?: "lot_basis" | "per_item" }, user: User) {
  const db = await requireDb();
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, input.purchaseRequestId)).limit(1);
  const actorRole = normalizeProcurementRole(user.role);
  const isOfficerOrAdmin = roleCanAct(actorRole, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
  if (!pr || (pr.requestedById !== user.id && !isOfficerOrAdmin)) throw new Error("You are not authorized to prepare a Pre-Canvass for this Purchase Request.");
  const preCanvassNumber = `PC-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  await db.insert(preCanvasses).values({ preCanvassNumber, purchaseRequestId: input.purchaseRequestId, approvedBudget: (input.approvedBudget ?? Number(pr.totalEstimate)).toFixed(2), quotationDeadline: input.quotationDeadline ?? null, deliveryPeriodDays: input.deliveryPeriodDays ?? 30, priceEvaluationMode: input.priceEvaluationMode ?? "lot_basis", preparedById: user.id });
  const [created] = await db.select().from(preCanvasses).where(eq(preCanvasses.preCanvassNumber, preCanvassNumber)).limit(1);
  if (!created) throw new Error("The Pre-Canvass could not be created.");
  await writeAuditEvent({ entityType: "pre_canvass", entityId: created.id, action: "created", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { preCanvassNumber, purchaseRequestId: input.purchaseRequestId } });
  return created;
}

export async function addPreCanvassQuote(input: { preCanvassId: number; supplierId: number; totalPrice: number; deliveryDays: number; isCompliant: boolean; quotationReference?: string; supplierRepresentative?: string; acknowledgedAt?: Date; receivedBy?: string; notes?: string }, user: User) {
  const db = await requireDb();
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, input.preCanvassId)).limit(1);
  const actorRole = normalizeProcurementRole(user.role);
  const isOfficerOrAdmin = roleCanAct(actorRole, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
  if (!preCanvass || (preCanvass.preparedById !== user.id && !isOfficerOrAdmin)) throw new Error("You are not authorized to enter supplier quotes for this Pre-Canvass.");

  const existingQuotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, input.preCanvassId));
  if (existingQuotes.length >= MAX_PRE_CANVASS_QUOTES) {
    throw new Error(`A maximum of ${MAX_PRE_CANVASS_QUOTES} supplier quotes can be quoted.`);
  }
  if (existingQuotes.some((q) => q.supplierId === input.supplierId)) {
    throw new Error("This supplier has already provided a quote for this Pre-Canvass.");
  }

  await db.insert(preCanvassQuotes).values({ ...input, totalPrice: input.totalPrice.toFixed(2), isCompliant: input.isCompliant ? 1 : 0, quotationReference: input.quotationReference || null, supplierRepresentative: input.supplierRepresentative || null, acknowledgedAt: input.acknowledgedAt ?? null, receivedBy: input.receivedBy || null, notes: input.notes || null });
  await writeAuditEvent({ entityType: "pre_canvass", entityId: input.preCanvassId, action: "supplier_quote_added", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { supplierId: input.supplierId } });
}

export async function deletePreCanvassQuote(quoteId: number, user: User) {
  const db = await requireDb();
  const [quote] = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.id, quoteId)).limit(1);
  if (!quote) throw new Error("Quote not found.");
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, quote.preCanvassId)).limit(1);
  const actorRole = normalizeProcurementRole(user.role);
  const isOfficerOrAdmin = roleCanAct(actorRole, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
  if (!preCanvass || (preCanvass.preparedById !== user.id && !isOfficerOrAdmin)) throw new Error("You are not authorized to remove quotes for this Pre-Canvass.");
  if (preCanvass.status !== "draft" && !isOfficerOrAdmin) throw new Error("Cannot remove quotes from a submitted Pre-Canvass.");
  await db.delete(preCanvassQuotes).where(eq(preCanvassQuotes.id, quoteId));
  await writeAuditEvent({ entityType: "pre_canvass", entityId: quote.preCanvassId, action: "supplier_quote_deleted", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { quoteId, supplierId: quote.supplierId } });
}

export async function submitPreCanvass(preCanvassId: number, user: User, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, preCanvassId)).limit(1);
  const actorRole = normalizeProcurementRole(user.role);
  const isOfficerOrAdmin = roleCanAct(actorRole, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
  if (!preCanvass || (preCanvass.preparedById !== user.id && !isOfficerOrAdmin)) throw new Error("This Pre-Canvass cannot be submitted by the current user.");
  const quotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvassId));
  const validQuotes = getValidPreCanvassQuotes(quotes);
  if (!hasRequiredSupplierQuotations(validQuotes.length)) throw new Error("A minimum of one (1) supplier quote is required before forwarding the Pre-Canvass to the Procurement Officer.");
  if (validQuotes.length > MAX_PRE_CANVASS_QUOTES) throw new Error(`A maximum of ${MAX_PRE_CANVASS_QUOTES} supplier quotes can be submitted.`);
  await requirePreliminaryQuotationAttachment(db, preCanvassId);
  await db.update(preCanvasses).set({ status: "submitted" }).where(eq(preCanvasses.id, preCanvassId));
  await recordAudit({ entityType: "pre_canvass", entityId: preCanvassId, action: "submitted_to_procurement", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { quoteCount: validQuotes.length } });
}

export async function createAbstractOfCanvass(preCanvassId: number, user: User) {
  const db = await requireDb();
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, preCanvassId)).limit(1);
  if (!preCanvass || preCanvass.status !== "submitted") throw new Error("A submitted Pre-Canvass is required before an Abstract of Canvass can be generated.");
  const quotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvassId));
  const validQuotes = getValidPreCanvassQuotes(quotes);
  if (!hasRequiredSupplierQuotations(validQuotes.length)) throw new Error("A minimum of one (1) supplier quote is required before an Abstract of Canvass can be generated.");
  const recommendation = selectLowestCompliantQuote(validQuotes.map((quote) => ({ ...quote, isCompliant: quote.isCompliant === 1 })));
  if (!recommendation) throw new Error("No compliant supplier quote is available for recommendation.");
  const abstractNumber = `AOC-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  await db.insert(abstractsOfCanvass).values({ abstractNumber, preCanvassId, recommendedSupplierId: recommendation.supplierId, recommendationReason: "Lowest compliant supplier selected from the End-User's Pre-Canvass supplier quotations (minimum 1).", preparedById: user.id });
  await db.update(preCanvasses).set({ status: "abstracted" }).where(eq(preCanvasses.id, preCanvassId));
  await writeAuditEvent({ entityType: "abstract_of_canvass", entityId: preCanvassId, action: "recommended", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { abstractNumber, recommendedSupplierId: recommendation.supplierId } });
}

export async function decideAbstractOfCanvass(input: { preCanvassId: number; decision: "approved" | "rejected"; remarks?: string }, user: User, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [abstract] = await db.select().from(abstractsOfCanvass).where(eq(abstractsOfCanvass.preCanvassId, input.preCanvassId)).limit(1);
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, input.preCanvassId)).limit(1);
  if (!abstract || abstract.status !== "recommended" || !preCanvass) throw new Error("A Procurement Officer recommendation is required before an administrative decision.");
  await db.update(abstractsOfCanvass).set({ status: input.decision, decidedById: user.id, decisionRemarks: input.remarks || null }).where(eq(abstractsOfCanvass.id, abstract.id));
  await db.update(preCanvasses).set({ status: input.decision }).where(eq(preCanvasses.id, preCanvass.id));
  await db.update(purchaseRequests).set({ status: input.decision, administrativeApprovedById: user.id }).where(eq(purchaseRequests.id, preCanvass.purchaseRequestId));
  await recordAudit({ entityType: "abstract_of_canvass", entityId: abstract.id, action: input.decision, performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { remarks: input.remarks || null } });
}

export async function createPurchaseOrderFromPreCanvass(preCanvassId: number, user: User, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [abstract] = await db.select().from(abstractsOfCanvass).where(eq(abstractsOfCanvass.preCanvassId, preCanvassId)).limit(1);
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, preCanvassId)).limit(1);
  if (!abstract || abstract.status !== "approved" || !preCanvass) throw new Error("An approved Abstract of Canvass is required before a Purchase Order can be issued.");
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, preCanvass.purchaseRequestId)).limit(1);
  if (!pr || pr.status !== "approved") throw new Error("The linked Purchase Request must be administratively approved before PO issue.");
  const [quote] = await db.select().from(preCanvassQuotes).where(and(eq(preCanvassQuotes.preCanvassId, preCanvassId), eq(preCanvassQuotes.supplierId, abstract.recommendedSupplierId))).limit(1);
  if (!quote) throw new Error("The recommended Pre-Canvass quote could not be found.");
  const [settings] = await db.select().from(procurementSettings).where(sql`1 = 1`).limit(1);
  const poNumber = `PO-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  const scheduledDeliveryDate = preCanvass.deliveryPeriodDays ? new Date(Date.now() + preCanvass.deliveryPeriodDays * 86_400_000) : null;
  await db.insert(purchaseOrders).values({ poNumber, purchaseRequestId: pr.id, preCanvassId, supplierId: quote.supplierId, totalAmount: quote.totalPrice, placeOfDelivery: settings?.entityName || "Batanes State College", scheduledDeliveryDate, deliveryTerm: "FOB Destination", paymentTerm: "15 days upon complete delivery", modeOfProcurement: "Small Value Procurement", fundCluster: pr.fundCluster, chiefAccountantName: settings?.chiefAccountantName || null, generatedById: user.id, status: "pending_approval" });
  await db.update(purchaseRequests).set({ status: "po" }).where(eq(purchaseRequests.id, pr.id));
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.poNumber, poNumber)).limit(1);
  if (!po) throw new Error("The Purchase Order could not be prepared.");
  await recordAudit({ entityType: "purchase_order", entityId: po.id, action: "prepared", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { poNumber, preCanvassId } });
  return po;
}

export async function recordDelivery(input: { purchaseOrderId: number; receiptNumber: string; receivedByName?: string; deliveryStatus?: "complete" | "partial"; signatureReference?: string; remarks?: string }, user: User, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!po || po.status !== "released") throw new Error("Only a formally released Purchase Order may be recorded as delivered.");
  await db.insert(deliveryReceipts).values({ purchaseOrderId: po.id, receiptNumber: input.receiptNumber, receivedByName: input.receivedByName || null, deliveryStatus: input.deliveryStatus ?? "complete", signatureReference: input.signatureReference || null, remarks: input.remarks || null, receivedById: user.id });
  await db.update(purchaseOrders).set({ status: "delivered" }).where(eq(purchaseOrders.id, po.id));
  await db.update(purchaseRequests).set({ status: "delivered" }).where(eq(purchaseRequests.id, po.purchaseRequestId));
  await recordAudit({ entityType: "purchase_order", entityId: po.id, action: "delivery_logged", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { receiptNumber: input.receiptNumber } });
}

export async function logPmr(input: { purchaseOrderId: number; pmrNumber: string; remarks?: string }, user: User, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!po || po.status !== "delivered") throw new Error("A delivered Purchase Order is required before PMR logging.");
  await db.insert(pmrLogs).values({ purchaseOrderId: po.id, pmrNumber: input.pmrNumber, remarks: input.remarks || null, loggedById: user.id });
  await db.update(purchaseOrders).set({ status: "closed" }).where(eq(purchaseOrders.id, po.id));
  await db.update(purchaseRequests).set({ status: "pmr_logged" }).where(eq(purchaseRequests.id, po.purchaseRequestId));
  await recordAudit({ entityType: "purchase_order", entityId: po.id, action: "pmr_logged", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { pmrNumber: input.pmrNumber } });
}

export async function createRfqFromPurchaseRequest(purchaseRequestId: number, user: User) {
  const db = await requireDb();
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  const isEligible = Boolean(pr.procurementReviewedById) || [
    "approved",
    "approval_review",
    "procurement_review",
    "pmr_logged",
    "budget_review",
    "supply_review",
    "bac_review",
  ].includes(pr.status);

  if (!isEligible) {
    throw new Error("Only a verified or approved Purchase Request can be converted to an RFQ.");
  }
  const rfqNumber = `RFQ-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  await db.insert(rfqs).values({ rfqNumber, purchaseRequestId, status: "canvass", createdById: user.id });
  await db.update(purchaseRequests).set({ status: "rfq" }).where(eq(purchaseRequests.id, purchaseRequestId));
  const [created] = await db.select().from(rfqs).where(eq(rfqs.rfqNumber, rfqNumber)).limit(1);
  if (!created) throw new Error("The RFQ could not be created.");

  // Automatically adopt preliminary supplier quotations recorded by the End-User during Pre-Canvass
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.purchaseRequestId, purchaseRequestId)).limit(1);
  if (preCanvass) {
    const preQuotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvass.id));
    if (preQuotes.length > 0) {
      await db.insert(supplierQuotations).values(
        preQuotes.map((q) => ({
          rfqId: created.id,
          supplierId: q.supplierId,
          totalPrice: q.totalPrice,
          deliveryDays: q.deliveryDays,
          isCompliant: q.isCompliant,
          notes: q.notes
            ? `[Pre-Canvass ${preCanvass.preCanvassNumber}] ${q.notes}`
            : `Adopted from End-User Pre-Canvass ${preCanvass.preCanvassNumber}`,
        }))
      );
    }
  }

  await writeAuditEvent({ entityType: "rfq", entityId: created.id, action: "created_from_approved_pr", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { rfqNumber, prNumber: pr.prNumber } });
  return created;
}

export async function createMcdmRecommendation(preCanvassId: number, user: User) {
  const db = await requireDb();
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, preCanvassId)).limit(1);
  if (!preCanvass || !["submitted", "abstracted"].includes(preCanvass.status)) throw new Error("A submitted or abstracted Pre-Canvass is required for MCDM recommendation.");
  const quotes = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvassId));
  if (!hasRequiredSupplierQuotations(quotes.length)) throw new Error("At least one supplier quotation is required for MCDM recommendation.");
  const scored = calculateMcdmScores(quotes);
  if (!scored.length) throw new Error("At least one compliant supplier quotation is required for MCDM recommendation.");
  const top = scored[0];
  const rationale = "MCDM recommendation based on 60% price, 20% delivery, and 20% compliance. Selected the highest-scoring compliant quotation.";
  const [existing] = await db.select().from(mcdmRecommendations).where(eq(mcdmRecommendations.preCanvassId, preCanvassId)).limit(1);
  const values = { recommendedSupplierId: top.quote.supplierId, priceScore: top.priceScore.toFixed(2), deliveryScore: top.deliveryScore.toFixed(2), complianceScore: "20.00", totalScore: top.totalScore.toFixed(2), rationale, createdById: user.id };
  if (existing) await db.update(mcdmRecommendations).set(values).where(eq(mcdmRecommendations.id, existing.id)); else await db.insert(mcdmRecommendations).values({ preCanvassId, ...values });
  const [recommendation] = await db.select().from(mcdmRecommendations).where(eq(mcdmRecommendations.preCanvassId, preCanvassId)).limit(1);
  if (!recommendation) throw new Error("MCDM recommendation could not be saved.");
  await writeAuditEvent({ entityType: "mcdm_recommendation", entityId: recommendation.id, action: "calculated", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { preCanvassId, recommendedSupplierId: recommendation.recommendedSupplierId, totalScore: recommendation.totalScore } });
  return recommendation;
}

export async function createRfqFromPreCanvass(preCanvassId: number, user: User) {
  const db = await requireDb();
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.id, preCanvassId)).limit(1);
  if (!preCanvass || preCanvass.status !== "abstracted") throw new Error("Generate an Abstract of Canvass before creating the RFQ from a Pre-Canvass.");
  const [mcdm] = await db.select().from(mcdmRecommendations).where(eq(mcdmRecommendations.preCanvassId, preCanvassId)).limit(1);
  if (!mcdm) throw new Error("Calculate the MCDM recommendation before creating the RFQ.");
  const [existing] = await db.select().from(rfqs).where(eq(rfqs.purchaseRequestId, preCanvass.purchaseRequestId)).limit(1);
  if (existing) return existing;
  const quoteRows = await db.select().from(preCanvassQuotes).where(eq(preCanvassQuotes.preCanvassId, preCanvassId));
  const rfqNumber = `RFQ-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  await db.insert(rfqs).values({ rfqNumber, purchaseRequestId: preCanvass.purchaseRequestId, status: "canvass", createdById: user.id });
  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.rfqNumber, rfqNumber)).limit(1);
  if (!rfq) throw new Error("RFQ could not be created from the Pre-Canvass.");
  await db.insert(supplierQuotations).values(quoteRows.map((quote) => ({ rfqId: rfq.id, supplierId: quote.supplierId, totalPrice: quote.totalPrice, deliveryDays: quote.deliveryDays, isCompliant: quote.isCompliant, notes: `Imported from ${preCanvass.preCanvassNumber}; MCDM recommended supplier #${mcdm.recommendedSupplierId}.` })));
  await writeAuditEvent({ entityType: "rfq", entityId: rfq.id, action: "created_from_mcdm_pre_canvass", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { preCanvassId, recommendedSupplierId: mcdm.recommendedSupplierId } });
  return rfq;
}

export async function importPreCanvassQuotesToRfq(
  input: { rfqId: number; overwrite?: boolean },
  user: User
) {
  const db = await requireDb();
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "procurement_staff", "bac", "bac_secretariat", "admin"])) {
    throw new Error("Access restricted to Procurement Officer, Staff, BAC, or Admin.");
  }

  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
  if (!rfq) throw new Error("RFQ not found.");

  const [preCanvass] = await db
    .select()
    .from(preCanvasses)
    .where(eq(preCanvasses.purchaseRequestId, rfq.purchaseRequestId))
    .limit(1);

  if (!preCanvass) {
    throw new Error("No End-User Pre-Canvass record found for the linked Purchase Request.");
  }

  const preQuotes = await db
    .select()
    .from(preCanvassQuotes)
    .where(eq(preCanvassQuotes.preCanvassId, preCanvass.id));

  if (!preQuotes.length) {
    throw new Error("No supplier quotations were recorded in the End-User Pre-Canvass.");
  }

  const existingQuotes = await db
    .select()
    .from(supplierQuotations)
    .where(eq(supplierQuotations.rfqId, input.rfqId));

  if (input.overwrite && existingQuotes.length > 0) {
    await db.delete(supplierQuotations).where(eq(supplierQuotations.rfqId, input.rfqId));
  }

  const existingSupplierIds = input.overwrite
    ? new Set<number>()
    : new Set(existingQuotes.map((q) => q.supplierId));

  const quotesToInsert = preQuotes
    .filter((q) => !existingSupplierIds.has(q.supplierId))
    .map((q) => ({
      rfqId: input.rfqId,
      supplierId: q.supplierId,
      totalPrice: q.totalPrice,
      deliveryDays: q.deliveryDays,
      isCompliant: q.isCompliant,
      notes: q.notes
        ? `[Pre-Canvass ${preCanvass.preCanvassNumber}] ${q.notes}`
        : `Adopted from End-User Pre-Canvass ${preCanvass.preCanvassNumber}`,
    }));

  if (quotesToInsert.length > 0) {
    await db.insert(supplierQuotations).values(quotesToInsert);
  }

  await writeAuditEvent({
    entityType: "rfq",
    entityId: input.rfqId,
    action: "quotes_imported_from_pre_canvass",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      rfqNumber: rfq.rfqNumber,
      preCanvassNumber: preCanvass.preCanvassNumber,
      importedCount: quotesToInsert.length,
      totalQuotes: existingSupplierIds.size + quotesToInsert.length,
    },
  });

  return {
    success: true,
    rfqId: input.rfqId,
    importedCount: quotesToInsert.length,
    totalQuotes: existingSupplierIds.size + quotesToInsert.length,
    preCanvassNumber: preCanvass.preCanvassNumber,
  };
}

export async function addSupplierQuotation(
  input: {
    rfqId: number;
    supplierId: number;
    totalPrice: number;
    itemPrices?: Array<{ itemId: number; unitPrice?: number | null; totalPrice: number | string }>;
    deliveryDays: number;
    isCompliant: boolean;
    notes?: string;
  },
  user: User
) {
  const db = await requireDb();
  const hasMissingItem = Boolean(
    input.itemPrices?.some((ip) => String(ip.totalPrice).trim().toLowerCase() === "none")
  );
  const effectiveCompliant = hasMissingItem ? false : input.isCompliant;
  const [existing] = await db
    .select()
    .from(supplierQuotations)
    .where(and(eq(supplierQuotations.rfqId, input.rfqId), eq(supplierQuotations.supplierId, input.supplierId)))
    .limit(1);

  if (existing) {
    await db
      .update(supplierQuotations)
      .set({
        totalPrice: input.totalPrice.toFixed(2),
        itemPrices: input.itemPrices ?? existing.itemPrices ?? null,
        deliveryDays: input.deliveryDays,
        isCompliant: effectiveCompliant ? 1 : 0,
        notes: input.notes || null,
      })
      .where(eq(supplierQuotations.id, existing.id));
  } else {
    const currentQuotes = await db
      .select()
      .from(supplierQuotations)
      .where(eq(supplierQuotations.rfqId, input.rfqId));
    if (currentQuotes.length >= MAX_PRE_CANVASS_QUOTES) {
      throw new Error(`A maximum of ${MAX_PRE_CANVASS_QUOTES} supplier quotations can be quoted for this RFQ.`);
    }
    await db.insert(supplierQuotations).values({
      rfqId: input.rfqId,
      supplierId: input.supplierId,
      totalPrice: input.totalPrice.toFixed(2),
      itemPrices: input.itemPrices ?? null,
      deliveryDays: input.deliveryDays,
      isCompliant: effectiveCompliant ? 1 : 0,
      notes: input.notes || null,
    });
  }
  await writeAuditEvent({ entityType: "rfq", entityId: input.rfqId, action: "supplier_quotation_added", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { supplierId: input.supplierId } });
}

export async function createQuotationAbstract(
  inputOrRfqId:
    | number
    | {
        rfqId: number;
        openingLocation?: string;
        openingDate?: Date | string;
        chairpersonName?: string;
        recommendedSupplierId?: number;
        recommendationReason?: string;
      },
  user: User
) {
  const db = await requireDb();
  const rfqId = typeof inputOrRfqId === "number" ? inputOrRfqId : inputOrRfqId.rfqId;
  let quotes = await db.select().from(supplierQuotations).where(eq(supplierQuotations.rfqId, rfqId));

  // If RFQ has fewer than minimum quotes, auto-adopt from linked Pre-Canvass if available
  if (quotes.length < MIN_PRE_CANVASS_QUOTES) {
    const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, rfqId)).limit(1);
    if (rfq) {
      const [preCanvass] = await db
        .select()
        .from(preCanvasses)
        .where(eq(preCanvasses.purchaseRequestId, rfq.purchaseRequestId))
        .limit(1);
      if (preCanvass) {
        const preQuotes = await db
          .select()
          .from(preCanvassQuotes)
          .where(eq(preCanvassQuotes.preCanvassId, preCanvass.id));
        const existingSupplierIds = new Set(quotes.map((q) => q.supplierId));
        const quotesToInsert = preQuotes
          .filter((q) => !existingSupplierIds.has(q.supplierId))
          .map((q) => ({
            rfqId,
            supplierId: q.supplierId,
            totalPrice: q.totalPrice,
            deliveryDays: q.deliveryDays,
            isCompliant: q.isCompliant,
            notes: q.notes
              ? `[Pre-Canvass ${preCanvass.preCanvassNumber}] ${q.notes}`
              : `Adopted from End-User Pre-Canvass ${preCanvass.preCanvassNumber}`,
          }));
        if (quotesToInsert.length > 0) {
          await db.insert(supplierQuotations).values(quotesToInsert);
          quotes = await db.select().from(supplierQuotations).where(eq(supplierQuotations.rfqId, rfqId));
        }
      }
    }
  }

  if (quotes.length < MIN_PRE_CANVASS_QUOTES) throw new Error("At least one supplier quotation is required before an Abstract of Quotation can be generated.");
  const compliant = quotes.filter((quote) => quote.isCompliant === 1).sort((a, b) => Number(a.totalPrice) - Number(b.totalPrice));
  const defaultRecommended = compliant[0];
  if (!defaultRecommended) throw new Error("No compliant supplier quotation is available for recommendation.");

  const recommendedSupplierId =
    typeof inputOrRfqId === "object" && inputOrRfqId.recommendedSupplierId
      ? inputOrRfqId.recommendedSupplierId
      : defaultRecommended.supplierId;

  const recommendationReason =
    typeof inputOrRfqId === "object" && inputOrRfqId.recommendationReason
      ? inputOrRfqId.recommendationReason
      : "Lowest compliant quotation selected from the mandatory three-supplier canvass setting forth names and price quotations pursuant to Section 5.7.1.";

  const openingLocation =
    typeof inputOrRfqId === "object" && inputOrRfqId.openingLocation
      ? inputOrRfqId.openingLocation
      : "BAC Conference Room, Batanes State College";
  const chairpersonName =
    typeof inputOrRfqId === "object" && inputOrRfqId.chairpersonName
      ? inputOrRfqId.chairpersonName
      : "DOREEN C. CASTILLO";

  const [existing] = await db.select().from(quotationAbstracts).where(eq(quotationAbstracts.rfqId, rfqId)).limit(1);
  if (existing) {
    await db
      .update(quotationAbstracts)
      .set({
        recommendedSupplierId,
        recommendationReason,
        status: "recommended",
        preparedById: user.id,
        updatedAt: new Date(),
      })
      .where(eq(quotationAbstracts.id, existing.id));
  } else {
    await db.insert(quotationAbstracts).values({
      rfqId,
      recommendedSupplierId,
      recommendationReason,
      status: "recommended",
      preparedById: user.id,
    });
  }
  await db.update(rfqs).set({ status: "abstracted" }).where(eq(rfqs.id, rfqId));
  await writeAuditEvent({
    entityType: "rfq",
    entityId: rfqId,
    action: "quotation_abstract_generated",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      recommendedSupplierId,
      section: "5.7.1",
      openingLocation,
      chairpersonName,
      openedAt: new Date().toISOString(),
    },
  });
  const [created] = await db.select().from(quotationAbstracts).where(eq(quotationAbstracts.rfqId, rfqId)).limit(1);
  return created;
}

export async function forwardRfqToBacForAoq(
  input: { rfqId: number; remarks?: string },
  user: User
) {
  const db = await requireDb();
  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
  if (!rfq) throw new Error("RFQ not found.");
  let quotes = await db.select().from(supplierQuotations).where(eq(supplierQuotations.rfqId, input.rfqId));

  // If RFQ has fewer than minimum quotes, auto-adopt from linked Pre-Canvass if available
  if (quotes.length < MIN_PRE_CANVASS_QUOTES) {
    const [preCanvass] = await db
      .select()
      .from(preCanvasses)
      .where(eq(preCanvasses.purchaseRequestId, rfq.purchaseRequestId))
      .limit(1);
    if (preCanvass) {
      const preQuotes = await db
        .select()
        .from(preCanvassQuotes)
        .where(eq(preCanvassQuotes.preCanvassId, preCanvass.id));
      const existingSupplierIds = new Set(quotes.map((q) => q.supplierId));
      const quotesToInsert = preQuotes
        .filter((q) => !existingSupplierIds.has(q.supplierId))
        .map((q) => ({
          rfqId: rfq.id,
          supplierId: q.supplierId,
          totalPrice: q.totalPrice,
          deliveryDays: q.deliveryDays,
          isCompliant: q.isCompliant,
          notes: q.notes
            ? `[Pre-Canvass ${preCanvass.preCanvassNumber}] ${q.notes}`
            : `Adopted from End-User Pre-Canvass ${preCanvass.preCanvassNumber}`,
        }));
      if (quotesToInsert.length > 0) {
        await db.insert(supplierQuotations).values(quotesToInsert);
        quotes = await db.select().from(supplierQuotations).where(eq(supplierQuotations.rfqId, input.rfqId));
      }
    }
  }

  if (quotes.length < MIN_PRE_CANVASS_QUOTES) {
    throw new Error(`Mandatory canvass requirement: At least one (1) supplier quotation is required before forwarding to BAC (currently ${quotes.length}/${MIN_PRE_CANVASS_QUOTES}).`);
  }
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, rfq.purchaseRequestId)).limit(1);

  await db.update(rfqs).set({ status: "forwarded_to_bac" }).where(eq(rfqs.id, input.rfqId));

  const transmittalNumber = `BAC-T-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
  await db.insert(bacTransmittals).values({
    transmittalNumber,
    purchaseRequestId: rfq.purchaseRequestId,
    fromOffice: "Procurement Unit",
    toOffice: "Bids and Awards Committee Chairperson",
    subject: `Transmittal of Quotation Envelopes for PR ${pr?.prNumber || rfq.rfqNumber} (Section 5.7.1)`,
    remarks: input.remarks?.trim() || "After deadline for submission of quotations, forwarded to BAC Chairperson for opening and preparation of Abstract of Quotations pursuant to Section 5.7.1.",
    status: "sent",
    preparedById: user.id,
    sentAt: new Date(),
  });

  await writeAuditEvent({
    entityType: "rfq",
    entityId: input.rfqId,
    action: "forwarded_to_bac_for_aoq",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      section: "5.7.1",
      rfqNumber: rfq.rfqNumber,
      transmittalNumber,
      quotationsCount: quotes.length,
    },
  });

  await notifyRoles(["bac", "bac_secretariat"], {
    kind: "action_required",
    title: `Quotations Forwarded to BAC Chairperson (Section 5.7.1)`,
    body: `Quotation envelopes for RFQ ${rfq.rfqNumber} (PR ${pr?.prNumber ?? ""}) forwarded to BAC Chairperson for opening and preparation of Abstract of Quotations.`,
    entityType: "rfq",
    entityId: input.rfqId,
  });

  return { success: true, rfqId: input.rfqId, status: "forwarded_to_bac", transmittalNumber };
}

export async function recordRfqQuotationOpening(
  input: {
    rfqId: number;
    chairpersonName?: string;
    openingLocation?: string;
    openingDate?: Date | string;
    attendees?: string[];
    remarks?: string;
  },
  user: User
) {
  const db = await requireDb();
  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
  if (!rfq) throw new Error("RFQ not found.");
  const quotes = await db.select().from(supplierQuotations).where(eq(supplierQuotations.rfqId, input.rfqId));
  if (quotes.length < MIN_PRE_CANVASS_QUOTES) throw new Error("At least one (1) supplier quotation is required for opening.");

  const chairperson = input.chairpersonName?.trim() || "DOREEN C. CASTILLO";
  const location = input.openingLocation?.trim() || "BAC Conference Room, Batanes State College";
  const openedDate = input.openingDate ? new Date(input.openingDate) : new Date();

  await writeAuditEvent({
    entityType: "rfq",
    entityId: input.rfqId,
    action: "quotations_opened_by_bac_chairperson",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      section: "5.7.1",
      chairpersonName: chairperson,
      openingLocation: location,
      openingDate: openedDate.toISOString(),
      attendees: input.attendees || ["DOREEN C. CASTILLO", "PHILIP ULYSSES T. CASTILLO", "RHOUPHELINE AYA A. CADIZ", "FORTUNATO PHILIP A. CABUGAO", "EMILYN D. ALUETA", "MARIE FE E. PABLEO"],
      remarks: input.remarks || "Quotation envelopes opened by BAC Chairperson pursuant to Section 5.7.1.",
      quotationsCount: quotes.length,
    },
  });

  const abstract = await createQuotationAbstract({
    rfqId: input.rfqId,
    openingLocation: location,
    openingDate: openedDate,
    chairpersonName: chairperson,
    recommendationReason: input.remarks || "Lowest calculated and responsive quotation determined upon opening by BAC Chairperson pursuant to Section 5.7.1.",
  }, user);

  return { success: true, rfqId: input.rfqId, abstract };
}

export async function approveQuotationAbstract(
  rfqId: number,
  user: User,
  options?: {
    resolutionNumber?: string;
    winningSupplierId?: number;
    winningSupplierName?: string;
    awardedAmount?: number;
    remarks?: string;
  }
) {
  const db = await requireDb();
  const [abstract] = await db.select().from(quotationAbstracts).where(eq(quotationAbstracts.rfqId, rfqId)).limit(1);
  if (!abstract || abstract.status !== "recommended") throw new Error("A recommended quotation abstract is required before approval.");

  await db.update(quotationAbstracts).set({ status: "approved", approvedById: user.id }).where(eq(quotationAbstracts.id, abstract.id));
  await db.update(rfqs).set({ status: "approved" }).where(eq(rfqs.id, rfqId));

  const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, rfqId)).limit(1);
  let supplierName = options?.winningSupplierName;
  if (!supplierName && abstract.recommendedSupplierId) {
    const [sup] = await db.select().from(suppliers).where(eq(suppliers.id, abstract.recommendedSupplierId)).limit(1);
    if (sup) supplierName = sup.companyName;
  }

  // Update linked Purchase Request status to approved so PO preparation and Notice of Award can proceed
  if (rfq?.purchaseRequestId) {
    await db.update(purchaseRequests).set({ status: "approved" }).where(eq(purchaseRequests.id, rfq.purchaseRequestId));

    // Formally generate BAC transmittal endorsing award recommendation to HoPE (Section 5.8.1)
    const resNo = options?.resolutionNumber || `2601-GAS2-${rfq.rfqNumber.replace(/^RFQ-/, "")}`;
    const transmittalNumber = `BAC-AWARD-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
    const awardFormatted = options?.awardedAmount
      ? `₱${Number(options.awardedAmount).toLocaleString("en-PH", { minimumFractionDigits: 2 })}`
      : "";
    await db.insert(bacTransmittals).values({
      transmittalNumber,
      purchaseRequestId: rfq.purchaseRequestId,
      fromOffice: "Bids and Awards Committee",
      toOffice: "Head of the Procuring Entity (HoPE / College President)",
      subject: `Step 5.8: Recommendation on the Award of Contract - RFQ #${rfq.rfqNumber} (${supplierName || "S/LCRQ"})`,
      remarks: `Pursuant to Section 5.8.1, the BAC recommends to the HoPE the award of contract in favor of ${supplierName || "the lowest bidder"} with the Single or Lowest Calculated and Responsive Quotation (S/LCRQ)${awardFormatted ? ` in the amount of ${awardFormatted}` : ""}.${options?.remarks ? ` Remarks: ${options.remarks}` : ""}`,
      status: "sent",
      preparedById: user.id,
      sentAt: new Date(),
    });

    // Create or update pending Notice of Award in lettersOfNotice for HoPE approval
    const [existingNotice] = await db
      .select()
      .from(lettersOfNotice)
      .where(and(eq(lettersOfNotice.purchaseRequestId, rfq.purchaseRequestId), eq(lettersOfNotice.noticeType, "award")))
      .limit(1);

    if (!existingNotice) {
      const noticeNumber = `NOA-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`;
      await db.insert(lettersOfNotice).values({
        noticeNumber,
        noticeType: "award",
        purchaseRequestId: rfq.purchaseRequestId,
        supplierId: options?.winningSupplierId || abstract.recommendedSupplierId || null,
        subject: `Notice of Award - BAC Res. No. ${resNo}`,
        body: `Pursuant to Section 5.8.1 of the procurement guidelines, the BAC has recommended the award of contract in your favor as the Single or Lowest Calculated and Responsive Quotation (S/LCRQ). Awaiting executive confirmation by the Head of the Procuring Entity (HoPE).`,
        status: "pending_hope_approval",
        issuedById: user.id,
      });
    }
  }

  await writeAuditEvent({
    entityType: "quotation_abstract",
    entityId: abstract.id,
    action: "award_recommended_to_hope",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: {
      step: "5.8.1",
      rfqId,
      recommendedSupplierId: abstract.recommendedSupplierId,
      winningSupplierName: supplierName,
      awardedAmount: options?.awardedAmount,
      resolutionNumber: options?.resolutionNumber,
    },
  });

  await notifyRoles(["administrative_approver", "procurement_officer", "procurement_staff", "admin"], {
    kind: "action_required",
    title: "Award of Contract Recommended to HoPE (Step 5.8)",
    body: `BAC has approved the Abstract of Quotations and recommends award of contract to ${supplierName || "winning supplier"} (S/LCRQ) under Section 5.8.1. Ready for HoPE executive approval and PO preparation.`,
    entityType: "quotation_abstract",
    entityId: abstract.id,
  });

  return { ...abstract, status: "approved" as const, approvedById: user.id };
}

export async function createPurchaseOrder(
  input:
    | number
    | {
        rfqId?: number;
        purchaseRequestId?: number;
        supplierId?: number;
        poNumber?: string;
        totalAmount?: number;
        placeOfDelivery?: string;
        deliveryTerm?: string;
        paymentTerm?: string;
        modeOfProcurement?: string;
        fundCluster?: string;
        scheduledDeliveryDate?: Date;
        chiefAccountantName?: string;
      },
  user: User,
  options?: ProcurementWorkflowOptions,
  customDetails?: {
    poNumber?: string;
    placeOfDelivery?: string;
    deliveryTerm?: string;
    paymentTerm?: string;
    modeOfProcurement?: string;
    fundCluster?: string;
    scheduledDeliveryDate?: Date;
    chiefAccountantName?: string;
  }
) {
  const db = options?.db ?? (await requireDb());
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;

  let rfqId: number | undefined;
  let purchaseRequestId: number;
  let supplierId: number;
  let totalAmount: string;
  let deliveryDays = 30;

  if (typeof input === "number") {
    rfqId = input;
    const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, rfqId)).limit(1);
    const [abstract] = await db.select().from(quotationAbstracts).where(eq(quotationAbstracts.rfqId, rfqId)).limit(1);
    if (!rfq || !abstract || abstract.status !== "approved") {
      throw new Error("An approved quotation abstract is required before a Purchase Order can be generated.");
    }
    const [quote] = await db
      .select()
      .from(supplierQuotations)
      .where(and(eq(supplierQuotations.rfqId, rfqId), eq(supplierQuotations.supplierId, abstract.recommendedSupplierId)))
      .limit(1);
    if (!quote) throw new Error("The recommended supplier quotation could not be found.");
    purchaseRequestId = rfq.purchaseRequestId;
    supplierId = quote.supplierId;
    totalAmount = quote.totalPrice;
    deliveryDays = quote.deliveryDays || 30;
  } else {
    rfqId = input.rfqId;
    if (input.rfqId) {
      const [rfq] = await db.select().from(rfqs).where(eq(rfqs.id, input.rfqId)).limit(1);
      if (!rfq) throw new Error("Linked RFQ not found.");
      purchaseRequestId = input.purchaseRequestId || rfq.purchaseRequestId;
      const [abstract] = await db.select().from(quotationAbstracts).where(eq(quotationAbstracts.rfqId, input.rfqId)).limit(1);
      supplierId = input.supplierId || (abstract ? abstract.recommendedSupplierId : 1);
      const [quote] = await db
        .select()
        .from(supplierQuotations)
        .where(and(eq(supplierQuotations.rfqId, input.rfqId), eq(supplierQuotations.supplierId, supplierId)))
        .limit(1);
      totalAmount = input.totalAmount ? String(input.totalAmount) : (quote?.totalPrice || "0.00");
    } else if (input.purchaseRequestId) {
      purchaseRequestId = input.purchaseRequestId;
      const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
      if (!pr) throw new Error("Purchase Request not found.");
      supplierId = input.supplierId || 1;
      totalAmount = input.totalAmount ? String(input.totalAmount) : (pr.totalEstimate || "0.00");
    } else {
      throw new Error("Either rfqId or purchaseRequestId is required to prepare a Purchase Order.");
    }
  }

  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  if (!pr) throw new Error("The Purchase Request linked to this Purchase Order could not be found.");

  const poNumber =
    (typeof input === "object" ? input.poNumber?.trim() : undefined) ||
    customDetails?.poNumber?.trim() ||
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${Date.now().toString().slice(-6)}`;

  const placeOfDelivery =
    (typeof input === "object" ? input.placeOfDelivery : undefined) ||
    customDetails?.placeOfDelivery ||
    "Batanes State College, San Antonio, Basco, Batanes";

  const deliveryTerm =
    (typeof input === "object" ? input.deliveryTerm : undefined) ||
    customDetails?.deliveryTerm ||
    "FOB Destination";

  const paymentTerm =
    (typeof input === "object" ? input.paymentTerm : undefined) ||
    customDetails?.paymentTerm ||
    "15 days upon complete delivery";

  const modeOfProcurement =
    (typeof input === "object" ? input.modeOfProcurement : undefined) ||
    customDetails?.modeOfProcurement ||
    "Small Value Procurement (Sec. 53.9)";

  const fundCluster =
    (typeof input === "object" ? input.fundCluster : undefined) ||
    customDetails?.fundCluster ||
    "Fund 165";

  const chiefAccountantName =
    (typeof input === "object" ? input.chiefAccountantName : undefined) ||
    customDetails?.chiefAccountantName ||
    "RHEA ANGELLICA B. ADDATU, CPA";

  const scheduledDeliveryDate =
    (typeof input === "object" ? input.scheduledDeliveryDate : undefined) ||
    customDetails?.scheduledDeliveryDate ||
    null;

  // Check if a Purchase Order already exists for this PR
  const [existingPo] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.purchaseRequestId, purchaseRequestId)).limit(1);
  const [numberConflict] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.poNumber, poNumber)).limit(1);
  if (numberConflict && numberConflict.id !== existingPo?.id) {
    throw new Error(`Purchase Order number ${poNumber} is already in use. Enter a unique number or leave it blank to auto-generate one.`);
  }

  let poId: number;
  if (existingPo) {
    poId = existingPo.id;
    await db
      .update(purchaseOrders)
      .set({
        poNumber,
        rfqId: rfqId || existingPo.rfqId,
        supplierId,
        totalAmount,
        placeOfDelivery,
        scheduledDeliveryDate,
        deliveryTerm,
        paymentTerm,
        modeOfProcurement,
        fundCluster,
        chiefAccountantName,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrders.id, existingPo.id));
  } else {
    await db.insert(purchaseOrders).values({
      poNumber,
      purchaseRequestId,
      rfqId: rfqId || null,
      supplierId,
      totalAmount,
      generatedById: user.id,
      status: "pending_approval",
      placeOfDelivery,
      scheduledDeliveryDate,
      deliveryTerm,
      paymentTerm,
      modeOfProcurement,
      fundCluster,
      chiefAccountantName,
    });
    const [inserted] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.poNumber, poNumber)).limit(1);
    if (!inserted) throw new Error("Purchase Order could not be created.");
    poId = inserted.id;
  }

  await db.update(purchaseRequests).set({ status: "po" }).where(eq(purchaseRequests.id, purchaseRequestId));
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId)).limit(1);

  await recordAudit({
    entityType: "purchase_order",
    entityId: po.id,
    action: "generated",
    performedById: user.id,
    performedByRole: normalizeProcurementRole(user.role),
    details: { poNumber, totalAmount },
  });

  await notifyRoleGroup(["administrative_approver", "admin"], {
    kind: "action_required",
    title: `Purchase Order Prepared (${poNumber})`,
    body: `Procurement Staff prepared official Purchase Order ${poNumber}. Awaiting Contract Signing: Budget Officer certification and HoPE signature.`,
    entityType: "purchase_order",
    entityId: po.id,
  });

  return po;
}

export async function signPurchaseOrderContract(
  input: {
    purchaseOrderId: number;
    signatoryRole: "budget_officer" | "hope";
    orsBursNumber?: string;
    fundsAvailable?: number;
    chiefAccountantName?: string;
    authorizedOfficialName?: string;
    authorizedOfficialDesignation?: string;
  },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const notifyRoleGroup = options?.notifyRoleGroup ?? notifyRoles;
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.purchaseOrderId)).limit(1);
  if (!po) throw new Error("Purchase Order not found.");

  const updates: Partial<typeof purchaseOrders.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (input.signatoryRole === "budget_officer") {
    const actorRole = normalizeProcurementRole(user.role);
    if (!roleCanAct(actorRole, ["administrative_approver", "admin"])) {
      throw new Error("Access restricted to authorized administrative approver or Admin.");
    }
    updates.orsBursNumber = input.orsBursNumber?.trim() || po.orsBursNumber || `2026-01-${Date.now().toString().slice(-4)}`;
    updates.fundsAvailable = input.fundsAvailable ? input.fundsAvailable.toFixed(2) : po.fundsAvailable || po.totalAmount;
    updates.chiefAccountantName = input.chiefAccountantName?.trim() || po.chiefAccountantName || user.name || "Budget Officer / Chief Accountant";

    // If HoPE has also already signed, advance status to approved (ready for release by PO I)
    if (po.authorizedOfficialName || input.authorizedOfficialName) {
      updates.status = "approved";
      updates.approvedById = po.approvedById || user.id;
    }

    await recordAudit({
      entityType: "purchase_order",
      entityId: po.id,
      action: "po_budget_certified",
      performedById: user.id,
      performedByRole: actorRole,
      details: {
        poNumber: po.poNumber,
        orsBursNumber: updates.orsBursNumber,
        fundsAvailable: updates.fundsAvailable,
      },
    });
  } else if (input.signatoryRole === "hope") {
    const actorRole = normalizeProcurementRole(user.role);
    if (!roleCanAct(actorRole, ["administrative_approver", "admin"])) {
      throw new Error("Access restricted to authorized administrative approver or Admin.");
    }
    updates.authorizedOfficialName = input.authorizedOfficialName?.trim() || "DJOVI REGALA DURANTE, DPA";
    updates.authorizedOfficialDesignation = input.authorizedOfficialDesignation?.trim() || "SUC President I / HoPE";
    updates.approvedById = user.id;

    // If Budget Officer has certified (or already has ORS/BURS), advance status to approved (ready for release by PO I)
    if (po.orsBursNumber || input.orsBursNumber) {
      updates.status = "approved";
    }

    await recordAudit({
      entityType: "purchase_order",
      entityId: po.id,
      action: "po_hope_signed",
      performedById: user.id,
      performedByRole: actorRole,
      details: {
        poNumber: po.poNumber,
        authorizedOfficialName: updates.authorizedOfficialName,
        authorizedOfficialDesignation: updates.authorizedOfficialDesignation,
      },
    });
  }

  await db.update(purchaseOrders).set(updates).where(eq(purchaseOrders.id, po.id));
  const [updated] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id)).limit(1);

  if (updated && updated.status === "approved") {
    await notifyRoleGroup(["procurement_officer", "procurement_officer_i", "admin"], {
      kind: "action_required",
      title: `PO Contract Signed & Ready for Release (${po.poNumber})`,
      body: `Budget Officer certified and HoPE signed Purchase Order ${po.poNumber}. Procurement Officer I can now release to supplier.`,
      entityType: "purchase_order",
      entityId: po.id,
    });
  }

  return updated;
}

export async function recordHistoricalPrice(input: { itemDescription: string; unit: string; unitPrice: number; supplierId?: number; purchaseOrderId?: number; observedAt?: Date }, user: User) {
  const db = await requireDb();
  if (input.unitPrice <= 0) throw new Error("Historical unit price must be positive.");
  await db.insert(historicalPrices).values({ itemDescription: input.itemDescription.trim(), unit: input.unit.trim(), unitPrice: input.unitPrice.toFixed(2), supplierId: input.supplierId ?? null, purchaseOrderId: input.purchaseOrderId ?? null, observedAt: input.observedAt ?? new Date(), recordedById: user.id });
  const [price] = await db.select().from(historicalPrices).where(and(eq(historicalPrices.itemDescription, input.itemDescription.trim()), eq(historicalPrices.recordedById, user.id))).orderBy(desc(historicalPrices.id)).limit(1);
  if (!price) throw new Error("Historical price could not be recorded.");
  return price;
}

export type HistoricalPmrImportRow = Omit<typeof pmrHistoricalRecords.$inferInsert, "id" | "importedAt">;

export async function importHistoricalPmrRecords(rows: HistoricalPmrImportRow[]) {
  const db = await requireDb();
  const validRows = rows.filter((row) => row.fiscalYear === 2025 && row.prNumber.trim().length > 0 && row.recordKey.trim().length > 0);
  if (!validRows.length) return { imported: 0, skipped: rows.length };
  for (let offset = 0; offset < validRows.length; offset += 250) {
    await db.insert(pmrHistoricalRecords).values(validRows.slice(offset, offset + 250)).onConflictDoNothing({ target: pmrHistoricalRecords.recordKey });
  }
  return { imported: validRows.length, skipped: rows.length - validRows.length };
}

export async function listHistoricalPmrRecords(filters: { fiscalYear?: number; month?: string; office?: string; supplier?: string; status?: string; search?: string; limit?: number } = {}) {
  const db = await requireDb();
  const conditions = [];
  if (filters.fiscalYear) conditions.push(eq(pmrHistoricalRecords.fiscalYear, filters.fiscalYear));
  if (filters.month) conditions.push(eq(pmrHistoricalRecords.month, filters.month));
  if (filters.office) conditions.push(eq(pmrHistoricalRecords.office, filters.office));
  if (filters.supplier) conditions.push(eq(pmrHistoricalRecords.supplier, filters.supplier));
  if (filters.status) conditions.push(eq(pmrHistoricalRecords.status, filters.status));
  if (filters.search) {
    const safeTerm = escapeSqlLike(filters.search.trim().slice(0, 120));
    const term = `%${safeTerm}%`;
    conditions.push(or(ilike(pmrHistoricalRecords.prNumber, term), ilike(pmrHistoricalRecords.item, term), ilike(pmrHistoricalRecords.endUser, term), ilike(pmrHistoricalRecords.supplier, term)));
  }
  return db.select().from(pmrHistoricalRecords).where(conditions.length ? and(...conditions) : undefined).orderBy(desc(pmrHistoricalRecords.prNumber), pmrHistoricalRecords.id).limit(Math.min(filters.limit ?? 500, 2000));
}

export async function getHistoricalPmrSummary(fiscalYear = 2025) {
  const db = await requireDb();
  const rows = await db.select().from(pmrHistoricalRecords).where(eq(pmrHistoricalRecords.fiscalYear, fiscalYear));
  const offices = new Set(rows.map((row) => row.office).filter(Boolean));
  const suppliers = new Set(rows.map((row) => row.supplier).filter(Boolean));
  const prs = new Set(rows.map((row) => row.prNumber));
  const total = rows.reduce((sum, row) => sum + Number(row.total ?? 0), 0);
  const estimated = rows.reduce((sum, row) => sum + Number(row.estimatedTotal ?? 0), 0);
  return { fiscalYear, records: rows.length, purchaseRequests: prs.size, offices: offices.size, suppliers: suppliers.size, estimatedTotal: estimated, actualTotal: total };
}

export async function getProcurementForecast() {
  const db = await requireDb();
  const rows = await db.select().from(historicalPrices).orderBy(historicalPrices.itemDescription, historicalPrices.observedAt);
  const byItem = rows.reduce<Record<string, typeof rows>>((grouped, row) => { (grouped[row.itemDescription] ??= []).push(row); return grouped; }, {});
  return Object.entries(byItem).map(([itemDescription, points]) => {
    const prices = points.map((point) => Number(point.unitPrice));
    const average = prices.reduce((sum, price) => sum + price, 0) / prices.length;
    const trend = prices.length > 1 ? (prices[prices.length - 1] - prices[0]) / Math.max(prices[0], 1) : 0;
    return { itemDescription, unit: points[0].unit, points: points.map((point) => ({ observedAt: point.observedAt, unitPrice: Number(point.unitPrice) })), averagePrice: average, forecastPrice: average * (1 + trend), trendPercent: trend * 100 };
  });
}

export async function getPublicPurchaseRequestTracking(trackingToken: string) {
  const db = await requireDb();
  const [purchaseRequest] = await db.select({ id: purchaseRequests.id, prNumber: purchaseRequests.prNumber, purpose: purchaseRequests.purpose, status: purchaseRequests.status, createdAt: purchaseRequests.createdAt, submittedAt: purchaseRequests.submittedAt, updatedAt: purchaseRequests.updatedAt }).from(purchaseRequests).where(eq(purchaseRequests.trackingToken, trackingToken)).limit(1);
  if (!purchaseRequest) throw new Error("Tracking record not found.");
  const [preCanvass] = await db.select().from(preCanvasses).where(eq(preCanvasses.purchaseRequestId, purchaseRequest.id)).limit(1);
  const [purchaseOrder] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.purchaseRequestId, purchaseRequest.id)).limit(1);
  // Scope to purchase_request rows: entityId alone collides with suppliers, user profiles, etc. sharing the same numeric id.
  // Keep the narrow column list — this endpoint is public and must not expose details/performedBy.
  const events = await db.select({ action: auditTrails.action, createdAt: auditTrails.createdAt }).from(auditTrails).where(and(eq(auditTrails.entityType, "purchase_request"), eq(auditTrails.entityId, purchaseRequest.id))).orderBy(auditTrails.createdAt);
  return { purchaseRequest, preCanvass: preCanvass ? { status: preCanvass.status, updatedAt: preCanvass.updatedAt } : null, purchaseOrder: purchaseOrder ? { poNumber: purchaseOrder.poNumber, status: purchaseOrder.status, updatedAt: purchaseOrder.updatedAt } : null, events };
}

async function getEligibleTestOnlyPackage(ppmpEntryId: number, db: ReturnType<typeof drizzle>) {
  const [record] = await db.select({ ppmp: appPpmpEntries, officeCode: offices.code, objectCode: objectsOfExpenditure.code }).from(appPpmpEntries)
    .innerJoin(offices, eq(offices.id, appPpmpEntries.officeId))
    .innerJoin(objectsOfExpenditure, eq(objectsOfExpenditure.id, appPpmpEntries.objectOfExpenditureId))
    .where(eq(appPpmpEntries.id, ppmpEntryId)).limit(1);
  if (!record || !isEligibleTestOnlyPackage({ description: record.ppmp.description, fundSource: record.ppmp.fundSource, remarks: record.ppmp.remarks, officeCode: record.officeCode, objectCode: record.objectCode })) {
    throw new Error("Only clearly labelled non-operational test packages with dedicated TEST reference records may be managed here.");
  }
  return record;
}

export async function listAdminTestRecordPackages() {
  const db = await requireDb();
  const rows = await db.select({ ppmp: appPpmpEntries, officeCode: offices.code, officeName: offices.name, objectCode: objectsOfExpenditure.code, objectName: objectsOfExpenditure.name, archive: testRecordArchives })
    .from(appPpmpEntries)
    .innerJoin(offices, eq(offices.id, appPpmpEntries.officeId))
    .innerJoin(objectsOfExpenditure, eq(objectsOfExpenditure.id, appPpmpEntries.objectOfExpenditureId))
    .leftJoin(testRecordArchives, eq(testRecordArchives.ppmpEntryId, appPpmpEntries.id))
    .where(like(appPpmpEntries.description, `${TEST_ONLY_PREFIX}%`))
    .orderBy(desc(appPpmpEntries.createdAt));
  const purchaseRequestsByPpmp = await db.select().from(purchaseRequests);
  return rows.filter((row) => isEligibleTestOnlyPackage({ description: row.ppmp.description, fundSource: row.ppmp.fundSource, remarks: row.ppmp.remarks, officeCode: row.officeCode, objectCode: row.objectCode })).map((row) => ({
    ...row,
    purchaseRequests: purchaseRequestsByPpmp.filter((purchaseRequest) => purchaseRequest.ppmpEntryId === row.ppmp.id).map((purchaseRequest) => ({ id: purchaseRequest.id, prNumber: purchaseRequest.prNumber, status: purchaseRequest.status, totalEstimate: purchaseRequest.totalEstimate })),
  }));
}

export async function archiveTestRecordPackage(input: { ppmpEntryId: number; reason: string }, user: User) {
  const db = await requireDb();
  const record = await getEligibleTestOnlyPackage(input.ppmpEntryId, db);
  const [existing] = await db.select().from(testRecordArchives).where(eq(testRecordArchives.ppmpEntryId, record.ppmp.id)).limit(1);
  if (existing) return existing;
  await db.insert(testRecordArchives).values({ ppmpEntryId: record.ppmp.id, archivedById: user.id, archiveReason: input.reason.trim() });
  const [archive] = await db.select().from(testRecordArchives).where(eq(testRecordArchives.ppmpEntryId, record.ppmp.id)).limit(1);
  if (!archive) throw new Error("The test-record archive entry could not be saved.");
  await writeAuditEvent({ entityType: "test_record_package", entityId: record.ppmp.id, action: "archived", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { reason: archive.archiveReason } });
  return archive;
}

export async function cleanupArchivedTestRecordPackage(ppmpEntryId: number, user: User) {
  const db = await requireDb();
  const [archive] = await db.select().from(testRecordArchives).where(eq(testRecordArchives.ppmpEntryId, ppmpEntryId)).limit(1);
  if (!archive) throw new Error("Archive the eligible test package before running cleanup.");
  if (archive.cleanedAt) return { ppmpEntryId, alreadyCleaned: true };
  await getEligibleTestOnlyPackage(ppmpEntryId, db);
  const testPurchaseRequests = await db.select().from(purchaseRequests).where(eq(purchaseRequests.ppmpEntryId, ppmpEntryId));
  const prIds = testPurchaseRequests.map((record) => record.id);
  const testPreCanvasses = prIds.length ? await db.select().from(preCanvasses).where(inArray(preCanvasses.purchaseRequestId, prIds)) : [];
  const preCanvassIds = testPreCanvasses.map((record) => record.id);
  const testPurchaseOrders = prIds.length ? await db.select().from(purchaseOrders).where(inArray(purchaseOrders.purchaseRequestId, prIds)) : [];
  const purchaseOrderIds = testPurchaseOrders.map((record) => record.id);
  const testRfqs = prIds.length ? await db.select().from(rfqs).where(inArray(rfqs.purchaseRequestId, prIds)) : [];
  const rfqIds = testRfqs.map((record) => record.id);
  const testAbstracts = preCanvassIds.length ? await db.select().from(abstractsOfCanvass).where(inArray(abstractsOfCanvass.preCanvassId, preCanvassIds)) : [];
  const abstractIds = testAbstracts.map((record) => record.id);

  for (const purchaseRequest of testPurchaseRequests.filter((record) => record.status === "procurement_review")) {
    await db.update(budgetAllotments).set({ committedAmount: sql`GREATEST(${budgetAllotments.committedAmount} - ${purchaseRequest.totalEstimate}, 0)` }).where(and(eq(budgetAllotments.officeId, purchaseRequest.officeId), eq(budgetAllotments.objectOfExpenditureId, purchaseRequest.objectOfExpenditureId), eq(budgetAllotments.fiscalYear, new Date().getFullYear())));
  }
  if (rfqIds.length) {
    await db.delete(quotationAbstracts).where(inArray(quotationAbstracts.rfqId, rfqIds));
    await db.delete(supplierQuotations).where(inArray(supplierQuotations.rfqId, rfqIds));
  }
  if (purchaseOrderIds.length) {
    await db.delete(deliveryReceipts).where(inArray(deliveryReceipts.purchaseOrderId, purchaseOrderIds));
    await db.delete(pmrLogs).where(inArray(pmrLogs.purchaseOrderId, purchaseOrderIds));
    await db.delete(historicalPrices).where(inArray(historicalPrices.purchaseOrderId, purchaseOrderIds));
    await db.delete(purchaseOrders).where(inArray(purchaseOrders.id, purchaseOrderIds));
  }
  if (preCanvassIds.length) {
    await db.delete(mcdmRecommendations).where(inArray(mcdmRecommendations.preCanvassId, preCanvassIds));
    await db.delete(preCanvassQuotes).where(inArray(preCanvassQuotes.preCanvassId, preCanvassIds));
    await db.delete(abstractsOfCanvass).where(inArray(abstractsOfCanvass.preCanvassId, preCanvassIds));
    await db.delete(preCanvasses).where(inArray(preCanvasses.id, preCanvassIds));
  }
  if (prIds.length) {
    await db.delete(lettersOfNotice).where(inArray(lettersOfNotice.purchaseRequestId, prIds));
    await db.delete(bacTransmittals).where(inArray(bacTransmittals.purchaseRequestId, prIds));
    await db.delete(purchaseRequestItems).where(inArray(purchaseRequestItems.purchaseRequestId, prIds));
    await db.delete(rfqs).where(inArray(rfqs.id, rfqIds));
    await db.delete(purchaseRequests).where(inArray(purchaseRequests.id, prIds));
  }
  const documentConditions = [and(eq(procurementDocuments.entityType, "app_ppmp_entry"), eq(procurementDocuments.entityId, ppmpEntryId)), ...prIds.map((id) => and(eq(procurementDocuments.entityType, "purchase_request"), eq(procurementDocuments.entityId, id))), ...preCanvassIds.map((id) => and(eq(procurementDocuments.entityType, "pre_canvass"), eq(procurementDocuments.entityId, id))), ...abstractIds.map((id) => and(eq(procurementDocuments.entityType, "abstract_of_canvass"), eq(procurementDocuments.entityId, id))), ...purchaseOrderIds.map((id) => and(eq(procurementDocuments.entityType, "purchase_order"), eq(procurementDocuments.entityId, id)))];
  if (documentConditions.length) await db.delete(procurementDocuments).where(or(...documentConditions));
  const notificationConditions = [and(eq(workflowNotifications.entityType, "app_ppmp_entry"), eq(workflowNotifications.entityId, ppmpEntryId)), ...prIds.map((id) => and(eq(workflowNotifications.entityType, "purchase_request"), eq(workflowNotifications.entityId, id))), ...preCanvassIds.map((id) => and(eq(workflowNotifications.entityType, "pre_canvass"), eq(workflowNotifications.entityId, id))), ...abstractIds.map((id) => and(eq(workflowNotifications.entityType, "abstract_of_canvass"), eq(workflowNotifications.entityId, id))), ...purchaseOrderIds.map((id) => and(eq(workflowNotifications.entityType, "purchase_order"), eq(workflowNotifications.entityId, id)))];
  if (notificationConditions.length) await db.delete(workflowNotifications).where(or(...notificationConditions));
  const correctionConditions = [
    ...preCanvassIds.map((id) => and(eq(workflowCorrections.entityType, "pre_canvass"), eq(workflowCorrections.entityId, id))),
    ...abstractIds.map((id) => and(eq(workflowCorrections.entityType, "abstract_of_canvass"), eq(workflowCorrections.entityId, id))),
    ...purchaseOrderIds.map((id) => and(eq(workflowCorrections.entityType, "purchase_order"), eq(workflowCorrections.entityId, id))),
  ];
  if (correctionConditions.length) await db.delete(workflowCorrections).where(or(...correctionConditions));
  await db.delete(appPpmpEntries).where(eq(appPpmpEntries.id, ppmpEntryId));
  await db.update(testRecordArchives).set({ cleanedAt: new Date() }).where(eq(testRecordArchives.id, archive.id));
  await writeAuditEvent({ entityType: "test_record_package", entityId: ppmpEntryId, action: "cleaned", performedById: user.id, performedByRole: normalizeProcurementRole(user.role), details: { prCount: prIds.length, preCanvassCount: preCanvassIds.length, abstractCount: abstractIds.length, purchaseOrderCount: purchaseOrderIds.length } });
  return { ppmpEntryId, purchaseRequestCount: prIds.length, preCanvassCount: preCanvassIds.length, abstractCount: abstractIds.length, purchaseOrderCount: purchaseOrderIds.length };
}

export async function getProcurementDashboard(user: User) {
  const db = await requireDb();
  const isEndUser = normalizeProcurementRole(user.role) === "end_user";
  const activeArchives = await db.select().from(testRecordArchives).where(isNull(testRecordArchives.cleanedAt));
  const archivedPpmpEntryIds = new Set(activeArchives.map((archive) => archive.ppmpEntryId));
  const prRows = (await listPurchaseRequests(user)).filter((record) => !record.ppmpEntryId || !archivedPpmpEntryIds.has(record.ppmpEntryId));
  const preCanvassRows = isEndUser ? (prRows.length ? await db.select().from(preCanvasses).where(inArray(preCanvasses.purchaseRequestId, prRows.map((pr) => pr.id))) : []) : await db.select().from(preCanvasses);
  const preCanvassIds = preCanvassRows.map((record) => record.id);
  const preCanvassQuoteRows = preCanvassIds.length ? await db.select().from(preCanvassQuotes).where(inArray(preCanvassQuotes.preCanvassId, preCanvassIds)) : [];
  const abstractOfCanvassRows = preCanvassIds.length ? await db.select().from(abstractsOfCanvass).where(inArray(abstractsOfCanvass.preCanvassId, preCanvassIds)) : [];
  const rfqRows = isEndUser ? [] : await db.select().from(rfqs);
  let quotationRows = isEndUser ? [] : await db.select().from(supplierQuotations);

  // Automatically sync End-User pre-canvass quotes into RFQ supplierQuotations so they seamlessly appear in Step 5.7
  if (!isEndUser && rfqRows.length > 0 && preCanvassRows.length > 0) {
    const existingQuotesByRfq = new Map<number, (typeof quotationRows)[0][]>();
    for (const q of quotationRows) {
      const list = existingQuotesByRfq.get(q.rfqId) ?? [];
      list.push(q);
      existingQuotesByRfq.set(q.rfqId, list);
    }

    const preCanvassByPrId = new Map<number, (typeof preCanvassRows)[0]>();
    for (const pc of preCanvassRows) {
      preCanvassByPrId.set(pc.purchaseRequestId, pc);
    }

    const preQuotesByPcId = new Map<number, (typeof preCanvassQuoteRows)[0][]>();
    for (const pq of preCanvassQuoteRows) {
      const list = preQuotesByPcId.get(pq.preCanvassId) ?? [];
      list.push(pq);
      preQuotesByPcId.set(pq.preCanvassId, list);
    }

    const quotesToAutoInsert: {
      rfqId: number;
      supplierId: number;
      totalPrice: string;
      deliveryDays: number;
      isCompliant: number;
      notes: string;
    }[] = [];

    for (const rfq of rfqRows) {
      const existingQuotes = existingQuotesByRfq.get(rfq.id) ?? [];
      const pc = preCanvassByPrId.get(rfq.purchaseRequestId);
      if (pc) {
        const preQuotes = preQuotesByPcId.get(pc.id) ?? [];
        if (preQuotes.length > 0 && existingQuotes.length < preQuotes.length) {
          const existingSupplierIds = new Set(existingQuotes.map((q) => q.supplierId));
          for (const pq of preQuotes) {
            if (!existingSupplierIds.has(pq.supplierId)) {
              quotesToAutoInsert.push({
                rfqId: rfq.id,
                supplierId: pq.supplierId,
                totalPrice: pq.totalPrice,
                deliveryDays: pq.deliveryDays,
                isCompliant: pq.isCompliant,
                notes: pq.notes
                  ? `[Pre-Canvass ${pc.preCanvassNumber}] ${pq.notes}`
                  : `Adopted from End-User Pre-Canvass ${pc.preCanvassNumber}`,
              });
            }
          }
        }
      }
    }

    if (quotesToAutoInsert.length > 0) {
      await db.insert(supplierQuotations).values(quotesToAutoInsert);
      quotationRows = await db.select().from(supplierQuotations);
    }
  }
  const abstractRows = isEndUser ? [] : await db.select().from(quotationAbstracts);
  const poRows = isEndUser ? (prRows.length ? await db.select().from(purchaseOrders).where(inArray(purchaseOrders.purchaseRequestId, prRows.map((pr) => pr.id))) : []) : await db.select().from(purchaseOrders);
  const poIds = poRows.map((po) => po.id);
  const deliveryRows = poIds.length ? await db.select().from(deliveryReceipts).where(inArray(deliveryReceipts.purchaseOrderId, poIds)) : [];
  const pmrRows = poIds.length ? await db.select().from(pmrLogs).where(inArray(pmrLogs.purchaseOrderId, poIds)) : [];
  const auditRows = isEndUser ? (await listAuditTrails({}, user)).items : await db.select().from(auditTrails);
  const planRows = (isEndUser ? await db.select().from(appPpmpEntries).where(eq(appPpmpEntries.preparedById, user.id)) : await db.select().from(appPpmpEntries)).filter((record) => !archivedPpmpEntryIds.has(record.id));
  const [documents, corrections, notifications] = await Promise.all([listProcurementDocuments(user), listWorkflowCorrections(user), listWorkflowNotifications(user)]);
  const relatedPrs = prRows;
  const relatedItems = isEndUser
    ? (prRows.length ? await db.select().from(purchaseRequestItems).where(inArray(purchaseRequestItems.purchaseRequestId, prRows.map((pr) => pr.id))) : [])
    : (prRows.length ? await db.select().from(purchaseRequestItems).where(inArray(purchaseRequestItems.purchaseRequestId, prRows.map((pr) => pr.id))) : []);
  const closedPurchaseOrders = poRows.filter((po) => po.status === "closed");
  const cycleTimes = closedPurchaseOrders.map((po) => {
    const pr = relatedPrs.find((record) => record.id === po.purchaseRequestId);
    return pr ? (po.updatedAt.getTime() - pr.createdAt.getTime()) / 86_400_000 : null;
  }).filter((value): value is number => value !== null);
  const completedPrIds = new Set(closedPurchaseOrders.map((po) => po.purchaseRequestId));
  const commodityTotals = relatedItems.filter((item) => completedPrIds.has(item.purchaseRequestId)).reduce<Record<string, number>>((totals, item) => {
    totals[item.description] = (totals[item.description] ?? 0) + Number(item.totalCost);
    return totals;
  }, {});
  const topCommodities = Object.entries(commodityTotals).sort(([, a], [, b]) => b - a).slice(0, 5).map(([description, amount]) => ({ description, amount: amount.toFixed(2) }));
  return { purchaseRequests: prRows, purchaseRequestItems: relatedItems, preCanvasses: preCanvassRows, preCanvassQuotes: preCanvassQuoteRows, abstractsOfCanvass: abstractOfCanvassRows, deliveryReceipts: deliveryRows, pmrLogs: pmrRows, rfqs: rfqRows, supplierQuotations: quotationRows, quotationAbstracts: abstractRows, purchaseOrders: poRows, auditEvents: auditRows, appPpmpEntries: planRows, documents, corrections, notifications, analytics: { averageCycleTimeDays: cycleTimes.length ? cycleTimes.reduce((sum, value) => sum + value, 0) / cycleTimes.length : null, topCommodities } };
}

export async function assignRfqNumber(
  input: {
    fiscalYear?: number;
    mode: "sequential" | "urgent_manual";
    manualNumber?: string;
    urgentReason?: string;
    purchaseRequestId?: number;
    rfqId?: number;
  },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (!roleCanAct(actorRole, ["procurement_officer", "admin"])) {
    throw new Error("Your assigned role is not authorized to assign RFQ numbers.");
  }

  const fiscalYear = input.fiscalYear ?? new Date().getFullYear();
  let formattedRfqNumber: string;
  let sequenceNumber: number;

  if (input.mode === "urgent_manual") {
    if (!input.urgentReason || input.urgentReason.trim().length < 10) {
      throw new Error("A specific urgent reason of at least 10 characters is required for manual RFQ numbering.");
    }
    if (!input.manualNumber || !input.manualNumber.trim()) {
      throw new Error("A valid manual RFQ number must be provided.");
    }
    formattedRfqNumber = input.manualNumber.trim();
    const [existingAssignment] = await db.select().from(rfqNumberAssignments).where(eq(rfqNumberAssignments.formattedRfqNumber, formattedRfqNumber)).limit(1);
    if (existingAssignment) {
      throw new Error(`RFQ number "${formattedRfqNumber}" has already been assigned.`);
    }
    const existingYear = await db.select().from(rfqNumberAssignments).where(eq(rfqNumberAssignments.fiscalYear, fiscalYear));
    const maxSeq = existingYear.reduce((max, a) => Math.max(max, a.sequenceNumber), 0);
    sequenceNumber = maxSeq + 1;
  } else {
    const existingYear = await db.select().from(rfqNumberAssignments).where(eq(rfqNumberAssignments.fiscalYear, fiscalYear));
    let nextSeq = existingYear.reduce((max, a) => Math.max(max, a.sequenceNumber), 0) + 1;
    let candidate = `RFQ-${fiscalYear}-${String(nextSeq).padStart(4, "0")}`;
    while (existingYear.some((a) => a.formattedRfqNumber === candidate)) {
      nextSeq += 1;
      candidate = `RFQ-${fiscalYear}-${String(nextSeq).padStart(4, "0")}`;
    }
    sequenceNumber = nextSeq;
    formattedRfqNumber = candidate;
  }

  const [created] = await db.insert(rfqNumberAssignments).values({
    fiscalYear,
    sequenceNumber,
    formattedRfqNumber,
    assignmentMode: input.mode,
    urgentReason: input.urgentReason?.trim() || null,
    assignedById: user.id,
    assignedAt: new Date(),
    purchaseRequestId: input.purchaseRequestId ?? null,
    rfqId: input.rfqId ?? null,
    status: "active",
  }).returning();

  if (input.rfqId) {
    await db.update(rfqs).set({ rfqNumber: formattedRfqNumber, updatedAt: new Date() }).where(eq(rfqs.id, input.rfqId));
  }

  await recordAudit({
    entityType: "rfq",
    entityId: input.rfqId ?? created.id,
    action: "rfq_number_assigned",
    performedById: user.id,
    performedByRole: actorRole,
    details: {
      fiscalYear,
      sequenceNumber,
      formattedRfqNumber,
      assignmentMode: input.mode,
      urgentReason: input.urgentReason?.trim() || null,
      purchaseRequestId: input.purchaseRequestId,
      rfqId: input.rfqId,
    },
  });

  return created;
}

export const DEFAULT_FORM_TEMPLATES: Record<string, { displayName: string; configurationJson: Record<string, unknown> }> = {
  purchase_request: {
    displayName: "Purchase Request (Appendix 60)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit",
      headerText: "PURCHASE REQUEST",
      instructionText: "State clearly the purpose, commodity specifications, quantities, and approved unit costs.",
      signatoryLabels: { requester: "Requested By", approver: "Approved By" },
      requiredFields: ["prNumber", "officeId", "fundSource", "purpose", "items"],
    },
  },
  ppmp: {
    displayName: "Project Procurement Management Plan (PPMP)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit",
      headerText: "PROJECT PROCUREMENT MANAGEMENT PLAN",
      instructionText: "Plan procurement projects, schedules, and estimated budgets per object of expenditure.",
      requiredFields: ["fiscalYear", "officeId", "objectOfExpenditureId", "description", "plannedAmount"],
    },
  },
  pre_canvass: {
    displayName: "Pre-Canvass / Preliminary Quotation (Annex D/E)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit",
      headerText: "PRE-CANVASS / MARKET SCOPING",
      instructionText: "Collect three preliminary supplier quotations for market sounding prior to official RFQ.",
      requiredFields: ["preCanvassNumber", "purchaseRequestId", "quotationDeadline", "deliveryPeriodDays"],
    },
  },
  rfq: {
    displayName: "Request for Quotation (Official Annex D)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit",
      headerText: "REQUEST FOR QUOTATION",
      instructionText: "Suppliers must submit quotations within the standard 7 calendar days submission period.",
      responsePeriodDays: 7,
      requiredFields: ["rfqNumber", "purchaseRequestId", "quotationDeadline"],
    },
  },
  abstract_of_quotations: {
    displayName: "Abstract of Quotations (Annex F)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit / BAC",
      headerText: "ABSTRACT OF QUOTATIONS",
      instructionText: "Record lowest compliant quotation, supplier comparison, and BAC certification.",
      requiredFields: ["abstractNumber", "rfqId", "recommendedSupplierId", "certificationText"],
    },
  },
  letter_of_notice: {
    displayName: "Letter of Notice / Canvass Letter",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit",
      headerText: "LETTER OF NOTICE",
      instructionText: "Official transmittal and invitation to participate in price canvass.",
      requiredFields: ["noticeNumber", "supplierId", "purchaseRequestId"],
    },
  },
  purchase_order: {
    displayName: "Purchase Order (Appendix 61)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Procurement Unit",
      headerText: "PURCHASE ORDER",
      instructionText: "Prescribed government contract for goods and services delivery under RA 12009 (NGPA).",
      requiredFields: ["poNumber", "supplierId", "totalAmount", "placeOfDelivery", "deliveryTerm", "paymentTerm"],
    },
  },
  pmr: {
    displayName: "Procurement Monitoring Report (PMR)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Bids and Awards Committee / Procurement Office",
      headerText: "PROCUREMENT MONITORING REPORT",
      instructionText: "Comprehensive monitoring log of procurement lifecycle from PPMP to inspection.",
      requiredFields: ["pmrNumber", "purchaseOrderId", "completionDate", "responsibleOfficer"],
    },
  },
  supplier_evaluation_goods: {
    displayName: "Supplier Evaluation Form (Goods)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "PROCUREMENT UNIT",
      headerText: "SUPPLIER EVALUATION FORM (Goods)",
      subtitle: "To be accomplished by Procurement Office",
      instructions: "Please rate the supplier according to each criterion provided (1 to 4).",
      requiredFields: ["supplierId", "purchaseOrderId", "respondentName", "criteriaScores"],
    },
  },
  acknowledgement_receipt: {
    displayName: "Acknowledgement Receipt for Property / Inventory (PAR/ICS)",
    configurationJson: {
      institutionName: "[Agency / Institution Name]",
      officeUnit: "Property and Supply Unit",
      headerText: "ACKNOWLEDGEMENT RECEIPT FOR PROPERTY",
      instructionText: "Official property acknowledgement of custody and accountability for acquired equipment and supplies.",
      requiredFields: ["receiptNumber", "receivingOffice", "items"],
    },
  },
};

export async function listFormTemplates(options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  return db.select().from(formTemplates).orderBy(formTemplates.templateKey, desc(formTemplates.version));
}

export async function getActiveFormTemplate(templateKey: string, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const [active] = await db.select().from(formTemplates).where(and(eq(formTemplates.templateKey, templateKey), eq(formTemplates.status, "active"))).limit(1);
  if (active) return active;
  const fallback = DEFAULT_FORM_TEMPLATES[templateKey];
  if (fallback) {
    return {
      id: 0,
      templateKey,
      version: 1,
      displayName: fallback.displayName,
      status: "active" as const,
      configurationJson: fallback.configurationJson,
      createdById: 1,
      updatedById: 1,
      approvedById: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      activatedAt: new Date(),
    };
  }
  return null;
}

export async function saveFormTemplateDraft(
  input: { templateKey: string; displayName: string; configurationJson: Record<string, unknown> },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (actorRole !== "admin") {
    throw new Error("Only an Administrator can create or update form template drafts.");
  }

  const fallback = DEFAULT_FORM_TEMPLATES[input.templateKey];
  if (fallback?.configurationJson.requiredFields && Array.isArray(fallback.configurationJson.requiredFields)) {
    const required = fallback.configurationJson.requiredFields as string[];
    const inputRequired = Array.isArray(input.configurationJson.requiredFields) ? input.configurationJson.requiredFields as string[] : [];
    for (const req of required) {
      if (!inputRequired.includes(req)) {
        throw new Error(`Form template draft cannot omit mandatory workflow field "${req}".`);
      }
    }
  }

  const [existingDraft] = await db.select().from(formTemplates).where(and(eq(formTemplates.templateKey, input.templateKey), eq(formTemplates.status, "draft"))).limit(1);

  let template: typeof formTemplates.$inferSelect;
  if (existingDraft) {
    await db.update(formTemplates).set({
      displayName: input.displayName.trim(),
      configurationJson: input.configurationJson,
      updatedById: user.id,
      updatedAt: new Date(),
    }).where(eq(formTemplates.id, existingDraft.id));
    const [updated] = await db.select().from(formTemplates).where(eq(formTemplates.id, existingDraft.id)).limit(1);
    template = updated!;
  } else {
    const allVersions = await db.select().from(formTemplates).where(eq(formTemplates.templateKey, input.templateKey));
    const maxVersion = allVersions.reduce((max, t) => Math.max(max, t.version), 0);
    const newVersion = maxVersion + 1;
    const [created] = await db.insert(formTemplates).values({
      templateKey: input.templateKey,
      version: newVersion,
      displayName: input.displayName.trim(),
      status: "draft",
      configurationJson: input.configurationJson,
      createdById: user.id,
      updatedById: user.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    }).returning();
    template = created!;
  }

  await recordAudit({
    entityType: "form_template",
    entityId: template.id,
    action: "draft_saved",
    performedById: user.id,
    performedByRole: actorRole,
    details: { templateKey: input.templateKey, version: template.version, displayName: input.displayName },
  });

  return template;
}

export async function activateFormTemplate(
  templateId: number,
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (actorRole !== "admin") {
    throw new Error("Only an Administrator can activate procurement form templates.");
  }

  const [target] = await db.select().from(formTemplates).where(eq(formTemplates.id, templateId)).limit(1);
  if (!target) throw new Error("Form template not found.");

  await db.update(formTemplates).set({ status: "archived", updatedAt: new Date() }).where(and(eq(formTemplates.templateKey, target.templateKey), eq(formTemplates.status, "active")));

  await db.update(formTemplates).set({
    status: "active",
    approvedById: user.id,
    activatedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(formTemplates.id, target.id));

  const [activated] = await db.select().from(formTemplates).where(eq(formTemplates.id, target.id)).limit(1);

  await recordAudit({
    entityType: "form_template",
    entityId: activated!.id,
    action: "activated",
    performedById: user.id,
    performedByRole: actorRole,
    details: { templateKey: target.templateKey, version: target.version, displayName: target.displayName },
  });

  return activated!;
}

export async function restoreFormTemplateVersion(
  templateId: number,
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const recordAudit = options?.recordAudit ?? writeAuditEvent;
  const actorRole = normalizeProcurementRole(user.role);
  if (actorRole !== "admin") {
    throw new Error("Only an Administrator can restore previous form template versions.");
  }

  const [target] = await db.select().from(formTemplates).where(eq(formTemplates.id, templateId)).limit(1);
  if (!target) throw new Error("Form template version not found.");

  await db.update(formTemplates).set({ status: "archived", updatedAt: new Date() }).where(and(eq(formTemplates.templateKey, target.templateKey), eq(formTemplates.status, "active")));

  await db.update(formTemplates).set({
    status: "active",
    approvedById: user.id,
    activatedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(formTemplates.id, target.id));

  const [restored] = await db.select().from(formTemplates).where(eq(formTemplates.id, target.id)).limit(1);

  await recordAudit({
    entityType: "form_template",
    entityId: restored!.id,
    action: "version_restored",
    performedById: user.id,
    performedByRole: actorRole,
    details: { templateKey: target.templateKey, version: target.version },
  });

  return restored!;
}

const OPERATIONAL_AUDIT_ENTITY_TYPES = new Set([
  "purchase_request",
  "pre_canvass",
  "pre_canvass_quote",
  "abstract_of_canvass",
  "rfq",
  "supplier",
  "supplier_quotation",
  "quotation_abstract",
  "purchase_order",
  "delivery_receipt",
  "pmr_log",
  "supplier_evaluation",
  "mcdm_recommendation",
  "historical_price",
  "budget_allotment",
  "workflow_correction",
]);

export async function listAuditTrails(
  filters: {
    entityType?: string;
    entityId?: number;
    transactionNumber?: string;
    performedById?: number;
    action?: string;
    fromDate?: Date;
    toDate?: Date;
    limit?: number;
    offset?: number;
  },
  user: User,
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const actorRole = normalizeProcurementRole(user.role);

  const [allAudits, allUsers, allPrs, allPreCanvasses] = await Promise.all([
    db.select().from(auditTrails).orderBy(desc(auditTrails.createdAt)),
    db.select().from(users),
    db.select().from(purchaseRequests),
    db.select().from(preCanvasses),
  ]);

  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const userPrIds = new Set(allPrs.filter((pr) => pr.requestedById === user.id).map((pr) => pr.id));
  const userPreCanvassIds = new Set(allPreCanvasses.filter((pc) => pc.preparedById === user.id).map((pc) => pc.id));

  const filtered = allAudits.filter((audit) => {
    if (actorRole === "admin") {
      // Full access
    } else if (roleCanAct(actorRole, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "administrative_approver", "bac_secretariat", "bac"])) {
      if (!OPERATIONAL_AUDIT_ENTITY_TYPES.has(audit.entityType)) {
        return false;
      }
    } else {
      const isOwnPr = audit.entityType === "purchase_request" && userPrIds.has(audit.entityId);
      const isOwnPreCanvass = audit.entityType === "pre_canvass" && userPreCanvassIds.has(audit.entityId);
      // End-Users may track only events attached to their own submitted
      // procurement package, not unrelated events they may have performed.
      if (actorRole === "end_user" && !isOwnPr && !isOwnPreCanvass) {
        return false;
      }
    }

    if (filters.entityType && audit.entityType !== filters.entityType) return false;
    if (filters.entityId && audit.entityId !== filters.entityId) return false;
    if (filters.performedById && audit.performedById !== filters.performedById) return false;
    if (filters.action && audit.action !== filters.action) return false;
    if (filters.fromDate && audit.createdAt < filters.fromDate) return false;
    if (filters.toDate && audit.createdAt > filters.toDate) return false;

    if (filters.transactionNumber) {
      const q = filters.transactionNumber.toLowerCase();
      const detailsStr = JSON.stringify(audit.details || {}).toLowerCase();
      if (!detailsStr.includes(q)) return false;
    }

    return true;
  });

  const total = filtered.length;
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 100;
  const paged = filtered.slice(offset, offset + limit);

  const items = paged.map((audit) => {
    const actor = userMap.get(audit.performedById);
    return {
      ...audit,
      performerName: actor?.name || `User #${audit.performedById}`,
      performerEmail: actor?.email || null,
      officialRoleLabel: OFFICIAL_ROLE_LABELS[audit.performedByRole as ProcurementRole] ?? audit.performedByRole,
    };
  });

  return { items, total };
}

export async function getHistoricalPriceAnalytics(
  input: { itemDescription: string; unit?: string; evaluatedUnitPrice?: number; fromDate?: Date; toDate?: Date },
  options?: ProcurementWorkflowOptions
) {
  const db = options?.db ?? await requireDb();
  const search = input.itemDescription.trim().toLowerCase();
  const allPrices = await db.select().from(historicalPrices).orderBy(historicalPrices.observedAt);
  const matched = allPrices.filter((hp) => hp.itemDescription.trim().toLowerCase() === search || hp.itemDescription.toLowerCase().includes(search));

  let filtered = matched;
  if (input.fromDate) filtered = filtered.filter((hp) => hp.observedAt >= input.fromDate!);
  if (input.toDate) filtered = filtered.filter((hp) => hp.observedAt <= input.toDate!);

  const points = filtered.map((hp) => ({
    id: hp.id,
    observedAt: hp.observedAt,
    unitPrice: Number(hp.unitPrice),
    unit: hp.unit,
    supplierId: hp.supplierId,
    purchaseOrderId: hp.purchaseOrderId,
  }));

  const numericPrices = points.map((p) => p.unitPrice).sort((a, b) => a - b);
  const count = numericPrices.length;

  let lowestPrice: number | null = null;
  let highestPrice: number | null = null;
  let averagePrice: number | null = null;
  let medianPrice: number | null = null;
  let mostRecentPrice: number | null = null;
  let trendDirection: "increasing" | "stable" | "decreasing" = "stable";
  let trendPercent = 0;

  if (count > 0) {
    lowestPrice = numericPrices[0];
    highestPrice = numericPrices[count - 1];
    averagePrice = numericPrices.reduce((sum, p) => sum + p, 0) / count;
    medianPrice = count % 2 === 1 ? numericPrices[Math.floor(count / 2)] : (numericPrices[count / 2 - 1] + numericPrices[count / 2]) / 2;
    mostRecentPrice = points[points.length - 1].unitPrice;

    if (points.length > 1) {
      const first = points[0].unitPrice;
      const last = points[points.length - 1].unitPrice;
      const diff = last - first;
      trendPercent = Math.round((diff / Math.max(first, 0.01)) * 100);
      if (trendPercent > 3) trendDirection = "increasing";
      else if (trendPercent < -3) trendDirection = "decreasing";
      else trendDirection = "stable";
    }
  }

  const warnings: string[] = [];

  if (input.unit && points.length > 0) {
    const incompatiblePoint = points.find((p) => !areUnitsCompatible(input.unit!, p.unit));
    if (incompatiblePoint) {
      warnings.push(`Unit discrepancy detected: historical prices are based on "${incompatiblePoint.unit}", but current request specifies "${input.unit}". Direct price comparison may be invalid.`);
    }
  }

  if (input.evaluatedUnitPrice && averagePrice !== null && averagePrice > 0) {
    const variance = (input.evaluatedUnitPrice - averagePrice) / averagePrice;
    const variancePct = Math.round(variance * 100);
    if (Math.abs(variancePct) > 25) {
      warnings.push(`Caution: Proposed unit price (${input.evaluatedUnitPrice.toFixed(2)}) deviates significantly (${variancePct > 0 ? "+" : ""}${variancePct}%) from the historical average (${averagePrice.toFixed(2)}).`);
    } else if (Math.abs(variancePct) > 15) {
      warnings.push(`Variance notice: Proposed unit price differs by ${variancePct > 0 ? "+" : ""}${variancePct}% from historical average (${averagePrice.toFixed(2)}).`);
    }
  }

  const decisionSupportDisclaimer = "Historical price analytics are provided as decision support only. Final quotation evaluation and supplier selection must be performed by authorized Procurement personnel in accordance with RA 12009 (NGPA) and BSC procurement guidelines.";

  return {
    itemDescription: input.itemDescription,
    unit: input.unit || (points[0]?.unit ?? "unit"),
    points,
    metrics: {
      count,
      lowestPrice,
      highestPrice,
      averagePrice,
      medianPrice,
      mostRecentPrice,
      trendDirection,
      trendPercent,
    },
    warnings,
    decisionSupportDisclaimer,
  };
}

export async function getPmrStatus(purchaseRequestId: number, options?: ProcurementWorkflowOptions) {
  const db = options?.db ?? await requireDb();
  const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, purchaseRequestId)).limit(1);
  if (!pr) throw new Error("Purchase Request not found.");

  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.purchaseRequestId, pr.id)).orderBy(desc(purchaseOrders.id)).limit(1);
  if (!po) {
    return {
      status: "not_applicable" as const,
      label: "Not Applicable",
      detail: "No Purchase Order has been awarded for this request yet.",
      pmrNumber: null,
      completionDate: null,
    };
  }

  if (po.status === "issued" || po.status === "pending_approval" || po.status === "returned") {
    return {
      status: "pending_delivery" as const,
      label: "Pending Delivery",
      detail: `PO ${po.poNumber} is active and awaiting delivery receipt.`,
      pmrNumber: null,
      completionDate: null,
    };
  }

  const [pmr] = await db.select().from(pmrLogs).where(eq(pmrLogs.purchaseOrderId, po.id)).limit(1);

  if (po.status === "delivered" && !pmr) {
    return {
      status: "delivery_recorded_pmr_pending" as const,
      label: "Delivery Recorded — PMR Pending",
      detail: `Delivery has been logged for PO ${po.poNumber}. PMR log is required before closing.`,
      pmrNumber: null,
      completionDate: null,
    };
  }

  if (pmr) {
    return {
      status: "pmr_logged" as const,
      label: "PMR Logged",
      detail: `Logged under PMR reference ${pmr.pmrNumber}.`,
      pmrNumber: pmr.pmrNumber,
      completionDate: pmr.loggedAt,
    };
  }

  return {
    status: "closed" as const,
    label: "Closed",
    detail: "Procurement package is completed and archived.",
    pmrNumber: null,
    completionDate: po.updatedAt,
  };
}

const END_USER_OFFICE_NAME_MAP: Record<string, string> = {
  OOP: "Office of the President (OOP)",
  OVP: "Office of the Vice President (OVP)",
  OVPAA: "Office of the Vice President for Academic Affairs (OVPAA)",
  OVPA: "Office of the Vice President for Administration (OVPA)",
  ICT: "Information & Communications Technology (ICT) Unit",
  "ICT Unit": "Information & Communications Technology (ICT) Unit",
  GSO: "General Services Office (GSO)",
  DAFS: "Department of Accounting & Financial Services (DAFS)",
  SSC: "Supreme Student Council (SSC)",
  GAD: "Gender and Development (GAD)",
  CBAO: "College of Business and Accountancy (CBAO)",
  "CBAO-IGP": "CBAO - Income Generating Projects",
  TED: "Teacher Education Department (TED)",
  RDET: "Research, Development, Extension & Training (RDET)",
  "RDET-S & T": "RDET - Science & Technology",
  "RDET-Futures Thinking": "RDET - Futures Thinking",
  "RDET-Sustainable Tourism": "RDET - Sustainable Tourism",
  "BSC-RDET": "BSC - RDET",
  HTM: "Hospitality & Tourism Management (HTM)",
  Library: "College Library",
  Registrar: "Office of the College Registrar",
  Planning: "Planning and Development Office",
  Publication: "Student Publication Office",
  Procurement: "Procurement Office",
  Agriculture: "Department of Agriculture",
  "Agri-DOST-PCAARRD": "Agriculture - DOST PCAARRD",
  "DOST-PCAARRD": "DOST - PCAARRD Projects",
  "SSO-Medical": "Student Services - Medical Clinic",
  "Socio-cultural": "Socio-Cultural Affairs Office",
  Legal: "Legal Affairs Office",
  DI: "Department of Instruction (DI)",
  IT: "Information Technology Department (IT)",
};

export type EndUserPerformanceRecord = {
  officeId?: number | null;
  endUser: string;
  prCount: number;
  totalAbc: number;
  totalContract: number;
  savings: number;
  delayedPrs: number;
};

export type EndUserPerformanceResult = {
  kpiSummary: {
    failedCount: number;
    partialDeliveryCount: number;
    cancelledCount: number;
    totalDelayedPrs: number;
    totalSavings: number;
  };
  officePerformance: EndUserPerformanceRecord[];
  totals: {
    prCount: number;
    totalAbc: number;
    totalContract: number;
    savings: number;
    delayedPrs: number;
  };
};

export async function getEndUserPerformanceAnalytics(input?: {
  source?: "all" | "live" | "historical";
  fiscalYear?: number;
}): Promise<EndUserPerformanceResult> {
  const db = await requireDb();
  const source = input?.source ?? "all";
  const fiscalYear = input?.fiscalYear ?? 2025;

  type PrEntry = {
    prNumber: string;
    office: string;
    officeId?: number | null;
    estimatedTotal: number;
    total: number;
    statuses: Set<string>;
    isDelayed: boolean;
    isFailed: boolean;
    isPartial: boolean;
    isCancelled: boolean;
  };

  const prEntries = new Map<string, PrEntry>();

  // 1. Live PRs & POs from current workspace
  if (source === "all" || source === "live") {
    const [officeRows, livePrs, livePos, deliveryRows] = await Promise.all([
      db.select().from(offices),
      db.select().from(purchaseRequests),
      db.select().from(purchaseOrders),
      db.select().from(deliveryReceipts),
    ]);
    const officeById = new Map(officeRows.map((o) => [o.id, o]));
    const poByPrId = new Map(livePos.map((po) => [po.purchaseRequestId, po]));
    const receiptByPoId = new Map(deliveryRows.map((dr) => [dr.purchaseOrderId, dr]));

    for (const pr of livePrs) {
      const office = officeById.get(pr.officeId);
      const rawName = office?.name || office?.code || "Unassigned Office";
      const officeName = END_USER_OFFICE_NAME_MAP[rawName] || rawName;
      const po = poByPrId.get(pr.id);
      const receipt = po ? receiptByPoId.get(po.id) : null;

      const estimatedTotal = Number(pr.totalEstimate || 0);
      const contractTotal = po ? Number(po.totalAmount || 0) : 0;

      const poStatus = po?.status?.toLowerCase() || "";
      const prStatus = pr.status?.toLowerCase() || "";
      const delStatus = receipt?.deliveryStatus?.toLowerCase() || "";

      const isFailed = prStatus === "rejected";
      const isPartial = delStatus === "partial";
      const isCancelled = prStatus === "returned" || poStatus === "cancelled";

      const now = Date.now();
      const isOverduePo = Boolean(
        po?.scheduledDeliveryDate &&
          new Date(po.scheduledDeliveryDate).getTime() < now &&
          poStatus !== "closed" &&
          delStatus !== "complete"
      );
      const isDelayedPr = Boolean(
        prStatus === "returned" ||
          (!po && pr.submittedAt && now - new Date(pr.submittedAt).getTime() > 30 * 86_400_000) ||
          isOverduePo
      );

      const key = `live_${pr.id}_${officeName}`;
      prEntries.set(key, {
        prNumber: pr.prNumber,
        office: officeName,
        officeId: pr.officeId,
        estimatedTotal,
        total: contractTotal,
        statuses: new Set([pr.status, poStatus, delStatus].filter(Boolean)),
        isDelayed: isDelayedPr,
        isFailed,
        isPartial,
        isCancelled,
      });
    }
  }

  // 2. Historical PMR Records
  if (source === "all" || source === "historical") {
    const pmrConditions = fiscalYear ? [eq(pmrHistoricalRecords.fiscalYear, fiscalYear)] : [];
    const pmrRows = await db
      .select({
        office: pmrHistoricalRecords.office,
        endUser: pmrHistoricalRecords.endUser,
        prNumber: pmrHistoricalRecords.prNumber,
        estimatedTotal: pmrHistoricalRecords.estimatedTotal,
        total: pmrHistoricalRecords.total,
        status: pmrHistoricalRecords.status,
        remarks: pmrHistoricalRecords.remarks,
      })
      .from(pmrHistoricalRecords)
      .where(pmrConditions.length ? pmrConditions[0] : undefined);

    for (const row of pmrRows) {
      const rawOffice = (row.office || row.endUser || "Unassigned Office").trim();
      const officeName = END_USER_OFFICE_NAME_MAP[rawOffice] || rawOffice;
      const key = `pmr_${row.prNumber}__${officeName}`;

      if (!prEntries.has(key)) {
        prEntries.set(key, {
          prNumber: row.prNumber,
          office: officeName,
          officeId: null,
          estimatedTotal: 0,
          total: 0,
          statuses: new Set(),
          isDelayed: false,
          isFailed: false,
          isPartial: false,
          isCancelled: false,
        });
      }
      const entry = prEntries.get(key)!;
      entry.estimatedTotal += Number(row.estimatedTotal || 0);
      entry.total += Number(row.total || 0);
      if (row.status) entry.statuses.add(row.status.trim());
      if (row.remarks) entry.statuses.add(row.remarks.trim());

      const s = (row.status || "").toLowerCase();
      const r = (row.remarks || "").toLowerCase();
      if (s.includes("fail") || s.includes("exceeded the budget") || s.includes("no supplier quoted")) {
        entry.isFailed = true;
      }
      if (s.includes("inc. delivery") || s.includes("partial") || r.includes("partial")) {
        entry.isPartial = true;
      }
      if (s.includes("cancel") || s.includes("terminat") || r.includes("cancel")) {
        entry.isCancelled = true;
      }
      if (
        s.includes("delay") ||
        s.includes("late") ||
        s.includes("overdue") ||
        s.includes("inc. delivery") ||
        r.includes("delay") ||
        r.includes("late")
      ) {
        entry.isDelayed = true;
      }
    }
  }

  // 3. Office grouping & Totals
  const officeMap = new Map<string, {
    officeId?: number | null;
    endUser: string;
    prCount: number;
    totalAbc: number;
    totalContract: number;
    savings: number;
    delayedPrs: number;
  }>();

  let failedCount = 0;
  let partialDeliveryCount = 0;
  let cancelledCount = 0;
  let totalDelayedPrs = 0;

  for (const entry of Array.from(prEntries.values())) {
    if (entry.isFailed) failedCount++;
    if (entry.isPartial) partialDeliveryCount++;
    if (entry.isCancelled) cancelledCount++;
    if (entry.isDelayed) totalDelayedPrs++;

    if (!officeMap.has(entry.office)) {
      officeMap.set(entry.office, {
        officeId: entry.officeId ?? null,
        endUser: entry.office,
        prCount: 0,
        totalAbc: 0,
        totalContract: 0,
        savings: 0,
        delayedPrs: 0,
      });
    }
    const o = officeMap.get(entry.office)!;
    o.prCount++;
    o.totalAbc += entry.estimatedTotal;
    o.totalContract += entry.total;
    if (entry.isDelayed) o.delayedPrs++;
  }

  const officePerformance = Array.from(officeMap.values())
    .map((o) => {
      const totalAbc = Math.round(o.totalAbc * 100) / 100;
      const totalContract = Math.round(o.totalContract * 100) / 100;
      const savings = Math.round((totalAbc - totalContract) * 100) / 100;
      return {
        ...o,
        totalAbc,
        totalContract,
        savings,
      };
    })
    .sort((a, b) => b.prCount - a.prCount || b.totalAbc - a.totalAbc);

  const totals = officePerformance.reduce(
    (acc, row) => ({
      prCount: acc.prCount + row.prCount,
      totalAbc: Math.round((acc.totalAbc + row.totalAbc) * 100) / 100,
      totalContract: Math.round((acc.totalContract + row.totalContract) * 100) / 100,
      savings: Math.round((acc.savings + row.savings) * 100) / 100,
      delayedPrs: acc.delayedPrs + row.delayedPrs,
    }),
    { prCount: 0, totalAbc: 0, totalContract: 0, savings: 0, delayedPrs: 0 }
  );

  return {
    kpiSummary: {
      failedCount,
      partialDeliveryCount,
      cancelledCount,
      totalDelayedPrs,
      totalSavings: totals.savings,
    },
    officePerformance,
    totals,
  };
}

