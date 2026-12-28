import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { systemRouter } from "./_core/systemRouter";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { acknowledgeBacTransmittal, addPreCanvassQuote, addSupplierQuotation, advancePurchaseRequest, approveQuotationAbstract, archiveTestRecordPackage, cleanupArchivedTestRecordPackage, createAbstractOfCanvass, createAppPpmpEntry, createBacTransmittal, createBudgetAllotment, createLetterOfNotice, createMcdmRecommendation, createObjectOfExpenditure, createOffice, createPreCanvass, createProcurementCatalogItem, createProcurementDocument, createPurchaseOrder, createPurchaseOrderFromPreCanvass, createPurchaseRequest, createPurchaseRequestSignatory, createQuotationAbstract, createRfqFromPreCanvass, createRfqFromPurchaseRequest, createSupplier, createSupplierEvaluation, createSupplierEvaluationForm, createSupplierTag, decideAbstractOfCanvass, deletePreCanvassQuote, deleteProcurementDocument, directLetterOfApprovalToPo, endorseBacResolution, forwardRfqToBacForAoq, getBestValuePolicy, getBestValuePolicyHistory, getBudgetUtilization, getProcurementCatalogItem, getProcurementDashboard, getProcurementForecast, getPublicPurchaseRequestTracking, getPurchaseRequestDetail, getSupplierTagData, getWorkspaceSetup, importPreCanvassQuotesToRfq, listAdminTestRecordPackages, listBacTransmittals, listDeliveryMonitoring, listEligibleSupplierEvaluationOrders, listLettersOfNotice, listOfficerPrVerifications, listOfficerPurchaseOrders, listPendingSupplierEvaluationApprovals, listPhilgepsPostings, listProcurementCatalogCodeFamilies, listProcurementCatalogFavorites, listProcurementCatalogItems, listProcurementCatalogSavedItems, listPurchaseRequestSignatories, listPurchaseRequests, listRfqDistributions, listSupplierEvaluations, listSupplierEvaluationsForEndUser, listUserProfiles, listWorkflowNotifications, logPmr, markWorkflowNotificationRead, notifyRoles, recordDelivery, recordHistoricalPrice, recordInspectionMilestone, recordItemDelivery, recordPhilgepsPosting, recordPreCanvassResubmission, recordPurchaseRequestToPmr, recordRfqQuotationOpening, releasePurchaseOrder, requestAbstractCorrection, requestPreCanvassCorrection, requestPurchaseOrderCorrection, replaceProcurementCatalogSavedItems, resubmitAbstract, resubmitPurchaseOrder, returnPurchaseRequestForRevision, saveBestValuePolicy, sendBacResolutionToProcStaff, serveLetterOfNotice, setProcurementCatalogFavorite, clearProcurementCatalogSavedItems, setSupplierTags, signPurchaseOrderContract, signSupplierEvaluation, submitPreCanvass, transmitRfqToBac, updateProcurementSettings, updatePurchaseRequestRcc, updateRfqDistribution, updateSupplierEvaluation, updateUserProcurementRole, updateUserOffice, updateMyOffice, verifyPurchaseRequestPackage } from "./db";
import { activateFormTemplate, assignPurchaseRequestOfficer, assignRfqNumber, getActiveFormTemplate, getEndUserPerformanceAnalytics, getHistoricalPriceAnalytics, getHistoricalPmrSummary, getPmrStatus, getPurchaseRequestHistory, getSystemEmailSettings, listAuditTrails, listFormTemplates, listHistoricalPmrRecords, rejectPreCanvass, rejectPurchaseRequest, rejectRfq, restoreFormTemplateVersion, resubmitPurchaseRequest, returnPurchaseRequestForCorrection, saveFormTemplateDraft, updateSystemEmailSettings } from "./db";
import { getSupabaseRealtimePublicConfig, publishProcurementRealtimeUpdate } from "./supabaseRealtime";
import { confirmUnconfirmedUser, registerEndUser, resetPasswordDirect } from "./supabaseAuth";
import { sendTestWorkflowEmail } from "./services/emailService";
import { collabDocsRouter } from "./collabDocsRouter";
import { notificationsRouter } from "./routers/notifications";
import { getNextPrStatus, normalizeProcurementRole, roleCanAct, type ProcurementRole, type PersistedUserRole } from "../shared/procurementRules";
import { BEST_VALUE_CRITERION_KEYS } from "../shared/bestValuePolicy";
import { INSTITUTIONAL_OFFICES } from "../shared/institutionalOffices";
import {
  createMasterExcelWorkbook,
  generateResilientHtmlPreview,
  getSampleFormData,
  injectDataIntoExcelTemplate,
  parseExcelTemplate,
  SUPPORTED_FORM_TEMPLATES,
  type FormTemplateKey,
} from "./excelTemplateEngine";
import { approveLetterOfNotice } from "./db";

