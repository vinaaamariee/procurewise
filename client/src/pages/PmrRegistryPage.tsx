import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSupabaseRealtime } from "@/hooks/useSupabaseRealtime";
import { trpc } from "@/lib/trpc";
import { IntegratedPreCanvassModal } from "@/components/IntegratedPreCanvassModal";
import {
  normalizeProcurementRole,
} from "../../../shared/procurementRules";
import {
  AlertCircle,
  BookOpenCheck,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  LoaderCircle,
  Eye,
  Paperclip,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DataTableToolbar } from "@/components/common/DataTableToolbar";
import { TablePagination } from "@/components/common/TablePagination";

export function PmrRegistryPage() {
  const { user } = useAuth();
  const role = user ? normalizeProcurementRole(user.role) : "end_user";
  const isOfficerOrAdmin = role === "procurement_officer" || role === "admin";
  const isStaffOrOfficer = role === "procurement_staff" || role === "procurement_officer" || role === "admin";

  const [activeTab, setActiveTab] = useState<"pending" | "register">("pending");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 6;
  const [selectedFiscalYear, setSelectedFiscalYear] = useState<number>(new Date().getFullYear());

  // Dialog states
  const [selectedPrId, setSelectedPrId] = useState<number | null>(null);
  const [rccInput, setRccInput] = useState("");
  const [canvassModalPr, setCanvassModalPr] = useState<{ id: number; prNumber: string; purpose: string; totalEstimate: string; officeId?: number; status: string } | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ url: string; title: string; mimeType: string } | null>(null);
  const openDocPreview = (doc: { storageUrl: string; originalFileName: string; mimeType: string } | null | undefined) => {
    if (!doc) return;
    setPreviewDoc({ url: doc.storageUrl, title: doc.originalFileName, mimeType: doc.mimeType });
  };
  const [recordPmrPr, setRecordPmrPr] = useState<{ id: number; prNumber: string; purpose: string; isVerified: boolean } | null>(null);
  const [pmrReferenceInput, setPmrReferenceInput] = useState("");
  const [pmrRemarksInput, setPmrRemarksInput] = useState("");
  const [trackingSlipPr, setTrackingSlipPr] = useState<{ id: number; prNumber: string; trackingToken: string; purpose: string; totalEstimate: string; createdAt: Date | string } | null>(null);
  const pmrRegisterRef = useRef<HTMLDivElement>(null);
  const recentRecordedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeTab !== "register") return;
    (recentRecordedRef.current ?? pmrRegisterRef.current)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [activeTab]);

  const utils = trpc.useUtils();
  const prsQuery = trpc.procurement.purchaseRequests.list.useQuery(undefined, { retry: false });
  const setupQuery = trpc.procurement.setup.details.useQuery(undefined, { retry: false });
  const pmrAuditsQuery = trpc.procurement.audit.list.useQuery({ action: "recorded_to_pmr", limit: 500 }, { retry: false });

  const prDetailQuery = trpc.procurement.purchaseRequests.detail.useQuery(
    { purchaseRequestId: selectedPrId! },
    { enabled: Boolean(selectedPrId), retry: false }
  );

  const pmrListQuery = trpc.procurement.historicalPmr.list.useQuery(
    { fiscalYear: selectedFiscalYear },
    { retry: false }
  );

  const pmrSummaryQuery = trpc.procurement.historicalPmr.summary.useQuery(
    { fiscalYear: selectedFiscalYear },
    { retry: false }
  );

  useSupabaseRealtime({
    recordTypes: ["purchase_request"],
    onRecordChanged: () => {
      void utils.procurement.purchaseRequests.list.invalidate();
      void utils.procurement.audit.list.invalidate({ action: "recorded_to_pmr" });
    },
  });

  const assignRccMutation = trpc.procurement.purchaseRequests.assignRcc.useMutation({
    onSuccess: (data) => {
      toast.success(`Saved RCC "${data.responsibilityCenterCode}" to ${data.prNumber}.`);
      void utils.procurement.purchaseRequests.list.invalidate();
      if (selectedPrId) void utils.procurement.purchaseRequests.detail.invalidate({ purchaseRequestId: selectedPrId });
    },
    onError: (err) => toast.error(err.message),
  });

  useEffect(() => {
    setRccInput(prDetailQuery.data?.purchaseRequest?.responsibilityCenterCode || "");
  }, [prDetailQuery.data?.purchaseRequest?.id, prDetailQuery.data?.purchaseRequest?.responsibilityCenterCode]);

  const verifyMutation = trpc.procurement.purchaseRequests.verifyPackage.useMutation({
    onSuccess: (data) => {
      toast.success(`Purchase Request ${data.prNumber} verified by Procurement Officer.`);
      void utils.procurement.purchaseRequests.list.invalidate();
      if (selectedPrId) void utils.procurement.purchaseRequests.detail.invalidate({ purchaseRequestId: selectedPrId });
    },
    onError: (err) => toast.error(err.message),
  });

  const recordPmrMutation = trpc.procurement.purchaseRequests.recordPmr.useMutation({
    onSuccess: (data) => {
      toast.success(`Purchase Request ${data.prNumber} recorded into PMR registry (${data.pmrReference}).`);
      setRecordPmrPr(null);
      setPmrReferenceInput("");
      setPmrRemarksInput("");
      setActiveTab("register");
      void utils.procurement.purchaseRequests.list.invalidate();
      void utils.procurement.audit.list.invalidate({ action: "recorded_to_pmr" });
      void utils.procurement.historicalPmr.list.invalidate();
      void utils.procurement.historicalPmr.summary.invalidate();
      if (selectedPrId) void utils.procurement.purchaseRequests.detail.invalidate({ purchaseRequestId: selectedPrId });
    },
    onError: (err) => toast.error(err.message),
  });

  const officeMap = new Map((setupQuery.data?.offices ?? []).map((o) => [o.id, o]));
  const recordedPrIds = new Set((pmrAuditsQuery.data?.items ?? []).map((a) => a.entityId).filter(Boolean));
  const prList = prsQuery.data ?? [];

  // Filter PRs for Pending PMR Recording tab
  const allUnrecordedPrs = prList.filter((pr) => !recordedPrIds.has(pr.id) && pr.status !== "pmr_logged" && pr.status !== "closed");
  const alreadyRecorded = prList.filter((pr) => recordedPrIds.has(pr.id) || pr.status === "pmr_logged" || pr.status === "closed");

  const pendingRecording = allUnrecordedPrs.filter((pr) => {
    const isVerified = Boolean(pr.procurementReviewedById) || !["draft", "submitted", "procurement_review"].includes(pr.status);
    if (statusFilter === "verified" && !isVerified) return false;
    if (statusFilter === "officer_pending" && isVerified) return false;

    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    const officeName = officeMap.get(pr.officeId)?.name.toLowerCase() || "";
    const officeCode = officeMap.get(pr.officeId)?.code.toLowerCase() || "";
    const trackingToken = pr.trackingToken?.toLowerCase() || "";
    return (
      pr.prNumber.toLowerCase().includes(q) ||
      pr.purpose.toLowerCase().includes(q) ||
      officeName.includes(q) ||
      officeCode.includes(q) ||
      trackingToken.includes(q)
    );
  });

  const allHistoricalPmr = pmrListQuery.data ?? [];
  const filteredHistoricalPmr = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return allHistoricalPmr.filter((rec) => {
      if (statusFilter !== "ALL" && (rec.status || "Recorded") !== statusFilter) return false;
      if (!q) return true;
      const code = (rec.recordKey || `PMR-${rec.id}`).toLowerCase();
      const title = (rec.item || rec.purpose || rec.prNumber || "").toLowerCase();
      const prRef = (rec.prNumber || "").toLowerCase();
      const office = (rec.office || rec.endUser || "").toLowerCase();
      return code.includes(q) || title.includes(q) || prRef.includes(q) || office.includes(q);
    });
  }, [allHistoricalPmr, searchQuery, statusFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, activeTab, selectedFiscalYear]);

  const totalPendingPages = Math.max(1, Math.ceil(pendingRecording.length / itemsPerPage));
  const paginatedPendingRecording = pendingRecording.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  const totalRegisterPages = Math.max(1, Math.ceil(filteredHistoricalPmr.length / itemsPerPage));
  const paginatedHistoricalPmr = filteredHistoricalPmr.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );
  const recordedPmrEntries = (pmrAuditsQuery.data?.items ?? []).flatMap((audit) => {
    const details = audit.details && typeof audit.details === "object"
      ? audit.details as Record<string, unknown>
      : {};
    const recordedAt = typeof details.recordedAt === "string"
      ? new Date(details.recordedAt)
      : audit.createdAt;
    if (recordedAt.getFullYear() !== selectedFiscalYear) return [];

    const purchaseRequest = prList.find((pr) => pr.id === audit.entityId);
    const pmrReference = typeof details.pmrReference === "string" && details.pmrReference
      ? details.pmrReference
      : `PMR-${recordedAt.getFullYear()}-${String(audit.entityId).padStart(5, "0")}`;
    return [{ audit, details, recordedAt, purchaseRequest, pmrReference }];
  }).sort((left, right) => right.recordedAt.getTime() - left.recordedAt.getTime());

  const formatCurrency = (amount: number | string | null | undefined) => {
    const val = Number(amount || 0);
    return new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(val);
  };

  const copyToClipboard = (text: string, label = "Tracking Token") => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copied to clipboard.`);
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-border/40 pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
            <BookOpenCheck className="h-4 w-4" />
            Procedure 5.2 — Procurement Monitoring
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            PMR Registry &amp; Recording
          </h1>
          <p className="mt-1 text-sm text-muted-foreground max-w-3xl">
            Record verified Purchase Requests into the official Procurement Monitoring Report (PMR).
            Recording is strictly permitted <span className="font-semibold text-foreground">only after</span> the Procurement Officer has received and verified the PR &amp; PPMP.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void utils.procurement.purchaseRequests.list.invalidate();
              void utils.procurement.audit.list.invalidate({ action: "recorded_to_pmr" });
              void utils.procurement.historicalPmr.list.invalidate();
              void utils.procurement.historicalPmr.summary.invalidate();
            }}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-3 border-b border-border">
        <button
          onClick={() => setActiveTab("pending")}
          className={`relative pb-3 text-sm font-medium transition-colors ${
            activeTab === "pending"
              ? "text-rose-700 dark:text-rose-400 font-semibold border-b-2 border-rose-700 dark:border-rose-400 -mb-px"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <span className="flex items-center gap-2">
            <Clock className="h-4 w-4" />
            PR Recording Queue ({pendingRecording.length})
          </span>
        </button>
        <button
          onClick={() => setActiveTab("register")}
          className={`relative pb-3 text-sm font-medium transition-colors ${
            activeTab === "register"
              ? "text-rose-700 dark:text-rose-400 font-semibold border-b-2 border-rose-700 dark:border-rose-400 -mb-px"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <span className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4" />
            Official PMR Register
          </span>
        </button>
      </div>

      {activeTab === "pending" && (
        <div className="space-y-6">
          {/* Quick Metrics Bar */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Pending PMR Recording</span>
                <Clock className="h-4 w-4 text-amber-500" />
              </div>
              <p className="mt-2 text-2xl font-bold text-foreground">{pendingRecording.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">Awaiting PMR registry logging</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Officer Verified</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              </div>
              <p className="mt-2 text-2xl font-bold text-emerald-700 dark:text-emerald-400">
                {pendingRecording.filter((p) => Boolean(p.procurementReviewedById)).length}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Ready for PMR recording</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Awaiting Officer Verification</span>
                <ShieldAlert className="h-4 w-4 text-rose-500" />
              </div>
              <p className="mt-2 text-2xl font-bold text-rose-700 dark:text-rose-400">
                {pendingRecording.filter((p) => !p.procurementReviewedById).length}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Officer must verify PR &amp; PPMP first</p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("register")}
              aria-label={`View ${alreadyRecorded.length} recorded PMR entries`}
              className="w-full rounded-xl border border-border bg-card p-4 text-left shadow-sm transition-colors hover:border-blue-500/50 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Recorded to PMR</span>
                <FileCheck2 className="h-4 w-4 text-blue-500" />
              </div>
              <p className="mt-2 text-2xl font-bold text-foreground">{alreadyRecorded.length}</p>
              <p className="text-xs text-muted-foreground mt-0.5">Active logged records</p>
            </button>
          </div>

          {/* Reusable Excel-Style Search, Filter & Pagination Toolbar */}
          <DataTableToolbar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search by PR number, tracking token, purpose, or requesting office..."
            statusFilter={statusFilter}
            onStatusChange={setStatusFilter}
            statusOptions={[
              { label: `All Unrecorded PRs (${allUnrecordedPrs.length})`, value: "ALL" },
              { label: "Verified by Officer (Ready to Record)", value: "verified" },
              { label: "Awaiting Officer Verification", value: "officer_pending" },
            ]}
            totalCount={allUnrecordedPrs.length}
            filteredCount={pendingRecording.length}
          />

          {/* PR Queue Table */}
          <div className="rounded-xl border border-border bg-card p-4 overflow-hidden shadow-sm">
            {prsQuery.isLoading ? (
              <div className="py-12 text-center text-muted-foreground">
                <LoaderCircle className="mx-auto h-6 w-6 animate-spin" />
                <span className="mt-2 block text-sm">Loading purchase requests...</span>
              </div>
            ) : pendingRecording.length === 0 ? (
              <div className="my-6 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                <p className="text-lg font-bold text-slate-900 dark:text-white">
                  No matching records found
                </p>
                <p className="mt-1 text-base text-slate-600 dark:text-slate-400">
                  We couldn't find any entries matching "{searchQuery}". Try checking for typos or resetting your filters.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setStatusFilter("ALL");
                  }}
                  className="mt-4 min-h-12 rounded-xl bg-[#881337] px-6 py-3 text-base font-bold text-white hover:bg-[#6b0f2b]"
                >
                  Clear Filters & Show All Records
                </button>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-base">
                    <thead className="border-b-2 border-border bg-muted/40 text-sm uppercase text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3.5 font-semibold">PR Number &amp; Purpose</th>
                        <th className="px-4 py-3.5 font-semibold">Requesting Office</th>
                        <th className="px-4 py-3.5 font-semibold">Approved Budget (ABC)</th>
                        <th className="px-4 py-3.5 font-semibold">Officer Verification</th>
                        <th className="px-4 py-3.5 font-semibold">PMR Status</th>
                        <th className="px-4 py-3.5 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {paginatedPendingRecording.map((pr) => {
                        const isVerified = Boolean(pr.procurementReviewedById) || !["draft", "submitted", "procurement_review"].includes(pr.status);
                        const office = officeMap.get(pr.officeId);

                        return (
                          <tr key={pr.id} className="hover:bg-muted/20 transition-colors">
                            <td className="px-4 py-3.5">
                              <div className="font-semibold text-rose-700 dark:text-rose-400 font-mono">
                                {pr.prNumber}
                              </div>
                              <div className="text-sm text-muted-foreground line-clamp-1 mt-0.5">
                                {pr.purpose}
                              </div>
                            </td>
                            <td className="px-4 py-3.5 text-sm text-muted-foreground">
                              {office ? `${office.code} - ${office.name}` : `Office #${pr.officeId}`}
                            </td>
                            <td className="px-4 py-3.5 font-medium text-foreground">
                              {formatCurrency(pr.totalEstimate)}
                            </td>
                            <td className="px-4 py-3.5">
                              {isVerified ? (
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-sm font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
                                  <CheckCircle2 className="h-4 w-4" />
                                  Verified by Officer
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-sm font-semibold text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">
                                  <Clock className="h-4 w-4" />
                                  Officer Pending
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3.5">
                              <span className="inline-flex items-center rounded-md bg-muted px-2.5 py-1 text-sm font-medium text-muted-foreground">
                                Unrecorded
                              </span>
                            </td>
                            <td className="px-4 py-3.5 text-right">
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <Button
                                  variant="outline"
                                  className="min-h-12 px-4 text-base font-bold"
                                  onClick={() => setSelectedPrId(pr.id)}
                                >
                                  View PR &amp; PPMP
                                </Button>

                                <Button
                                  variant="outline"
                                  className="min-h-12 px-4 text-base font-bold gap-1.5"
                                  onClick={() =>
                                    setTrackingSlipPr({
                                      id: pr.id,
                                      prNumber: pr.prNumber,
                                      trackingToken: pr.trackingToken,
                                      purpose: pr.purpose,
                                      totalEstimate: pr.totalEstimate,
                                      createdAt: pr.createdAt,
                                    })
                                  }
                                >
                                  <QrCode className="h-4 w-4" />
                                  Tracking Slip
                                </Button>

                                {isStaffOrOfficer && (
                                  <Button
                                    disabled={!isVerified}
                                    onClick={() =>
                                      setRecordPmrPr({
                                        id: pr.id,
                                        prNumber: pr.prNumber,
                                        purpose: pr.purpose,
                                        isVerified,
                                      })
                                    }
                                    className={`min-h-12 px-4 text-base font-bold ${
                                      isVerified
                                        ? "bg-[#881337] hover:bg-[#6b0f2b] text-white"
                                        : "bg-muted text-muted-foreground cursor-not-allowed"
                                    }`}
                                    title={!isVerified ? "Officer verification required before recording to PMR" : "Record PR to PMR"}
                                  >
                                    Record to PMR
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <TablePagination
                  currentPage={currentPage}
                  totalPages={totalPendingPages}
                  onPageChange={setCurrentPage}
                />
              </>
            )}
          </div>
        </div>
      )}

      {activeTab === "register" && (
        <div ref={pmrRegisterRef} id="official-pmr-register" className="scroll-mt-4 space-y-6">
          {/* Summary KPIs */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Total PMR Transactions</span>
              <p className="mt-2 text-2xl font-bold text-foreground">
                {pmrSummaryQuery.data?.records ?? 0}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">FY {selectedFiscalYear}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Total Approved Budget (ABC)</span>
              <p className="mt-2 text-2xl font-bold text-foreground">
                {formatCurrency(pmrSummaryQuery.data?.estimatedTotal ?? 0)}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Programmed allocation</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Total Contract Cost</span>
              <p className="mt-2 text-2xl font-bold text-emerald-700 dark:text-emerald-400">
                {formatCurrency(pmrSummaryQuery.data?.actualTotal ?? 0)}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Awarded procurements</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <span className="text-xs font-medium text-muted-foreground">Total Savings</span>
              <p className="mt-2 text-2xl font-bold text-rose-700 dark:text-rose-400">
                {formatCurrency(
                  Math.max(0, (pmrSummaryQuery.data?.estimatedTotal ?? 0) - (pmrSummaryQuery.data?.actualTotal ?? 0))
                )}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Fiscal efficiency</p>
            </div>
          </div>

          {recordedPmrEntries.length > 0 && (
            <div ref={recentRecordedRef} className="scroll-mt-4 overflow-hidden rounded-xl border border-border bg-card shadow-sm">
              <div className="border-b border-border p-4">
                <h3 className="font-semibold text-foreground">Recently Recorded Purchase Requests</h3>
                <p className="text-xs text-muted-foreground">
                  PMR entries created from the recording queue for FY {selectedFiscalYear}.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-semibold">PMR Reference</th>
                      <th className="px-4 py-3 font-semibold">Purchase Request</th>
                      <th className="px-4 py-3 font-semibold">Requesting Office</th>
                      <th className="px-4 py-3 font-semibold">ABC</th>
                      <th className="px-4 py-3 font-semibold">Recorded</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {recordedPmrEntries.map((entry) => (
                      <tr key={entry.audit.id} className="hover:bg-muted/20">
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-rose-700 dark:text-rose-400">
                          {entry.pmrReference}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-foreground">{entry.purchaseRequest?.prNumber ?? String(entry.details.prNumber ?? `PR #${entry.audit.entityId}`)}</div>
                          <div className="max-w-md text-xs text-muted-foreground">{entry.purchaseRequest?.purpose ?? "Purchase Request"}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {entry.purchaseRequest ? officeMap.get(entry.purchaseRequest.officeId)?.name ?? "—" : "—"}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium text-foreground">
                          {formatCurrency(entry.purchaseRequest?.totalEstimate)}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {entry.recordedAt.toLocaleDateString("en-PH")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Historical Register Table */}
          <div className="rounded-xl border border-border bg-card p-4 overflow-hidden shadow-sm">
            <div className="pb-4 border-b border-border flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-base font-bold text-foreground">Official PMR Transactions</h3>
                <p className="text-sm text-muted-foreground">
                  Official Procurement Monitoring Report registry entries compliant with GPPB Form standards.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Label className="text-sm font-semibold text-muted-foreground">Fiscal Year:</Label>
                <select
                  value={selectedFiscalYear}
                  onChange={(e) => setSelectedFiscalYear(Number(e.target.value))}
                  className="min-h-12 rounded-xl border-2 border-slate-300 bg-background px-4 text-base font-medium text-foreground focus:border-[#881337] focus:outline-none dark:border-slate-700"
                >
                  {[2026, 2025, 2024, 2023].map((yr) => (
                    <option key={yr} value={yr}>
                      FY {yr}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <DataTableToolbar
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="Search by PMR code, project title, PR reference, or office..."
              statusFilter={statusFilter}
              onStatusChange={setStatusFilter}
              statusOptions={[
                { label: `All PMR Entries (${allHistoricalPmr.length})`, value: "ALL" },
                { label: "Recorded", value: "Recorded" },
                { label: "Completed", value: "Completed" },
              ]}
              totalCount={allHistoricalPmr.length}
              filteredCount={filteredHistoricalPmr.length}
            />

            {pmrListQuery.isLoading ? (
              <div className="py-12 text-center text-muted-foreground">
                <LoaderCircle className="mx-auto h-6 w-6 animate-spin" />
                <span className="mt-2 block text-sm">Loading PMR records...</span>
              </div>
            ) : filteredHistoricalPmr.length === 0 ? (
              <div className="my-6 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                <p className="text-lg font-bold text-slate-900 dark:text-white">
                  No matching records found
                </p>
                <p className="mt-1 text-base text-slate-600 dark:text-slate-400">
                  We couldn't find any entries matching "{searchQuery}". Try checking for typos or resetting your filters.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setStatusFilter("ALL");
                  }}
                  className="mt-4 min-h-12 rounded-xl bg-[#881337] px-6 py-3 text-base font-bold text-white hover:bg-[#6b0f2b]"
                >
                  Clear Filters & Show All Records
                </button>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-base">
                    <thead className="border-b-2 border-border bg-muted/40 text-sm uppercase text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3.5 font-semibold">PMR Code</th>
                        <th className="px-4 py-3.5 font-semibold">Project Title / PR Reference</th>
                        <th className="px-4 py-3.5 font-semibold">End-User / Office</th>
                        <th className="px-4 py-3.5 font-semibold">Mode of Procurement</th>
                        <th className="px-4 py-3.5 font-semibold">Total ABC</th>
                        <th className="px-4 py-3.5 font-semibold">Contract Cost</th>
                        <th className="px-4 py-3.5 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {paginatedHistoricalPmr.map((rec) => (
                        <tr key={rec.id} className="hover:bg-muted/20 transition-colors">
                          <td className="px-4 py-3.5 font-mono text-base font-semibold text-rose-700 dark:text-rose-400">
                            {rec.recordKey || `PMR-${rec.id}`}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="font-medium text-foreground text-base">{rec.item || rec.purpose || rec.prNumber}</div>
                            {rec.prNumber && (
                              <div className="text-sm font-mono text-muted-foreground mt-0.5">
                                Ref: {rec.prNumber}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-sm text-muted-foreground">
                            {rec.office || rec.endUser || "—"}
                          </td>
                          <td className="px-4 py-3.5 text-sm text-muted-foreground">
                            {rec.modality || "Small Value Procurement (Sec. 53.9)"}
                          </td>
                          <td className="px-4 py-3.5 font-medium text-base text-foreground">
                            {formatCurrency(rec.estimatedTotal)}
                          </td>
                          <td className="px-4 py-3.5 font-medium text-base text-emerald-700 dark:text-emerald-400">
                            {formatCurrency(rec.total)}
                          </td>
                          <td className="px-4 py-3.5">
                            <span className="inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-sm font-medium text-slate-700 dark:text-slate-300">
                              {rec.status || "Recorded"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <TablePagination
                  currentPage={currentPage}
                  totalPages={totalRegisterPages}
                  onPageChange={setCurrentPage}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* View PR & PPMP Detail Dialog */}
      <Dialog open={Boolean(selectedPrId)} onOpenChange={(open) => !open && setSelectedPrId(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
              <FileText className="h-5 w-5" />
              Purchase Request &amp; PPMP Package Details
            </DialogTitle>
            <DialogDescription>
              Inspect the verified documents, procurement tracking tokens, and line items.
            </DialogDescription>
          </DialogHeader>

          {prDetailQuery.isLoading ? (
            <div className="py-12 text-center text-muted-foreground">
              <LoaderCircle className="mx-auto h-6 w-6 animate-spin" />
              <span className="mt-2 block text-xs">Loading package details...</span>
            </div>
          ) : prDetailQuery.data ? (
            <div className="space-y-5 text-sm">
              {/* Status & Verification Alert */}
              {Boolean(prDetailQuery.data.purchaseRequest.procurementReviewedById) ? (
                <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-semibold text-xs">Procurement Officer Verified</h4>
                    <p className="text-xs text-emerald-800 dark:text-emerald-300 mt-0.5">
                      This PR and linked PPMP have been received and verified by the Procurement Officer.
                      Procurement Staff may proceed with PMR recording and RFQ canvass preparation.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-semibold text-xs">Procurement Officer Verification Required</h4>
                    <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
                      Recording PR to PMR is strictly forbidden until the Procurement Officer reviews and verifies this PR &amp; PPMP package.
                    </p>
                  </div>
                </div>
              )}

              {/* PR Info Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 rounded-lg border border-border bg-muted/20 p-3 text-xs">
                <div>
                  <span className="text-muted-foreground block font-medium">PR Number</span>
                  <span className="font-semibold font-mono text-foreground text-sm">
                    {prDetailQuery.data.purchaseRequest.prNumber}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block font-medium">Approved Budget (ABC)</span>
                  <span className="font-semibold text-foreground text-sm">
                    {formatCurrency(prDetailQuery.data.purchaseRequest.totalEstimate)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block font-medium">Linked PPMP Entry</span>
                  <span className="font-semibold text-foreground">
                    {prDetailQuery.data.purchaseRequest.ppmpEntryId
                      ? `PPMP #${prDetailQuery.data.purchaseRequest.ppmpEntryId}`
                      : "Unlinked / Direct"}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block font-medium">Fund Cluster</span>
                  <span className="text-foreground">
                    {prDetailQuery.data.purchaseRequest.fundCluster || "01101101 (Regular Agency Fund)"}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block font-medium">Status</span>
                  <span className="text-foreground font-semibold">
                    {prDetailQuery.data.purchaseRequest.status.replaceAll("_", " ").toUpperCase()}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block font-medium">Officer Review</span>
                  <span className="text-foreground font-mono">
                    {prDetailQuery.data.purchaseRequest.procurementReviewedById ? "Verified" : "Pending"}
                  </span>
                </div>
              </div>

              {/* Purpose */}
              <div>
                <Label className="text-xs font-semibold text-muted-foreground uppercase">Purpose</Label>
                <p className="mt-1 rounded-md border border-border bg-card p-2.5 text-xs text-foreground">
                  {prDetailQuery.data.purchaseRequest.purpose}
                </p>
              </div>

              {/* Line Items */}
              <div>
                <Label className="text-xs font-semibold text-muted-foreground uppercase">
                  Line Items ({prDetailQuery.data.items?.length || 0})
                </Label>
                <div className="mt-1.5 rounded-md border border-border overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                      <tr>
                        <th className="p-2 font-semibold">Item &amp; Specification</th>
                        <th className="p-2 font-semibold text-right">Qty</th>
                        <th className="p-2 font-semibold text-right">Est. Unit Cost</th>
                        <th className="p-2 font-semibold text-right">Total Est. Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {(prDetailQuery.data.items || []).map((item: any, idx: number) => (
                        <tr key={idx}>
                          <td className="p-2">
                            <span className="font-medium text-foreground">{item.description}</span>
                            {item.specification && (
                              <span className="block text-[11px] text-muted-foreground">{item.specification}</span>
                            )}
                          </td>
                          <td className="p-2 text-right">
                            {item.quantity} {item.unit}
                          </td>
                          <td className="p-2 text-right">{formatCurrency(item.estimatedUnitCost)}</td>
                          <td className="p-2 text-right font-medium">
                            {formatCurrency(Number(item.quantity) * Number(item.estimatedUnitCost))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* End-User Uploaded Attachments & Transparency Panel */}
              <div className="rounded-lg border border-border bg-card p-3.5 space-y-3">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <div className="flex items-center gap-1.5">
                    <Paperclip className="h-4 w-4 text-[#881337] dark:text-rose-400" />
                    <span className="text-xs font-bold text-foreground">
                      End-User Uploaded Attachments &amp; Transparency
                    </span>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    RA 12009 &amp; Due Diligence Records
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {/* Market Scoping Card */}
                  <div className="rounded-md border border-border bg-muted/20 p-2.5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-foreground">Market Scoping</span>
                        {prDetailQuery.data.marketScopingDoc ? (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900">
                            Attached
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-900">
                            Not Attached
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-1">
                        Mandatory under RA 12009 Article II.
                      </p>
                      {prDetailQuery.data.marketScopingDoc && (
                        <p className="text-[11px] font-medium text-foreground mt-1.5 truncate">
                          {prDetailQuery.data.marketScopingDoc.originalFileName}
                        </p>
                      )}
                    </div>
                    {prDetailQuery.data.marketScopingDoc ? (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <Button size="sm" variant="outline" className="h-7 flex-1 text-[11px]" onClick={() => openDocPreview(prDetailQuery.data.marketScopingDoc)}>
                          <Eye className="mr-1 h-3 w-3" /> Preview
                        </Button>
                        <a
                          href={prDetailQuery.data.marketScopingDoc.storageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          download
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#881337] hover:underline dark:text-rose-400"
                          title={`Open Market Scoping: ${prDetailQuery.data.marketScopingDoc.originalFileName}`}
                        >
                          <ExternalLink className="h-3 w-3" /> Open File
                        </a>
                      </div>
                    ) : (
                      <p className="text-[10px] text-muted-foreground italic mt-2">No file uploaded</p>
                    )}
                  </div>

                  {/* PPMP Document Card */}
                  <div className="rounded-md border border-border bg-muted/20 p-2.5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-foreground">PPMP Document</span>
                        {prDetailQuery.data.uploadedPpmpDoc ? (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900">
                            Attached
                          </span>
                        ) : prDetailQuery.data.purchaseRequest.ppmpEntryId ? (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400 border border-blue-200 dark:border-blue-900">
                            Linked Entry
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                            Unlinked
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-1">
                        Approved Department PPMP.
                      </p>
                      {prDetailQuery.data.uploadedPpmpDoc && (
                        <p className="text-[11px] font-medium text-foreground mt-1.5 truncate">
                          {prDetailQuery.data.uploadedPpmpDoc.originalFileName}
                        </p>
                      )}
                    </div>
                    {prDetailQuery.data.uploadedPpmpDoc ? (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <Button size="sm" variant="outline" className="h-7 flex-1 text-[11px]" onClick={() => openDocPreview(prDetailQuery.data.uploadedPpmpDoc)}>
                          <Eye className="mr-1 h-3 w-3" /> Preview
                        </Button>
                        <a
                          href={prDetailQuery.data.uploadedPpmpDoc.storageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          download
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#881337] hover:underline dark:text-rose-400"
                          title={`Open PPMP: ${prDetailQuery.data.uploadedPpmpDoc.originalFileName}`}
                        >
                          <ExternalLink className="h-3 w-3" /> Open File
                        </a>
                      </div>
                    ) : (
                      <p className="text-[10px] text-muted-foreground italic mt-2">
                        {prDetailQuery.data.purchaseRequest.ppmpEntryId ? "Refer to linked PPMP schedule" : "No file uploaded"}
                      </p>
                    )}
                  </div>

                  {/* Pre-Canvass AOQ Card */}
                  <div className="rounded-md border border-border bg-muted/20 p-2.5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-foreground">Pre-Canvass / AOQ</span>
                        {prDetailQuery.data.preCanvassDoc ? (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900">
                            Attached
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                            Optional
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-1">
                        Preliminary Abstract / Quotations.
                      </p>
                      {prDetailQuery.data.preCanvassDoc && (
                        <p className="text-[11px] font-medium text-foreground mt-1.5 truncate">
                          {prDetailQuery.data.preCanvassDoc.originalFileName}
                        </p>
                      )}
                    </div>
                    {prDetailQuery.data.preCanvassDoc ? (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <Button size="sm" variant="outline" className="h-7 flex-1 text-[11px]" onClick={() => openDocPreview(prDetailQuery.data.preCanvassDoc)}>
                          <Eye className="mr-1 h-3 w-3" /> Preview
                        </Button>
                        <a
                          href={prDetailQuery.data.preCanvassDoc.storageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          download
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#881337] hover:underline dark:text-rose-400"
                          title={`Open Pre-Canvass AOQ: ${prDetailQuery.data.preCanvassDoc.originalFileName}`}
                        >
                          <ExternalLink className="h-3 w-3" /> Open File
                        </a>
                      </div>
                    ) : (
                      <p className="text-[10px] text-muted-foreground italic mt-2">No file uploaded</p>
                    )}
                  </div>
                </div>

                {/* Preliminary Supplier Quotes if available */}
                {prDetailQuery.data.preCanvassQuotes && prDetailQuery.data.preCanvassQuotes.length > 0 && (
                  <div className="rounded-md border border-border bg-muted/10 p-2.5">
                    <span className="text-[11px] font-semibold text-foreground block mb-1.5">
                      Preliminary Supplier Quotations ({prDetailQuery.data.preCanvassQuotes.length})
                    </span>
                    <div className="space-y-1">
                      {prDetailQuery.data.preCanvassQuotes.map((quote: any) => (
                        <div key={quote.id} className="flex items-center justify-between text-xs py-1 px-2 rounded bg-card border border-border">
                          <span className="font-medium">{quote.supplierName || `Supplier #${quote.supplierId}`}</span>
                          <span className="font-semibold text-foreground">{formatCurrency(quote.totalPrice)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Other Documents */}
                {prDetailQuery.data.documents && prDetailQuery.data.documents.length > 0 && (
                  <div className="pt-1">
                    <span className="text-[11px] font-semibold text-muted-foreground block mb-1">
                      Additional Supporting Attachments ({prDetailQuery.data.documents.length})
                    </span>
                    <div className="space-y-1">
                      {prDetailQuery.data.documents.map((doc: any) => (
                        <div key={doc.id} className="flex items-center justify-between text-xs py-1 px-2 rounded border border-border bg-card">
                          <span className="truncate max-w-[260px] font-medium text-foreground">
                            {doc.originalFileName}
                          </span>
                          <a
                            href={doc.storageUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            download
                            className="inline-flex items-center gap-1 text-[11px] text-[#881337] dark:text-rose-400 hover:underline"
                          >
                            <Download className="h-3 w-3" /> Download
                          </a>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Responsibility Center Code (RCC) Assignment */}
              {isStaffOrOfficer && (
                <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="staff-rcc-input" className="text-xs font-semibold text-foreground">
                      Responsibility Center Code (RCC)
                    </Label>
                    <span
                      className={
                        prDetailQuery.data.purchaseRequest.responsibilityCenterCode
                          ? "rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                          : "rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                      }
                    >
                      {prDetailQuery.data.purchaseRequest.responsibilityCenterCode ? "Assigned" : "Unassigned"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="staff-rcc-input"
                      value={rccInput}
                      onChange={(e) => setRccInput(e.target.value)}
                      placeholder="e.g., 10-001-02 or OVPAA-101"
                      className="h-8 flex-1 min-w-[180px] text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={assignRccMutation.isPending || !rccInput.trim()}
                      onClick={() =>
                        assignRccMutation.mutate({
                          purchaseRequestId: prDetailQuery.data.purchaseRequest.id,
                          responsibilityCenterCode: rccInput.trim(),
                        })
                      }
                      className="h-8 bg-[#881337] hover:bg-[#70102e] text-white text-xs"
                    >
                      {assignRccMutation.isPending && <LoaderCircle className="mr-1.5 h-3 w-3 animate-spin" />}
                      Save RCC
                    </Button>
                  </div>
                </div>
              )}

              {/* Procurement Tracking Slip Snippet */}
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                    <QrCode className="h-4 w-4 text-rose-600" />
                    Official Procurement Tracking Token
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      copyToClipboard(prDetailQuery.data.purchaseRequest.trackingToken, "Tracking Token")
                    }
                  >
                    <Copy className="h-3 w-3" />
                    Copy Token
                  </Button>
                </div>
                <p className="mt-1 font-mono text-xs text-muted-foreground break-all bg-muted/40 p-1.5 rounded">
                  {prDetailQuery.data.purchaseRequest.trackingToken}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Unable to load details.</p>
          )}

          <DialogFooter className="flex flex-row items-center justify-between sm:justify-between pt-3 border-t border-border">
            <Button variant="outline" size="sm" onClick={() => setSelectedPrId(null)}>
              Close
            </Button>
            <div className="flex items-center gap-2">
              {isOfficerOrAdmin && prDetailQuery.data && !prDetailQuery.data.purchaseRequest.procurementReviewedById && (
                <Button
                  size="sm"
                  disabled={verifyMutation.isPending}
                  onClick={() => verifyMutation.mutate({ purchaseRequestId: prDetailQuery.data.purchaseRequest.id })}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white gap-1.5 disabled:opacity-50"
                >
                  {verifyMutation.isPending && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Verify PR &amp; PPMP
                </Button>
              )}

              {isStaffOrOfficer && prDetailQuery.data && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const pr = prDetailQuery.data.purchaseRequest;
                      setCanvassModalPr({
                        id: pr.id,
                        prNumber: pr.prNumber,
                        purpose: pr.purpose,
                        totalEstimate: pr.totalEstimate,
                        officeId: pr.officeId,
                        status: pr.status,
                      });
                    }}
                    className="border-[#881337]/40 text-[#881337] hover:bg-[#881337]/10 dark:text-rose-300"
                  >
                    Supplier Canvass
                  </Button>
                  <Button
                    size="sm"
                    disabled={!prDetailQuery.data.purchaseRequest.procurementReviewedById}
                    onClick={() => {
                      const pr = prDetailQuery.data.purchaseRequest;
                      setSelectedPrId(null);
                      setRecordPmrPr({
                        id: pr.id,
                        prNumber: pr.prNumber,
                        purpose: pr.purpose,
                        isVerified: Boolean(pr.procurementReviewedById),
                      });
                    }}
                    className="bg-rose-700 hover:bg-rose-800 text-white"
                  >
                    Record to PMR
                  </Button>
                </>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Record to PMR Dialog */}
      <Dialog open={Boolean(recordPmrPr)} onOpenChange={(open) => !open && setRecordPmrPr(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
              <BookOpenCheck className="h-5 w-5" />
              Record PR to PMR (Procedure 5.2)
            </DialogTitle>
            <DialogDescription>
              Assign the official PMR reference number to record this verified PR into the institutional PMR registry.
            </DialogDescription>
          </DialogHeader>

          {recordPmrPr && (
            <div className="space-y-4 text-sm">
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                <span className="text-xs text-muted-foreground block font-medium">Purchase Request</span>
                <span className="font-semibold font-mono text-foreground">{recordPmrPr.prNumber}</span>
                <p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">{recordPmrPr.purpose}</p>
              </div>

              <div>
                <Label htmlFor="pmr-ref" className="text-xs font-semibold">
                  PMR Reference Number
                </Label>
                <Input
                  id="pmr-ref"
                  placeholder={`PMR-${new Date().getFullYear()}-${recordPmrPr.id.toString().padStart(4, "0")}`}
                  value={pmrReferenceInput}
                  onChange={(e) => setPmrReferenceInput(e.target.value)}
                  className="mt-1 font-mono text-sm"
                />
                <span className="text-[11px] text-muted-foreground mt-1 block">
                  Leave blank to automatically generate standard institutional code.
                </span>
              </div>

              <div>
                <Label htmlFor="pmr-remarks" className="text-xs font-semibold">
                  Registry Remarks (Optional)
                </Label>
                <Textarea
                  id="pmr-remarks"
                  placeholder="e.g., Recorded into PMR FY2026 Batch 1 after Officer verification."
                  value={pmrRemarksInput}
                  onChange={(e) => setPmrRemarksInput(e.target.value)}
                  className="mt-1 text-xs"
                  rows={3}
                />
              </div>
            </div>
          )}

          <DialogFooter className="pt-2">
            <Button variant="outline" size="sm" onClick={() => setRecordPmrPr(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={recordPmrMutation.isPending || !recordPmrPr?.isVerified}
              onClick={() => {
                if (!recordPmrPr) return;
                recordPmrMutation.mutate({
                  purchaseRequestId: recordPmrPr.id,
                  pmrReferenceNumber: pmrReferenceInput.trim() || undefined,
                  remarks: pmrRemarksInput.trim() || undefined,
                });
              }}
              className="bg-rose-700 hover:bg-rose-800 text-white gap-1.5"
            >
              {recordPmrMutation.isPending && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              Confirm PMR Entry
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Procurement Tracking Slip Dialog */}
      <Dialog open={Boolean(trackingSlipPr)} onOpenChange={(open) => !open && setTrackingSlipPr(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
              <QrCode className="h-5 w-5" />
              Official Procurement Tracking Slip
            </DialogTitle>
            <DialogDescription>
              New Government Procurement Act (RA 12009) official routing &amp; tracking slip.
            </DialogDescription>
          </DialogHeader>

          {trackingSlipPr && (
            <div className="space-y-4">
              <div className="rounded-xl border-2 border-dashed border-rose-300 dark:border-rose-900 bg-rose-50/50 dark:bg-rose-950/20 p-5 text-center">
                <div className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                  Republic of the Philippines
                </div>
                <div className="text-sm font-bold text-foreground mt-0.5">
                  Procurement Tracking Slip
                </div>
                <div className="text-xs text-muted-foreground mt-1 font-mono">
                  {trackingSlipPr.prNumber}
                </div>

                <div className="my-4 flex justify-center">
                  <div className="rounded-lg bg-white p-3 shadow-inner border border-slate-200">
                    {/* Always black-on-white (even in dark mode) so phone cameras can read it; marginSize keeps the quiet zone when printed. */}
                    <QRCodeSVG
                      value={`${window.location.origin}/track?token=${encodeURIComponent(trackingSlipPr.trackingToken)}`}
                      size={128}
                      level="M"
                      marginSize={2}
                      bgColor="#ffffff"
                      fgColor="#000000"
                      role="img"
                      aria-label={`QR code: scan to check the progress of ${trackingSlipPr.prNumber}`}
                    />
                  </div>
                </div>

                <div className="rounded-md bg-background/80 border border-border p-2.5">
                  <span className="text-[11px] text-muted-foreground block font-medium">Tracking Token</span>
                  <span className="font-mono text-xs font-bold text-foreground break-all select-all">
                    {trackingSlipPr.trackingToken}
                  </span>
                </div>
              </div>

              <div className="text-xs text-muted-foreground space-y-1 bg-muted/30 p-3 rounded-lg">
                <div className="flex justify-between">
                  <span className="font-medium">Total Amount:</span>
                  <span className="font-semibold text-foreground">{formatCurrency(trackingSlipPr.totalEstimate)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-medium">Purpose:</span>
                  <span className="text-foreground line-clamp-1">{trackingSlipPr.purpose}</span>
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="flex flex-row items-center justify-between sm:justify-between pt-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => {
                if (trackingSlipPr) {
                  copyToClipboard(
                    `${window.location.origin}/track?token=${trackingSlipPr.trackingToken}`,
                    "Public tracking link"
                  );
                }
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Copy Track URL
            </Button>
            <Button
              size="sm"
              className="bg-rose-700 hover:bg-rose-800 text-white gap-1.5"
              onClick={() => {
                if (trackingSlipPr) copyToClipboard(trackingSlipPr.trackingToken, "Tracking Token");
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              Copy Token
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Document In-App Preview Dialog */}
      {previewDoc && (
        <Dialog open={Boolean(previewDoc)} onOpenChange={(open) => !open && setPreviewDoc(null)}>
          <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-4 sm:p-6">
            <DialogHeader className="flex flex-row items-center justify-between space-y-0 border-b border-slate-200 pb-3 dark:border-slate-800">
              <div className="space-y-0.5 pr-4">
                <DialogTitle className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate max-w-lg">
                  {previewDoc.title}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-500">
                  {previewDoc.mimeType || "Attachment"} · Procurement Transparency Preview
                </DialogDescription>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                >
                  <a href={previewDoc.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                    Open in New Tab
                  </a>
                </Button>
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
                >
                  <a
                    href={`${previewDoc.url}${previewDoc.url.includes("?") ? "&" : "?"}download=1`}
                    target="_blank"
                    rel="noopener noreferrer"
                    download
                  >
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                    Download Original
                  </a>
                </Button>
              </div>
            </DialogHeader>

            <div className="my-2 flex-1 overflow-auto rounded-md bg-slate-50 p-2 dark:bg-slate-950/60 min-h-[360px] flex items-center justify-center">
              {previewDoc.mimeType?.includes("pdf") || previewDoc.url.toLowerCase().endsWith(".pdf") ? (
                <iframe
                  src={previewDoc.url}
                  className="w-full h-[62vh] rounded border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                  title={previewDoc.title}
                />
              ) : previewDoc.mimeType?.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/i.test(previewDoc.url) ? (
                <div className="flex max-h-[62vh] w-full items-center justify-center overflow-auto p-2">
                  <img
                    src={previewDoc.url}
                    alt={previewDoc.title}
                    className="max-h-[58vh] max-w-full rounded object-contain shadow-sm"
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center p-8 text-center bg-white dark:bg-slate-900 rounded-lg border border-dashed border-slate-300 dark:border-slate-800 max-w-md my-auto">
                  <div className="rounded-full bg-emerald-50 p-3 dark:bg-emerald-950/50 text-emerald-600 mb-3">
                    <FileSpreadsheet className="h-8 w-8" />
                  </div>
                  <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">{previewDoc.title}</h4>
                  <p className="text-xs text-slate-500 mt-1 mb-4">
                    In-browser inline rendering is not supported for this format ({previewDoc.mimeType || "document/spreadsheet"}). Click below to download or view with your local application.
                  </p>
                  <Button asChild size="sm" className="bg-[#881337] hover:bg-[#70102e] text-white text-xs">
                    <a href={previewDoc.url} target="_blank" rel="noopener noreferrer" download>
                      <Download className="mr-1.5 h-3.5 w-3.5" /> Download / Open Document
                    </a>
                  </Button>
                </div>
              )}
            </div>

            <DialogFooter className="border-t border-slate-200 pt-3 dark:border-slate-800 flex items-center justify-between sm:justify-between">
              <span className="text-[11px] text-slate-400">
                ProcureWise Document Viewer · End-User Transparency
              </span>
              <Button size="sm" variant="outline" onClick={() => setPreviewDoc(null)} className="text-xs">
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {/* Supplier Canvass Modal (Procurement Staff) */}
      {canvassModalPr && (
        <IntegratedPreCanvassModal
          open={Boolean(canvassModalPr)}
          mode="officer_review"
          onOpenChange={(open) => {
            if (!open) {
              setCanvassModalPr(null);
              if (selectedPrId) void utils.procurement.purchaseRequests.detail.invalidate({ purchaseRequestId: selectedPrId });
              void utils.procurement.dashboard.invalidate();
            }
          }}
          purchaseRequest={canvassModalPr}
          onCompleted={() => {
            if (selectedPrId) void utils.procurement.purchaseRequests.detail.invalidate({ purchaseRequestId: selectedPrId });
            void utils.procurement.dashboard.invalidate();
          }}
        />
      )}
    </div>
  );
}