function assertRole(userRole: string, permittedRoles: string[]) {
  const norm = normalizeProcurementRole(userRole as PersistedUserRole);
  const decisionRoles = ["administrative_approver", "bac", "bac_secretariat"];
  const allowsDecisionAccess = decisionRoles.includes(norm) && decisionRoles.some((role) => permittedRoles.includes(role));
  if (
    userRole === "admin" ||
    norm === "admin" ||
    permittedRoles.includes(userRole) ||
    permittedRoles.includes(norm) ||
    allowsDecisionAccess
  ) {
    return;
  }
  throw new TRPCError({ code: "FORBIDDEN", message: "This procurement action is not permitted for your assigned role." });
}

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(({ ctx }) => {
      if (!ctx.user && ctx.authDiagnostic && ctx.authDiagnostic.code !== "MISSING_SESSION") {
        throw new TRPCError({
          code: ctx.authDiagnostic.code === "TOKEN_REJECTED" ? "UNAUTHORIZED" : "INTERNAL_SERVER_ERROR",
          message: `[${ctx.authDiagnostic.code}] ${ctx.authDiagnostic.message}`,
        });
      }
      return ctx.user;
    }),
    logout: publicProcedure.mutation(() => ({ success: true } as const)),
    register: publicProcedure
      .input(
        z.object({
          email: z.string().email(),
          password: z.string().min(6),
          fullName: z.string().min(2),
          officeName: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => registerEndUser(input)),
    confirmUnconfirmedUser: publicProcedure
      .input(z.object({ email: z.string().email(), password: z.string().min(6).optional() }))
      .mutation(async ({ input }) => confirmUnconfirmedUser(input.email, input.password)),
    resetPasswordDirect: publicProcedure
      .input(z.object({ email: z.string().email(), password: z.string().min(6) }))
      .mutation(async ({ input }) => resetPasswordDirect(input.email, input.password)),
    updateMyOffice: protectedProcedure.input(z.object({ officeName: z.string().max(180) })).mutation(({ ctx, input }) => updateMyOffice(input.officeName, ctx.user)),
  }),
  // Real-time collaborative documents (Tiptap + Yjs) with version history
  collabDocs: collabDocsRouter,
  // Real-time user notifications (Supabase Realtime + Sonner toasts)
  notifications: notificationsRouter,
  procurement: router({
    dashboard: protectedProcedure.query(({ ctx }) => getProcurementDashboard(ctx.user)),
    analytics: router({
      endUserPerformance: protectedProcedure
        .input(
          z
            .object({
              source: z.enum(["all", "live", "historical"]).optional(),
              fiscalYear: z.number().int().optional(),
            })
            .optional()
        )
        .query(({ ctx, input }) => {
          // Available to all authenticated roles for institutional transparency
          return getEndUserPerformanceAnalytics(input);
        }),
    }),
    realtime: router({
      config: protectedProcedure.query(() => getSupabaseRealtimePublicConfig()),
    }),
    setup: router({
      details: protectedProcedure.query(() => getWorkspaceSetup()),
      budgetUtilization: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "admin"]); return getBudgetUtilization(); }),
      createOffice: protectedProcedure.input(z.object({ code: z.string().min(2).max(32), name: z.string().min(3).max(160) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return createOffice(input, ctx.user); }),
      createObjectOfExpenditure: protectedProcedure.input(z.object({ code: z.string().min(2).max(32), name: z.string().min(3).max(180) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return createObjectOfExpenditure(input, ctx.user); }),
      createBudgetAllotment: protectedProcedure.input(z.object({ officeId: z.number().int().positive(), objectOfExpenditureId: z.number().int().positive(), fiscalYear: z.number().int().min(2020).max(2100), allottedAmount: z.number().positive() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "admin"]); return createBudgetAllotment(input, ctx.user); }),
      createSupplier: protectedProcedure.input(z.object({ supplierCode: z.string().min(2).max(40), companyName: z.string().min(3).max(180), tin: z.string().max(80).optional(), contactPerson: z.string().max(140).optional(), email: z.string().email().optional().or(z.literal("")), phone: z.string().max(80).optional(), address: z.string().optional(), offerings: z.string().optional(), philgepsRegistrationNumber: z.string().max(120).optional(), philgepsRegistrationDate: z.coerce.date().optional(), philgepsExpirationDate: z.coerce.date().optional(), accreditationStatus: z.enum(["pending", "accredited", "suspended"]) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return createSupplier(input, ctx.user); }),
      createAppPpmpEntry: protectedProcedure.input(z.object({ fiscalYear: z.number().int().min(2020).max(2100), officeId: z.number().int().positive(), objectOfExpenditureId: z.number().int().positive(), catalogItemId: z.number().int().positive().optional(), description: z.string().min(3), plannedAmount: z.number().positive(), papCode: z.string().max(80).optional(), projectTitle: z.string().max(220).optional(), modeOfProcurement: z.string().max(120).optional(), fundSource: z.string().max(160).optional(), procurementSchedule: z.string().max(1000).optional(), remarks: z.string().max(1000).optional() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["end_user", "admin"]); return createAppPpmpEntry(input, ctx.user); }),
      createPurchaseRequestSignatory: protectedProcedure.input(z.object({ fullName: z.string().min(3).max(180), designation: z.string().min(2).max(160), mayRequest: z.boolean(), mayApprove: z.boolean() }).refine((input) => input.mayRequest || input.mayApprove, { message: "Authorize the signatory to request or approve Purchase Requests." })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return createPurchaseRequestSignatory(input, ctx.user); }),
      updateSettings: protectedProcedure.input(z.object({ entityName: z.string().min(3).max(180), authorizedOfficialName: z.string().max(180).optional(), authorizedOfficialDesignation: z.string().max(160).optional(), chiefAccountantName: z.string().max(180).optional(), defaultNoticeSignatory: z.string().max(180).optional(), sessionTimeoutMinutes: z.number().int().min(5).max(240).optional(), enableInAppNotifications: z.boolean().optional(), notificationRefreshSeconds: z.number().int().min(10).max(120).optional(), appearanceTheme: z.enum(["light", "dark", "high_contrast"]).optional(), appearanceFont: z.enum(["public_sans", "system", "serif", "mono", "humanist"]).optional(), appearanceFontScale: z.enum(["90", "100", "110", "120"]).optional(), appearanceDensity: z.enum(["compact", "comfortable", "spacious"]).optional(), appearanceAccent: z.enum(["maroon", "teal", "blue", "forest"]).optional(), appearanceCorners: z.enum(["sharp", "soft", "round"]).optional(), appearanceReducedMotion: z.boolean().optional() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return updateProcurementSettings(input, ctx.user); }),
      offices: publicProcedure.query(async () => {
        try {
          const setup = await getWorkspaceSetup();
          return setup.offices;
        } catch {
          return INSTITUTIONAL_OFFICES.map((o, idx) => ({ id: idx + 1, code: o.code, name: o.name, isActive: 1 }));
        }
      }),
      users: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin", "procurement_officer"]); return listUserProfiles(); }),
      updateUserRole: protectedProcedure.input(z.object({ userId: z.number().int().positive(), role: z.enum(["end_user", "procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "supply_officer", "administrative_approver", "bac_secretariat", "bac", "supplier_contractor", "admin"]) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return updateUserProcurementRole(input.userId, input.role, ctx.user); }),
      updateUserOffice: protectedProcedure.input(z.object({ userId: z.number().int().positive(), officeName: z.string().max(180) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return updateUserOffice(input.userId, input.officeName, ctx.user); }),
      emailStatus: protectedProcedure.query(async () => {
        const config = await getSystemEmailSettings();
        return {
          isConfigured: config.isConfigured,
          provider: config.provider,
          smtpHost: config.smtpHost,
          smtpPort: config.smtpPort,
          smtpUser: config.smtpUser ? `${config.smtpUser.slice(0, 3)}***@***` : "",
          smtpFrom: config.smtpFrom,
          hasResendKey: Boolean(config.resendApiKey),
          hasBrevoKey: Boolean(config.brevoApiKey),
        };
      }),
      saveEmailSettings: protectedProcedure
        .input(
          z.object({
            resendApiKey: z.string().optional(),
            brevoApiKey: z.string().optional(),
            smtpHost: z.string().optional(),
            smtpPort: z.number().int().optional(),
            smtpUser: z.string().optional(),
            smtpPass: z.string().optional(),
            smtpFrom: z.string().optional(),
          })
        )
        .mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]);
          await updateSystemEmailSettings(input);
          return { success: true, message: "Outbound email configuration saved." };
        }),
      sendTestEmail: protectedProcedure
        .input(z.object({ recipientEmail: z.string().email() }))
        .mutation(async ({ input }) => {
          return sendTestWorkflowEmail(input.recipientEmail);
        }),
    }),
    bestValuePolicy: router({
      active: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin", "procurement_officer"]); return getBestValuePolicy(); }),
      history: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin", "procurement_officer"]); return getBestValuePolicyHistory(); }),
      save: protectedProcedure.input(z.object({
        name: z.string().min(3).max(180),
        criteria: z.array(z.object({ criterionKey: z.enum(BEST_VALUE_CRITERION_KEYS), weight: z.number().min(0).max(100) })).length(BEST_VALUE_CRITERION_KEYS.length),
      })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return saveBestValuePolicy(input, ctx.user); }),
    }),
    supplierTags: router({
      list: protectedProcedure.query(() => getSupplierTagData()),
      create: protectedProcedure.input(z.object({ name: z.string().min(2).max(120), description: z.string().max(320).optional() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return createSupplierTag(input, ctx.user); }),
      setForSupplier: protectedProcedure.input(z.object({ supplierId: z.number().int().positive(), tagIds: z.array(z.number().int().positive()).max(30) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return setSupplierTags(input, ctx.user); }),
    }),
    catalog: router({
      list: protectedProcedure.input(z.object({ search: z.string().max(120).optional(), codeFamily: z.string().regex(/^\d{2}$/).optional(), page: z.number().int().positive().optional(), limit: z.number().int().positive().max(100).optional() }).optional()).query(({ input }) => listProcurementCatalogItems(input)),
      get: protectedProcedure.input(z.object({ catalogItemId: z.number().int().positive() })).query(({ input }) => getProcurementCatalogItem(input.catalogItemId)),
      codeFamilies: protectedProcedure.query(() => listProcurementCatalogCodeFamilies()),
      favorites: protectedProcedure.query(({ ctx }) => listProcurementCatalogFavorites(ctx.user)),
      saved: protectedProcedure.query(({ ctx }) => listProcurementCatalogSavedItems(ctx.user)),
      save: protectedProcedure.input(z.object({ items: z.array(z.object({ catalogItemId: z.number().int().positive(), quantity: z.number().positive().max(1000000) })).max(500) })).mutation(({ ctx, input }) => replaceProcurementCatalogSavedItems(input, ctx.user)),
      clearSaved: protectedProcedure.mutation(({ ctx }) => clearProcurementCatalogSavedItems(ctx.user)),
      setFavorite: protectedProcedure.input(z.object({ catalogItemId: z.number().int().positive(), isFavorite: z.boolean() })).mutation(({ ctx, input }) => setProcurementCatalogFavorite(input, ctx.user)),
      create: protectedProcedure.input(z.object({
        description: z.string().min(2, "Item name must be at least 2 characters").max(300),
        technicalSpecifications: z.string().min(5, "Technical specifications must be at least 5 characters").max(2000),
        unit: z.string().min(1, "Unit of measurement is required").max(40),
        referencePrice: z.number().positive("Unit price must be greater than zero"),
        supplierId: z.number().int().positive("A designated supplier must be selected"),
        productCode: z.string().max(80).optional(),
        remarks: z.string().max(1000).optional(),
      })).mutation(({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_officer", "procurement_staff", "admin"]);
        return createProcurementCatalogItem(input, ctx.user);
      }),
    }),
    testRecords: router({
      list: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return listAdminTestRecordPackages(); }),
      archive: protectedProcedure.input(z.object({ ppmpEntryId: z.number().int().positive(), reason: z.string().min(12).max(1000) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return archiveTestRecordPackage(input, ctx.user); }),
      cleanup: protectedProcedure.input(z.object({ ppmpEntryId: z.number().int().positive() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]); return cleanupArchivedTestRecordPackage(input.ppmpEntryId, ctx.user); }),
    }),
    purchaseRequests: router({
      list: protectedProcedure.query(({ ctx }) => listPurchaseRequests(ctx.user)),
      detail: protectedProcedure.input(z.object({ purchaseRequestId: z.number().int().positive() })).query(({ ctx, input }) => getPurchaseRequestDetail(input.purchaseRequestId, ctx.user)),
      signatories: protectedProcedure.query(() => listPurchaseRequestSignatories()),
      create: protectedProcedure.input(z.object({
        purpose: z.string().trim().min(10, "Purpose must be at least 10 characters"),
        category: z.string().max(120).optional(),
        ppmpFileName: z.string().max(255).optional(),
        fundSource: z.string().max(160).optional(),
        fundCluster: z.string().max(80).optional(),
        responsibilityCenterCode: z.string().max(80).optional(),
        requesterDesignation: z.string().max(160).optional(),
        requestedSignatoryId: z.number().int().positive().optional(),
        approvedSignatoryId: z.number().int().positive().optional(),
        ppmpEntryId: z.number().int().positive().optional(),
        officeId: z.number().int().positive("Requesting Department/Office is required"),
        objectOfExpenditureId: z.number().int().positive("Object of Expenditure is required"),
        items: z.array(z.object({
          catalogItemId: z.number().int().positive().optional(),
          stockPropertyNo: z.string().max(80).optional(),
          description: z.string().trim().min(2, "Item description must be at least 2 characters"),
          specification: z.string().optional(),
          quantity: z.number().positive("Quantity must be greater than 0"),
          unit: z.string().trim().min(1, "Unit of measurement is required (e.g. pc, box, set, unit, lot)"),
          estimatedUnitCost: z.number().positive("Estimated unit cost must be greater than ₱0.00")
        })).min(1, "At least one line item is required")
      })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["end_user"]);
        return createPurchaseRequest(input, ctx.user);
      }),
      advance: protectedProcedure.input(z.object({ purchaseRequestId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        const records = await listPurchaseRequests(role === "end_user" ? ctx.user : { ...ctx.user, role: "admin" });
        const pr = records.find((record) => record.id === input.purchaseRequestId);
        if (!pr) throw new TRPCError({ code: "NOT_FOUND", message: "Purchase Request not found." });
        if (role === "end_user" && pr.requestedById !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "End-Users may act only on their own Purchase Requests." });
        const nextStatus = getNextPrStatus(pr.status, role);
        if (!nextStatus) throw new TRPCError({ code: "CONFLICT", message: "The Purchase Request cannot advance at your role or its current workflow stage." });
        return advancePurchaseRequest({ purchaseRequestId: pr.id, nextStatus }, ctx.user);
      }),
      reject: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        reason: z.string().min(10, "Reason must be at least 10 characters.").max(1000),
        remarks: z.string().max(1000).optional(),
      })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_officer", "administrative_approver", "admin"]);
        const result = await rejectPurchaseRequest(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      returnForCorrection: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        reason: z.string().min(10, "Reason must be at least 10 characters.").max(1000),
        remarks: z.string().max(1000).optional(),
      })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_officer", "administrative_approver", "admin"]);
        const result = await returnPurchaseRequestForCorrection(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      resubmit: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        remarks: z.string().max(1000).optional(),
      })).mutation(async ({ ctx, input }) => {
        const result = await resubmitPurchaseRequest(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      assignOfficer: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        officerId: z.number().int().positive(),
      })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_officer", "admin"]);
        const result = await assignPurchaseRequestOfficer(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      assignRcc: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        responsibilityCenterCode: z.string().trim().min(1, "RCC is required").max(80),
      })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_staff", "procurement_officer", "admin"]);
        const result = await updatePurchaseRequestRcc(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      history: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
      })).query(({ ctx, input }) => getPurchaseRequestHistory(input.purchaseRequestId, ctx.user)),
      pmrStatus: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
      })).query(({ input }) => getPmrStatus(input.purchaseRequestId)),
      verifyPackage: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        categorySegregationVerified: z.boolean().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
        const result = await verifyPurchaseRequestPackage(input.purchaseRequestId, ctx.user, { categorySegregationVerified: input.categorySegregationVerified });
        void publishProcurementRealtimeUpdate("purchase_request");
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      returnForRevision: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        reason: z.string().min(5).max(1000),
        remarks: z.string().max(1000).optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
        const result = await returnPurchaseRequestForRevision(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      recordPmr: protectedProcedure.input(z.object({
        purchaseRequestId: z.number().int().positive(),
        pmrReferenceNumber: z.string().max(80).optional(),
        remarks: z.string().max(1000).optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_staff", "admin"]);
        const result = await recordPurchaseRequestToPmr({
          purchaseRequestId: input.purchaseRequestId,
          pmrReference: input.pmrReferenceNumber,
          remarks: input.remarks,
        }, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
    }),
    preCanvasses: router({
      create: protectedProcedure.input(z.object({ purchaseRequestId: z.number().int().positive(), approvedBudget: z.number().positive().optional(), quotationDeadline: z.coerce.date().optional(), deliveryPeriodDays: z.number().int().positive().max(365).optional(), priceEvaluationMode: z.enum(["lot_basis", "per_item"]).optional() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["end_user"]);
        const result = await createPreCanvass(input, ctx.user);
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      addQuote: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive(), supplierId: z.number().int().positive(), totalPrice: z.number().positive(), deliveryDays: z.number().int().nonnegative(), isCompliant: z.boolean(), quotationReference: z.string().max(80).optional(), supplierRepresentative: z.string().max(160).optional(), acknowledgedAt: z.coerce.date().optional(), receivedBy: z.string().max(160).optional(), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["end_user", "procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
        const result = await addPreCanvassQuote(input, ctx.user);
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      deleteQuote: protectedProcedure.input(z.object({ quoteId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["end_user", "procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
        const result = await deletePreCanvassQuote(input.quoteId, ctx.user);
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      submit: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["end_user", "procurement_officer", "procurement_officer_i", "procurement_officer_ii", "procurement_staff", "admin"]);
        const result = await submitPreCanvass(input.preCanvassId, ctx.user);
        await recordPreCanvassResubmission(input.preCanvassId, ctx.user);
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      requestCorrection: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive(), reason: z.string().min(10).max(1000) })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer"]);
        const result = await requestPreCanvassCorrection(input, ctx.user);
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      reject: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive(), reason: z.string().min(10).max(2000), remarks: z.string().max(2000).optional() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "administrative_approver", "admin"]);
        const result = await rejectPreCanvass(input, ctx.user);
        void publishProcurementRealtimeUpdate("pre_canvass");
        return result;
      }),
      returnAbstract: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive(), reason: z.string().min(10).max(1000) })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver"]);
        const result = await requestAbstractCorrection(input, ctx.user);
        void publishProcurementRealtimeUpdate("abstract_of_canvass");
        return result;
      }),
      resubmitAbstract: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer"]);
        const result = await resubmitAbstract(input.preCanvassId, ctx.user);
        void publishProcurementRealtimeUpdate("abstract_of_canvass");
        return result;
      }),
      createAbstract: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_staff", "administrative_approver", "admin", "bac", "bac_secretariat"]);
        const result = await createAbstractOfCanvass(input.preCanvassId, ctx.user);
        await notifyRoles(["administrative_approver"], { kind: "action_required", title: "Official Abstract awaiting BAC/HoPE decision", body: "Procurement Staff/BAC final canvass validation is complete and the official Abstract of Quotations is ready for BAC/HoPE review.", entityType: "pre_canvass", entityId: input.preCanvassId });
        void publishProcurementRealtimeUpdate("pre_canvass");
        void publishProcurementRealtimeUpdate("abstract_of_canvass");
        return result;
      }),
      decideAbstract: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive(), decision: z.enum(["approved", "rejected"]), remarks: z.string().max(1000).optional() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "bac", "bac_secretariat", "admin"]);
        const result = await decideAbstractOfCanvass(input, ctx.user);
        await notifyRoles(["procurement_officer"], { kind: "status_change", title: `Official Abstract ${input.decision}`, body: input.remarks || "BAC/HoPE recorded a decision on the official Abstract of Quotations.", entityType: "pre_canvass", entityId: input.preCanvassId });
        void publishProcurementRealtimeUpdate("pre_canvass");
        void publishProcurementRealtimeUpdate("abstract_of_canvass");
        return result;
      }),
      issuePurchaseOrder: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
        const result = await createPurchaseOrderFromPreCanvass(input.preCanvassId, ctx.user);
        await notifyRoles(["administrative_approver", "admin"], { kind: "action_required", title: `Purchase Order Prepared (${result.poNumber})`, body: "An approved Abstract of Canvass is ready for funds certification and contract signing before release.", entityType: "purchase_order", entityId: result.id });
        void publishProcurementRealtimeUpdate("purchase_order");
        return result;
      }),
      returnPurchaseOrder: protectedProcedure.input(z.object({ purchaseOrderId: z.number().int().positive(), reason: z.string().min(10).max(1000) })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver"]);
        return requestPurchaseOrderCorrection(input, ctx.user);
      }),
      reissuePurchaseOrder: protectedProcedure.input(z.object({ purchaseOrderId: z.number().int().positive() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer"]);
        return resubmitPurchaseOrder(input.purchaseOrderId, ctx.user);
      }),
      calculateMcdm: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "bac", "bac_secretariat", "admin"]);
        return createMcdmRecommendation(input.preCanvassId, ctx.user);
      }),
      createRfqFromMcdm: protectedProcedure.input(z.object({ preCanvassId: z.number().int().positive() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
        return createRfqFromPreCanvass(input.preCanvassId, ctx.user);
      }),
      recordDelivery: protectedProcedure.input(z.object({ purchaseOrderId: z.number().int().positive(), receiptNumber: z.string().min(3).max(40), receivedByName: z.string().max(180).optional(), deliveryStatus: z.enum(["complete", "partial"]).optional(), signatureReference: z.string().max(1000).optional(), remarks: z.string().max(1000).optional() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer"]);
        return recordDelivery(input, ctx.user);
      }),
      logPmr: protectedProcedure.input(z.object({ purchaseOrderId: z.number().int().positive(), pmrNumber: z.string().min(3).max(40), remarks: z.string().max(1000).optional() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
        return logPmr(input, ctx.user);
      }),
    }),
    documents: router({
      attach: protectedProcedure.input(z.object({
        entityType: z.enum(["app_ppmp_entry", "purchase_request", "pre_canvass", "pre_canvass_quote", "abstract_of_canvass", "purchase_order", "delivery_receipt", "pmr_log"]),
        entityId: z.number().int().positive(),
        documentType: z.string().min(2).max(80),
        originalFileName: z.string().min(1).max(255),
        mimeType: z.string().min(3).max(120),
        dataBase64: z.string().min(4).max(14_000_000),
        replaceCategory: z.string().max(80).optional(),
      })).mutation(({ ctx, input }) => createProcurementDocument(input, ctx.user)),
      delete: protectedProcedure.input(z.object({
        documentId: z.number().int().positive(),
      })).mutation(({ ctx, input }) => deleteProcurementDocument(input.documentId, ctx.user)),
    }),
    notifications: router({
      list: protectedProcedure.query(({ ctx }) => listWorkflowNotifications(ctx.user)),
      markRead: protectedProcedure.input(z.object({ notificationId: z.number().int().positive() })).mutation(({ ctx, input }) => markWorkflowNotificationRead(input.notificationId, ctx.user)),
    }),
    rfqs: router({
      createFromPurchaseRequest: protectedProcedure.input(z.object({ purchaseRequestId: z.number().int().positive() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_staff", "admin"]);
        return createRfqFromPurchaseRequest(input.purchaseRequestId, ctx.user);
      }),
      importPreCanvassQuotes: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        overwrite: z.boolean().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), [
          "procurement_staff",
          "procurement_officer",
          "bac",
          "bac_secretariat",
          "admin",
        ]);
        const result = await importPreCanvassQuotesToRfq(input, ctx.user);
        void publishProcurementRealtimeUpdate("rfq");
        return result;
      }),
      addQuotation: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        supplierId: z.number().int().positive(),
        totalPrice: z.number().min(0),
        itemPrices: z.array(z.object({
          itemId: z.number().int().positive(),
          unitPrice: z.number().min(0).optional(),
          totalPrice: z.union([z.number().min(0), z.literal("none")]),
        })).optional(),
        deliveryDays: z.number().int().nonnegative(),
        isCompliant: z.boolean(),
        notes: z.string().optional(),
      })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "bac", "bac_secretariat", "admin"]);
        return addSupplierQuotation(input, ctx.user);
      }),
      generateAbstract: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        openingLocation: z.string().optional(),
        openingDate: z.coerce.date().optional(),
        chairpersonName: z.string().optional(),
        recommendedSupplierId: z.number().int().positive().optional(),
        recommendationReason: z.string().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["bac", "bac_secretariat", "procurement_staff", "administrative_approver", "admin"]);
        const result = await createQuotationAbstract(input, ctx.user);
        void publishProcurementRealtimeUpdate("rfq");
        return result;
      }),
      approveAbstract: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        resolutionNumber: z.string().optional(),
        winningSupplierId: z.number().int().positive().optional(),
        winningSupplierName: z.string().optional(),
        awardedAmount: z.number().positive().optional(),
        remarks: z.string().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "bac", "bac_secretariat", "admin"]);
        const result = await approveQuotationAbstract(input.rfqId, ctx.user, input);
        void publishProcurementRealtimeUpdate("rfq");
        void publishProcurementRealtimeUpdate("purchase_request");
        void publishProcurementRealtimeUpdate("bac_transmittal");
        return result;
      }),
      forwardToBac: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        remarks: z.string().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_staff", "procurement_officer", "bac", "bac_secretariat", "admin"]);
        const result = await forwardRfqToBacForAoq(input, ctx.user);
        void publishProcurementRealtimeUpdate("rfq");
        return result;
      }),
      recordOpening: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        chairpersonName: z.string().optional(),
        openingLocation: z.string().optional(),
        openingDate: z.coerce.date().optional(),
        attendees: z.array(z.string()).optional(),
        remarks: z.string().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["bac", "bac_secretariat", "admin"]);
        const result = await recordRfqQuotationOpening(input, ctx.user);
        void publishProcurementRealtimeUpdate("rfq");
        return result;
      }),
      createPurchaseOrder: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive().optional(),
        purchaseRequestId: z.number().int().positive().optional(),
        supplierId: z.number().int().positive().optional(),
        poNumber: z.string().max(80).optional(),
        placeOfDelivery: z.string().max(220).optional(),
        deliveryTerm: z.string().max(120).optional(),
        paymentTerm: z.string().max(160).optional(),
        modeOfProcurement: z.string().max(120).optional(),
        fundCluster: z.string().max(80).optional(),
        totalAmount: z.number().positive().optional(),
        chiefAccountantName: z.string().max(180).optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
        const result = await createPurchaseOrder(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      signContract: protectedProcedure.input(z.object({
        purchaseOrderId: z.number().int().positive(),
        signatoryRole: z.enum(["budget_officer", "hope"]),
        orsBursNumber: z.string().max(80).optional(),
        fundsAvailable: z.number().positive().optional(),
        chiefAccountantName: z.string().max(180).optional(),
        authorizedOfficialName: z.string().max(180).optional(),
        authorizedOfficialDesignation: z.string().max(160).optional(),
      })).mutation(async ({ ctx, input }) => {
        const result = await signPurchaseOrderContract(input, ctx.user);
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      reject: protectedProcedure.input(z.object({
        rfqId: z.number().int().positive(),
        reason: z.string().min(10, "Reason must be at least 10 characters.").max(1000),
        remarks: z.string().max(1000).optional(),
      })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_officer", "administrative_approver", "admin"]);
        const result = await rejectRfq(input, ctx.user);
        void publishProcurementRealtimeUpdate("rfq");
        void publishProcurementRealtimeUpdate("purchase_request");
        return result;
      }),
      assignNumber: protectedProcedure.input(z.object({
        fiscalYear: z.number().int().min(2020).max(2100).optional(),
        mode: z.enum(["sequential", "urgent_manual"]),
        manualNumber: z.string().optional(),
        urgentReason: z.string().optional(),
        purchaseRequestId: z.number().int().positive().optional(),
        rfqId: z.number().int().positive().optional(),
      })).mutation(async ({ ctx, input }) => {
        const role = normalizeProcurementRole(ctx.user.role);
        assertRole(role, ["procurement_officer", "procurement_staff", "admin"]);
        const result = await assignRfqNumber(input, ctx.user);
        void publishProcurementRealtimeUpdate("rfq");
        return result;
      }),
    }),
    audit: router({
      list: protectedProcedure.input(z.object({
        entityType: z.string().optional(),
        entityId: z.number().int().positive().optional(),
        transactionNumber: z.string().optional(),
        performedById: z.number().int().positive().optional(),
        action: z.string().optional(),
        fromDate: z.coerce.date().optional(),
        toDate: z.coerce.date().optional(),
        limit: z.number().int().positive().max(500).optional(),
        offset: z.number().int().nonnegative().optional(),
      }).optional()).query(({ ctx, input }) => listAuditTrails(input || {}, ctx.user)),
    }),
    templates: router({
      list: protectedProcedure.query(() => listFormTemplates()),
      get: protectedProcedure.input(z.object({ templateKey: z.string() })).query(({ input }) => getActiveFormTemplate(input.templateKey)),
      listSupportedForms: protectedProcedure.query(() => Object.values(SUPPORTED_FORM_TEMPLATES)),
      downloadMasterXlsx: protectedProcedure.input(z.object({ templateKey: z.string() })).mutation(async ({ input }) => {
        const key = input.templateKey as FormTemplateKey;
        const meta = SUPPORTED_FORM_TEMPLATES[key];
        if (!meta) throw new TRPCError({ code: "BAD_REQUEST", message: `Unsupported form template key: ${input.templateKey}` });
        const wb = await createMasterExcelWorkbook(key);
        const buffer = Buffer.from(await wb.xlsx.writeBuffer());
        return {
          fileName: meta.sampleFileName,
          base64: buffer.toString("base64"),
          meta,
        };
      }),
      uploadXlsxTemplate: protectedProcedure.input(z.object({
        templateKey: z.string(),
        displayName: z.string().min(2).max(180),
        fileBase64: z.string(),
        fileName: z.string(),
        activateNow: z.boolean().optional(),
      })).mutation(async ({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]);
        const buffer = Buffer.from(input.fileBase64, "base64");
        const parsed = await parseExcelTemplate(buffer);
        const key = input.templateKey as FormTemplateKey;
        const meta = SUPPORTED_FORM_TEMPLATES[key];

        const configurationJson = {
          templateType: "excel",
          fileName: input.fileName,
          fileBase64: input.fileBase64,
          sheetName: parsed.sheetName,
          rowCount: parsed.rowCount,
          columnCount: parsed.columnCount,
          placeholdersDetected: parsed.placeholdersDetected,
          repeatingItemRowIndex: parsed.repeatingItemRowIndex,
          uploadedByName: ctx.user.name || ctx.user.email,
          updatedAt: new Date().toISOString(),
          // Preserve mandatory workflow fields expected by db.ts validation
          requiredFields: meta ? meta.placeholders.slice(0, 3).map((p) => p.token.replace(/[{}]/g, "")) : [],
        };

        const draft = await saveFormTemplateDraft({
          templateKey: input.templateKey,
          displayName: input.displayName.trim(),
          configurationJson,
        }, ctx.user);

        if (input.activateNow) {
          return activateFormTemplate(draft.id, ctx.user);
        }
        return draft;
      }),
      previewPopulatedTemplate: protectedProcedure.input(z.object({
        templateKey: z.string(),
        templateId: z.number().int().optional(),
        customData: z.record(z.string(), z.unknown()).optional(),
      })).query(async ({ input }) => {
        const key = input.templateKey as FormTemplateKey;
        const meta = SUPPORTED_FORM_TEMPLATES[key];
        if (!meta) throw new TRPCError({ code: "BAD_REQUEST", message: `Unsupported form template key: ${input.templateKey}` });

        let templateBuffer: Buffer;
        let activeRecord: any = null;

        if (input.templateId) {
          try {
            const list = await listFormTemplates();
            const target = list.find((t) => t.id === input.templateId);
            if (target && target.configurationJson && (target.configurationJson as any).fileBase64) {
              templateBuffer = Buffer.from((target.configurationJson as any).fileBase64, "base64");
              activeRecord = target;
            } else {
              const wb = await createMasterExcelWorkbook(key);
              templateBuffer = Buffer.from(await wb.xlsx.writeBuffer());
            }
          } catch {
            const wb = await createMasterExcelWorkbook(key);
            templateBuffer = Buffer.from(await wb.xlsx.writeBuffer());
          }
        } else {
          try {
            const active = await getActiveFormTemplate(key);
            if (active && active.configurationJson && (active.configurationJson as any).fileBase64) {
              templateBuffer = Buffer.from((active.configurationJson as any).fileBase64, "base64");
              activeRecord = active;
            } else {
              const wb = await createMasterExcelWorkbook(key);
              templateBuffer = Buffer.from(await wb.xlsx.writeBuffer());
            }
          } catch {
            const wb = await createMasterExcelWorkbook(key);
            templateBuffer = Buffer.from(await wb.xlsx.writeBuffer());
          }
        }

        const transactionData = input.customData && Object.keys(input.customData).length > 0
          ? input.customData
          : getSampleFormData(key);

        let injected;
        try {
          injected = await injectDataIntoExcelTemplate(templateBuffer, key, transactionData);
        } catch (injectionErr) {
          // If custom uploaded template failed, fallback to master built-in template
          try {
            const masterWb = await createMasterExcelWorkbook(key);
            const masterBuf = Buffer.from(await masterWb.xlsx.writeBuffer());
            injected = await injectDataIntoExcelTemplate(masterBuf, key, transactionData);
          } catch (masterErr) {
            // Absolute resilient fallback: generate standard institutional HTML preview
            const htmlTable = generateResilientHtmlPreview(key, transactionData);
            injected = {
              xlsxBuffer: Buffer.from([]),
              xlsxBase64: "",
              htmlTable,
              sheetName: meta.displayName,
              meta: {
                injectedTokensCount: Object.keys(transactionData).length,
                itemsCount: Array.isArray(transactionData.items) ? transactionData.items.length : 0,
                templateKey: key,
              },
            };
          }
        }

        const { xlsxBuffer: _ignoredBuffer, ...safeInjected } = injected;

        return {
          ...safeInjected,
          metaInfo: meta,
          activeRecord,
          sampleData: transactionData,
        };
      }),
      saveDraft: protectedProcedure.input(z.object({
        templateKey: z.string(),
        displayName: z.string().min(2).max(180),
        configurationJson: z.record(z.string(), z.unknown()),
      })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]);
        return saveFormTemplateDraft(input, ctx.user);
      }),
      activate: protectedProcedure.input(z.object({ templateId: z.number().int().positive() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]);
        return activateFormTemplate(input.templateId, ctx.user);
      }),
      restoreVersion: protectedProcedure.input(z.object({ templateId: z.number().int().positive() })).mutation(({ ctx, input }) => {
        assertRole(normalizeProcurementRole(ctx.user.role), ["admin"]);
        return restoreFormTemplateVersion(input.templateId, ctx.user);
      }),
    }),
    historicalPrices: router({
      analytics: protectedProcedure.input(z.object({
        itemDescription: z.string().min(1),
        unit: z.string().optional(),
        evaluatedUnitPrice: z.number().positive().optional(),
        fromDate: z.coerce.date().optional(),
        toDate: z.coerce.date().optional(),
      })).query(({ input }) => getHistoricalPriceAnalytics(input)),
    }),
    historicalPmr: router({
      summary: protectedProcedure.input(z.object({ fiscalYear: z.number().int().min(2000).max(2100).optional() }).optional()).query(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "administrative_approver", "supplier_contractor", "admin"]); return getHistoricalPmrSummary(input?.fiscalYear ?? 2025); }),
      list: protectedProcedure.input(z.object({ fiscalYear: z.number().int().min(2000).max(2100).optional(), month: z.string().max(24).optional(), office: z.string().max(180).optional(), supplier: z.string().max(240).optional(), status: z.string().max(80).optional(), search: z.string().max(180).optional(), limit: z.number().int().min(1).max(2000).optional() }).optional()).query(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "administrative_approver", "supplier_contractor", "admin"]); return listHistoricalPmrRecords(input); }),
    }),
    officer: router({
      prVerification: router({
        list: protectedProcedure.query(({ ctx }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
          return listOfficerPrVerifications(ctx.user);
        }),
        verify: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive(),
          categorySegregationVerified: z.boolean().optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
          const result = await verifyPurchaseRequestPackage(input.purchaseRequestId, ctx.user, { categorySegregationVerified: input.categorySegregationVerified });
          void publishProcurementRealtimeUpdate("purchase_request");
          void publishProcurementRealtimeUpdate("pre_canvass");
          return result;
        }),
        returnForRevision: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive(),
          reason: z.string().min(5).max(1000),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
          const result = await returnPurchaseRequestForRevision(input, ctx.user);
          void publishProcurementRealtimeUpdate("purchase_request");
          return result;
        }),
      }),
      rfqDistribution: router({
        list: protectedProcedure.query(({ ctx }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          return listRfqDistributions(ctx.user);
        }),
        update: protectedProcedure.input(z.object({
          rfqId: z.number().int().positive(),
          status: z.enum(["distributed", "retrieved"]),
          canvasserName: z.string().max(180).optional(),
          distributionDate: z.coerce.date().optional(),
          retrievalDate: z.coerce.date().optional(),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          const result = await updateRfqDistribution(input, ctx.user);
          void publishProcurementRealtimeUpdate("rfq");
          return result;
        }),
        transmitToBac: protectedProcedure.input(z.object({
          rfqId: z.number().int().positive(),
          toOffice: z.string().max(180).optional(),
          subject: z.string().max(220).optional(),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          const result = await transmitRfqToBac(input, ctx.user);
          void publishProcurementRealtimeUpdate("bac_transmittal");
          return result;
        }),
      }),
      philgeps: router({
        list: protectedProcedure.query(({ ctx }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          return listPhilgepsPostings(ctx.user);
        }),
        record: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive(),
          rfqId: z.number().int().positive().optional(),
          philgepsReferenceNumber: z.string().min(3).max(120),
          postingDate: z.coerce.date(),
          closingDate: z.coerce.date().optional(),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          const result = await recordPhilgepsPosting(input, ctx.user);
          void publishProcurementRealtimeUpdate("purchase_request");
          return result;
        }),
      }),
      notices: router({
        list: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "administrative_approver", "admin"]); return listLettersOfNotice(); }),
        create: protectedProcedure.input(z.object({ noticeType: z.enum(["award", "disqualification", "clarification", "demand", "other"]), purchaseRequestId: z.number().int().positive().optional(), supplierId: z.number().int().positive().optional(), subject: z.string().min(3).max(220), body: z.string().min(10).max(5000), demandDueDate: z.coerce.date().optional(), issueNow: z.boolean().optional() })).mutation(async ({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]); const result = await createLetterOfNotice(input, ctx.user); void publishProcurementRealtimeUpdate("letter_of_notice"); return result; }),
        approve: protectedProcedure.input(z.object({ noticeId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "admin"]);
          const result = await approveLetterOfNotice(input, ctx.user);
          void publishProcurementRealtimeUpdate("letter_of_notice");
          return result;
        }),
        serve: protectedProcedure.input(z.object({
          noticeId: z.number().int().positive(),
          servedAt: z.coerce.date(),
          recipientName: z.string().min(2).max(180),
          deliveryMode: z.enum(["hand_delivery", "courier", "registered_mail", "electronic_mail"]),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
          const result = await serveLetterOfNotice(input, ctx.user);
          void publishProcurementRealtimeUpdate("letter_of_notice");
          return result;
        }),
      }),
      releasing: router({
        list: protectedProcedure.query(({ ctx }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
          return listOfficerPurchaseOrders(ctx.user);
        }),
        release: protectedProcedure.input(z.object({
          purchaseOrderId: z.number().int().positive(),
          releasedAt: z.coerce.date(),
          recipientName: z.string().min(2).max(180),
          releaseMode: z.enum(["in_person_pickup", "courier", "electronic_mail"]),
          acknowledgementReference: z.string().max(120).optional(),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]);
          const result = await releasePurchaseOrder(input, ctx.user);
          void publishProcurementRealtimeUpdate("purchase_order");
          return result;
        }),
      }),
      delivery: router({
        list: protectedProcedure.query(({ ctx }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          return listDeliveryMonitoring(ctx.user);
        }),
        recordItemDelivery: protectedProcedure.input(z.object({
          purchaseOrderId: z.number().int().positive(),
          items: z.array(z.object({
            itemId: z.number().int().positive(),
            deliveredQuantity: z.number().min(0),
            deliveryRemarks: z.string().max(1000).optional(),
          })).min(1),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          const result = await recordItemDelivery(input, ctx.user);
          void publishProcurementRealtimeUpdate("purchase_order");
          return result;
        }),
        recordDelivery: protectedProcedure.input(z.object({
          purchaseOrderId: z.number().int().positive(),
          receiptNumber: z.string().min(3).max(40),
          receivedByName: z.string().max(180).optional(),
          deliveryStatus: z.enum(["complete", "partial"]).optional(),
          signatureReference: z.string().max(1000).optional(),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          const result = await recordDelivery(input, ctx.user);
          void publishProcurementRealtimeUpdate("purchase_order");
          return result;
        }),
        recordInspection: protectedProcedure.input(z.object({
          purchaseOrderId: z.number().int().positive(),
          iarNumber: z.string().min(3).max(80),
          inspectionDate: z.coerce.date(),
          inspectedByName: z.string().min(2).max(180),
          acceptanceStatus: z.enum(["accepted", "rejected", "partial"]),
          remarks: z.string().max(1000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "procurement_staff", "admin"]);
          const result = await recordInspectionMilestone(input, ctx.user);
          void publishProcurementRealtimeUpdate("purchase_order");
          return result;
        }),
      }),
      transmittals: router({
        list: protectedProcedure.query(({ ctx }) => {
          assertRole(ctx.user.role, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "supply_officer", "procurement_staff", "bac", "bac_secretariat", "administrative_approver", "end_user", "admin"]);
          return listBacTransmittals();
        }),
        create: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive().optional(),
          fromOffice: z.string().min(3).max(180),
          toOffice: z.string().min(3).max(180),
          subject: z.string().min(3).max(220),
          remarks: z.string().max(5000).optional(),
          sendNow: z.boolean().optional()
        })).mutation(({ ctx, input }) => {
          assertRole(ctx.user.role, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "supply_officer", "procurement_staff", "bac", "bac_secretariat", "administrative_approver", "end_user", "admin"]);
          return createBacTransmittal(input, ctx.user);
        }),
        endorseResolution: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive().optional(),
          resolutionNumber: z.string().min(3).max(120),
          modeOfProcurement: z.string().min(3).max(120),
          approvedBudget: z.number().positive(),
          evaluationMode: z.enum(["lot_basis", "per_item"]).default("lot_basis"),
          purposeOrItems: z.string().min(3).max(4000),
          endUserName: z.string().max(180).optional(),
          remarks: z.string().max(3000).optional(),
          resolutionType: z.enum(["mode_of_procurement", "award_of_contract"]).optional(),
          winningSupplierId: z.number().int().positive().optional(),
          winningSupplierName: z.string().optional(),
          awardedAmount: z.number().positive().optional(),
          rfqId: z.number().int().positive().optional(),
        })).mutation(({ ctx, input }) => {
          assertRole(ctx.user.role, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "supply_officer", "procurement_staff", "bac", "bac_secretariat", "administrative_approver", "end_user", "admin"]);
          return endorseBacResolution(input, ctx.user);
        }),
        sendToProcStaff: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive().optional(),
          resolutionNumber: z.string().min(3).max(120),
          responsibilityCenterCode: z.string().max(80).optional(),
          purposeOrItems: z.string().min(3).max(4000),
          remarks: z.string().max(3000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(ctx.user.role, ["bac", "bac_secretariat", "administrative_approver", "procurement_officer", "procurement_staff", "admin"]);
          const result = await sendBacResolutionToProcStaff(input, ctx.user);
          void publishProcurementRealtimeUpdate("bac_transmittal");
          return result;
        }),
        acknowledge: protectedProcedure.input(z.object({
          transmittalId: z.number().int().positive(),
          acknowledgedByName: z.string().min(3).max(180)
        })).mutation(({ ctx, input }) => {
          assertRole(ctx.user.role, ["procurement_officer", "procurement_officer_i", "procurement_officer_ii", "supply_officer", "procurement_staff", "bac", "bac_secretariat", "administrative_approver", "end_user", "admin"]);
          return acknowledgeBacTransmittal(input, ctx.user);
        }),
        directLetterToPo: protectedProcedure.input(z.object({
          purchaseRequestId: z.number().int().positive(),
          resolutionNumber: z.string().min(3).max(120),
          supplierId: z.number().int().positive().optional(),
          remarks: z.string().max(3000).optional(),
        })).mutation(async ({ ctx, input }) => {
          assertRole(ctx.user.role, ["administrative_approver", "admin"]);
          const result = await directLetterOfApprovalToPo(input, ctx.user);
          void publishProcurementRealtimeUpdate("bac_transmittal");
          void publishProcurementRealtimeUpdate("purchase_request");
          return result;
        }),
      }),
      supplierEvaluations: router({
        list: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return listSupplierEvaluations(); }),
        mine: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["end_user"]); return listSupplierEvaluationsForEndUser(ctx.user); }),
        eligibleOrders: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["end_user"]); return listEligibleSupplierEvaluationOrders(ctx.user); }),
        pendingApprovals: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "admin"]); return listPendingSupplierEvaluationApprovals(); }),
        signApproval: protectedProcedure.input(z.object({ supplierEvaluationId: z.number().int().positive(), approverDesignation: z.string().min(2).max(180) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["administrative_approver", "admin"]); return signSupplierEvaluation(input, ctx.user); }),
        create: protectedProcedure.input(z.object({ supplierId: z.number().int().positive(), purchaseOrderId: z.number().int().positive().optional(), qualityScore: z.number().int().min(1).max(5), deliveryScore: z.number().int().min(1).max(5), pricingScore: z.number().int().min(1).max(5), complianceScore: z.number().int().min(1).max(5), remarks: z.string().max(3000).optional() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return createSupplierEvaluation(input, ctx.user); }),
        update: protectedProcedure.input(z.object({ evaluationId: z.number().int().positive(), qualityScore: z.number().int().min(1).max(5), deliveryScore: z.number().int().min(1).max(5), pricingScore: z.number().int().min(1).max(5), complianceScore: z.number().int().min(1).max(5), remarks: z.string().max(3000).optional() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return updateSupplierEvaluation(input, ctx.user); }),
        submitEndUserForm: protectedProcedure.input(z.object({ supplierId: z.number().int().positive(), purchaseOrderId: z.number().int().positive(), goodsServicesType: z.string().min(2).max(220), responseScores: z.record(z.string().min(1).max(80), z.number().int().min(1).max(4)), remarks: z.string().max(3000).optional(), respondentName: z.string().min(2).max(180) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["end_user"]); return createSupplierEvaluationForm(input, "end_user", ctx.user); }),
        submitProcurementOfficeForm: protectedProcedure.input(z.object({ supplierId: z.number().int().positive(), purchaseOrderId: z.number().int().positive(), supplierRegistryReference: z.string().max(160).optional(), supplierRegistryRegisteredAt: z.coerce.date().optional(), supplierRegistryExpiresAt: z.coerce.date().optional(), reportedPurchaseRequestNumber: z.string().min(2).max(80).optional(), urgentPurchaseRequestReason: z.string().min(8).max(1000).optional(), responseScores: z.record(z.string().min(1).max(80), z.number().int().min(1).max(4)), remarks: z.string().max(3000).optional(), respondentName: z.string().min(2).max(180) })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer", "admin"]); return createSupplierEvaluationForm(input, "procurement_office", ctx.user); }),
      }),
      forecast: router({
        get: protectedProcedure.query(({ ctx }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer"]); return getProcurementForecast(); }),
        recordHistoricalPrice: protectedProcedure.input(z.object({ itemDescription: z.string().min(2).max(220), unit: z.string().min(1).max(40), unitPrice: z.number().positive(), supplierId: z.number().int().positive().optional(), purchaseOrderId: z.number().int().positive().optional(), observedAt: z.coerce.date().optional() })).mutation(({ ctx, input }) => { assertRole(normalizeProcurementRole(ctx.user.role), ["procurement_officer"]); return recordHistoricalPrice(input, ctx.user); }),
      }),
    }),
    publicTracking: router({ lookup: publicProcedure.input(z.object({ token: z.string().min(16).max(48) })).query(({ input }) => getPublicPurchaseRequestTracking(input.token)) }),
  }),
});

export type AppRouter = typeof appRouter;
