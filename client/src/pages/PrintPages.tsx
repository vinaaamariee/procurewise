import { useState } from "react";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { ArrowLeft, Printer } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { DEFAULT_BSC_BAC_MEMBERS, OfficialBacResolutionCanvas } from "@/components/OfficialBacResolutionCanvas";
import { OfficialPurchaseOrderCanvas } from "@/components/OfficialPurchaseOrderCanvas";
import { OfficialPurchaseRequestCanvas } from "@/components/OfficialPurchaseRequestCanvas";
import { isPrVerifiedForPrinting } from "../../../shared/procurementRules";

const BSC_HEADER_URL = "/header.png";
const BSC_FOOTER_URL = "/footer.png";

function PrintShell({ title, children }: { title: string; children: React.ReactNode }) {
  const [, setLocation] = useLocation();
  return (
    <div className="mx-auto max-w-[900px] print:max-w-none print:m-0 print:p-0">
      <div className="mb-6 flex items-center justify-between print:hidden no-print">
        <Button variant="outline" onClick={() => setLocation("/dashboard")} className="rounded-[4px] border-[#d8d1c4] text-[#1f2933] hover:bg-[#f1f3f5] dark:border-[#46515c] dark:text-[#f1f5f8] dark:hover:bg-[#232c35]">
          <ArrowLeft className="mr-1.5 h-4 w-4" />Back to workspace
        </Button>
        <Button onClick={() => window.print()} className="rounded-[4px] bg-[#7b1e1e] text-white hover:bg-[#641818] dark:bg-[#d65c50] dark:text-white dark:hover:bg-[#eb766a]">
          <Printer className="mr-1.5 h-4 w-4 text-white" />Print
        </Button>
      </div>
      <article className="document-canvas print-document relative border border-[#d8d1c4] bg-white p-8 shadow-sm print:border-0 print:p-0 print:shadow-none">
        <div className="hidden print:block print-bsc-header" aria-hidden="true">
          <img src={BSC_HEADER_URL} alt="Official Institutional Header" className="block w-full" />
        </div>
        <header className="border-b-2 border-[#7b1e1e] pb-5 text-center print:hidden">
          <p className="text-xs font-bold tracking-[0.18em] text-[#9a6d19]">[AGENCY / INSTITUTION NAME]</p>
          <h1 className="mt-2 font-display text-2xl font-semibold text-[#202833]">{title}</h1>
          <p className="mt-1 text-[11px] text-[#65717e]">ProcureWise controlled offline copy</p>
        </header>
        <div className="print-document-content print:px-[18mm] print:pt-[34mm] print:pb-[28mm]">
          {children}
        </div>
        <div className="hidden print:block print-bsc-footer" aria-hidden="true">
          <img src={BSC_FOOTER_URL} alt="Official Institutional Footer" className="block w-full" />
        </div>
      </article>
    </div>
  );
}
function useId(key: string) { return Number(new URLSearchParams(useSearch()).get(key)); }
function Loading() { return <p className="py-16 text-center text-sm text-[#77818d] dark:text-[#aeb9c4]">Loading printable record…</p>; }
function NotFound() { return <p className="py-16 text-center text-sm text-[#77818d] dark:text-[#aeb9c4]">The requested printable record is not available.</p>; }

export function PrintNoticePage() {
  const id = useId("id"); const notices = trpc.procurement.officer.notices.list.useQuery(undefined, { retry: false }); const notice = notices.data?.find((record) => record.id === id);
  return <PrintShell title="LETTER OF NOTICE">{notices.isLoading ? <Loading /> : !notice ? <NotFound /> : <div className="pt-7"><div className="grid gap-4 text-sm sm:grid-cols-2"><p><strong>Notice No.:</strong> {notice.noticeNumber}</p><p><strong>Date:</strong> {new Date(notice.createdAt).toLocaleDateString("en-PH")}</p><p><strong>Type:</strong> {notice.noticeType.replaceAll("_", " ")}</p><p><strong>Status:</strong> {notice.status.toUpperCase()}</p></div><h2 className="mt-8 text-base font-semibold text-[#7b1e1e]">{notice.subject}</h2><p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-[#3f4a57]">{notice.body}</p><div className="mt-16 grid grid-cols-2 gap-12 text-center text-xs text-[#566171]"><div className="border-t border-[#9f998f] pt-2">Prepared / issued by</div><div className="border-t border-[#9f998f] pt-2">Received by</div></div></div>}</PrintShell>;
}

export function PrintTransmittalPage() {
  const id = useId("id"); const transmittals = trpc.procurement.officer.transmittals.list.useQuery(undefined, { retry: false }); const item = transmittals.data?.find((record) => record.id === id);
  return <PrintShell title="BAC TRANSMITTAL">{transmittals.isLoading ? <Loading /> : !item ? <NotFound /> : <div className="pt-7"><div className="grid gap-4 text-sm sm:grid-cols-2"><p><strong>Transmittal No.:</strong> {item.transmittalNumber}</p><p><strong>Date:</strong> {new Date(item.createdAt).toLocaleDateString("en-PH")}</p><p><strong>From:</strong> {item.fromOffice}</p><p><strong>To:</strong> {item.toOffice}</p><p><strong>Status:</strong> {item.status.toUpperCase()}</p><p><strong>Linked PR ID:</strong> {item.purchaseRequestId || "—"}</p></div><h2 className="mt-8 text-base font-semibold text-[#7b1e1e]">{item.subject}</h2><p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-[#3f4a57]">{item.remarks || "No additional routing remarks recorded."}</p><div className="mt-16 grid grid-cols-2 gap-12 text-center text-xs text-[#566171]"><div className="border-t border-[#9f998f] pt-2">Prepared by</div><div className="border-t border-[#9f998f] pt-2">Received / acknowledged by</div></div></div>}</PrintShell>;
}

export function PrintPreCanvassAbstractPage() {
  const preCanvassId = useId("preCanvassId");
  const rfqId = useId("rfqId");
  const dashboard = trpc.procurement.dashboard.useQuery(undefined, { retry: false });
  const setup = trpc.procurement.setup.details.useQuery(undefined, { retry: false });

  if (rfqId) {
    const rfq = dashboard.data?.rfqs.find((record) => record.id === rfqId);
    const abstract = dashboard.data?.quotationAbstracts.find((record) => record.rfqId === rfqId);
    const quotes = dashboard.data?.supplierQuotations.filter((quote) => quote.rfqId === rfqId) ?? [];
    const pr = dashboard.data?.purchaseRequests.find((p) => p.id === rfq?.purchaseRequestId);
    const items = dashboard.data?.purchaseRequestItems.filter((i) => i.purchaseRequestId === pr?.id) ?? [];
    const openingAudit = dashboard.data?.auditEvents.find(
      (a) => a.entityType === "rfq" && a.entityId === rfqId && a.action === "quotations_opened_by_bac_chairperson"
    );
    const openingDetails = openingAudit?.details as any;

    const openingLocation = openingDetails?.openingLocation || "Basco, Batanes";
    const openingDate = openingDetails?.openingDate ? new Date(openingDetails.openingDate) : new Date();
    const defaultCertNo = `AOQ-${new Date().getFullYear()}-${String(rfqId).padStart(4, "0")}`;

    // Sort compliant quotes ascending so lowest compliant bidder appears automatically
    const sortedQuotes = [...quotes].sort((a, b) => {
      if (a.isCompliant !== b.isCompliant) return b.isCompliant - a.isCompliant;
      return Number(a.totalPrice) - Number(b.totalPrice);
    });
    const supplierCols = Array.from({ length: Math.max(5, sortedQuotes.length) }, (_, idx) => sortedQuotes[idx] ?? null);
    const winningQuote = sortedQuotes.find((q) => q.isCompliant === 1) ?? sortedQuotes[0];
    const winningSupplier =
      setup.data?.suppliers.find((s) => s.id === (abstract?.recommendedSupplierId ?? winningQuote?.supplierId)) ?? null;
    const minDisplayRows = Math.max(12, items.length);

    if (dashboard.isLoading) {
      return (
        <PrintShell title="ABSTRACT OF QUOTATIONS">
          <Loading />
        </PrintShell>
      );
    }
    if (!rfq) {
      return (
        <PrintShell title="ABSTRACT OF QUOTATIONS">
          <NotFound />
        </PrintShell>
      );
    }

    return (
      <EditableAnnexFAoqSheet
        key={rfqId}
        entityName={setup.data?.settings?.entityName || "BATANES STATE COLLEGE"}
        openingLocation={openingLocation}
        openingDate={openingDate.toLocaleDateString("en-PH")}
        defaultCertNo={defaultCertNo}
        rcc={pr?.responsibilityCenterCode || ""}
        initialSupplierNames={supplierCols.map((q) => {
          if (!q) return "";
          return setup.data?.suppliers.find((s) => s.id === q.supplierId)?.companyName || `Supplier #${q.supplierId}`;
        })}
        initialRows={Array.from({ length: minDisplayRows }, (_, rowIdx) => {
          const item = items[rowIdx];
          return {
            article: item ? `${item.description}${item.specification ? ` (${item.specification})` : ""}` : "",
            cells: supplierCols.map((q) => {
              if (!q || !item) return "";
              const itemPrices = (q as any).itemPrices as
                | Array<{ itemId: number; totalPrice: number | string }>
                | null
                | undefined;
              const match = itemPrices?.find((ip) => ip.itemId === item.id);
              if (match) {
                if (String(match.totalPrice).toLowerCase() === "none") return "none";
                const n = Number(match.totalPrice);
                return !isNaN(n) && n > 0
                  ? n.toLocaleString("en-PH", { minimumFractionDigits: 2 })
                  : "";
              }
              if (items.length === 1 && rowIdx === 0) {
                return Number(q.totalPrice).toLocaleString("en-PH", { minimumFractionDigits: 2 });
              }
              return q.isCompliant === 0 ? "none" : "";
            }),
          };
        })}
        initialColumnTotals={supplierCols.map((q) =>
          q ? (q.isCompliant === 0 ? "non-compliant" : Number(q.totalPrice).toLocaleString("en-PH", { minimumFractionDigits: 2 })) : "-"
        )}
        initialWinnerName={winningSupplier?.companyName || (winningQuote ? `Supplier #${winningQuote.supplierId}` : "")}
        initialWinnerAmount={winningQuote ? Number(winningQuote.totalPrice).toLocaleString("en-PH", { minimumFractionDigits: 2 }) : ""}
      />
    );
  }

  const abstract = dashboard.data?.abstractsOfCanvass.find((record) => record.preCanvassId === preCanvassId);
  const quotes = dashboard.data?.preCanvassQuotes.filter((quote) => quote.preCanvassId === preCanvassId) ?? [];
  return (
    <PrintShell title="ABSTRACT OF QUOTATION">
      {dashboard.isLoading ? (
        <Loading />
      ) : !abstract ? (
        <NotFound />
      ) : (
        <div className="pt-7">
          <div className="flex items-start justify-between gap-4 border-b border-[#d8d1c4] pb-4 text-[11px] leading-5 text-[#3f4a57]">
            <div>
              <p className="font-bold text-[#7b1e1e]">Annex F</p>
              <p className="mt-2">( x ) Furnishing/delivery of supplies, materials or equipment</p>
              <p>(   ) Furnishing labor, services, etc.</p>
              <p>(   ) Rental or use of transportation facilities, equipment, quarters, rooms, lot or space, etc.</p>
            </div>
            <div className="text-right">
              <p>Bids opened at {abstract.openingLocation}</p>
              <p>{new Date(abstract.openingDate).toLocaleDateString("en-PH")}</p>
              <p className="mt-2">
                To be furnished at the <strong>{setup.data?.settings?.entityName || "[Agency / Institution Name]"}</strong>
              </p>
            </div>
          </div>
          <p className="mt-5 text-center text-xs font-bold text-[#3f4a57]">
            NAME OF ARTICLES OR SERVICES TO BE FURNISHED, RENDERED OR FACILITIES TO BE RENTED
          </p>
          <div className="mt-4 grid gap-3 text-[11px] sm:grid-cols-3">
            <p><strong>Abstract No.:</strong> {abstract.abstractNumber}</p>
            <p><strong>Category:</strong> {abstract.procurementCategory}</p>
            <p><strong>Status:</strong> {abstract.status.toUpperCase()}</p>
          </div>
          <table className="mt-4 w-full border-collapse text-xs">
            <thead>
              <tr className="bg-[#f9f1e0] text-left text-[#7b1e1e]">
                <th className="border border-[#ddd6ca] p-2">Supplier quotation comparison</th>
                <th className="border border-[#ddd6ca] p-2">Total quotation</th>
                <th className="border border-[#ddd6ca] p-2">Delivery</th>
                <th className="border border-[#ddd6ca] p-2">Compliance</th>
              </tr>
            </thead>
            <tbody>
              {quotes.map((quote) => (
                <tr key={quote.id}>
                  <td className="border border-[#ddd6ca] p-2">
                    {setup.data?.suppliers.find((supplier) => supplier.id === quote.supplierId)?.companyName || `Supplier #${quote.supplierId}`}
                  </td>
                  <td className="border border-[#ddd6ca] p-2">
                    ₱{Number(quote.totalPrice).toLocaleString("en-PH", { minimumFractionDigits: 2 })}
                  </td>
                  <td className="border border-[#ddd6ca] p-2">{quote.deliveryDays} day(s)</td>
                  <td className="border border-[#ddd6ca] p-2">{quote.isCompliant ? "Compliant" : "Non-compliant"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <section className="mt-7 border-t border-[#d8d1c4] pt-5">
            <p className="text-xs font-bold text-[#7b1e1e]">CERTIFICATION / RECOMMENDATION</p>
            <p className="mt-3 text-sm leading-7 text-[#3f4a57]">
              Recommended supplier:{" "}
              <strong>
                {setup.data?.suppliers.find((supplier) => supplier.id === abstract.recommendedSupplierId)?.companyName ||
                  `Supplier #${abstract.recommendedSupplierId}`}
              </strong>
            </p>
            <p className="mt-2 text-sm leading-7 text-[#3f4a57]">{abstract.recommendationReason}</p>
          </section>
          <div className="mt-16 grid grid-cols-2 gap-12 text-center text-xs text-[#566171]">
            <div className="border-t border-[#9f998f] pt-2">Prepared by Procurement / BAC</div>
            <div className="border-t border-[#9f998f] pt-2">Recommended / approved by</div>
          </div>
        </div>
      )}
    </PrintShell>
  );
}

function EditableAnnexFAoqSheet({
  entityName: initialEntity,
  openingLocation: initialLocation,
  openingDate: initialDate,
  defaultCertNo,
  rcc,
  initialSupplierNames,
  initialRows,
  initialColumnTotals,
  initialWinnerName,
  initialWinnerAmount,
}: {
  entityName: string;
  openingLocation: string;
  openingDate: string;
  defaultCertNo: string;
  rcc: string;
  initialSupplierNames: string[];
  initialRows: Array<{ article: string; cells: string[] }>;
  initialColumnTotals: string[];
  initialWinnerName: string;
  initialWinnerAmount: string;
}) {
  const [entityName, setEntityName] = useState(initialEntity);
  const [openingLocation, setOpeningLocation] = useState(initialLocation);
  const [openingDate, setOpeningDate] = useState(initialDate);
  const [certNo, setCertNo] = useState(defaultCertNo);
  const [checks, setChecks] = useState({ supplies: true, labor: true, rental: false });
  const [supplierNames, setSupplierNames] = useState(initialSupplierNames);
  const [rows, setRows] = useState(initialRows);
  const [manualTotals, setManualTotals] = useState<string[] | null>(null);
  const [manualWinnerName, setManualWinnerName] = useState<string | null>(null);
  const [manualWinnerAmount, setManualWinnerAmount] = useState<string | null>(null);
  const [signatories, setSignatories] = useState(() =>
    DEFAULT_BSC_BAC_MEMBERS.map((m) => ({ name: m.name, role: m.role }))
  );

  // Compute column totals from edited cell values (or fall back to RFQ totals if cells are blank)
  const hasAnyCellNumeric = rows.some((r) =>
    r.cells.some((c) => {
      const n = Number(c.replace(/[^0-9.-]/g, ""));
      return c.trim() !== "" && !isNaN(n) && n > 0;
    })
  );

  const computedTotals = supplierNames.map((name, colIdx) => {
    if (manualTotals && manualTotals[colIdx] !== undefined) return manualTotals[colIdx];
    if (!name.trim()) return "-";
    if (!hasAnyCellNumeric) return initialColumnTotals[colIdx] ?? "-";

    const colValues = rows.map((r) => (r.cells[colIdx] ?? "").trim());
    if (colValues.some((v) => v.toLowerCase() === "none" || v.toLowerCase() === "non-compliant")) {
      return "non-compliant";
    }
    const sum = colValues.reduce((acc, v) => {
      const n = Number(v.replace(/[^0-9.-]/g, ""));
      return acc + (!isNaN(n) && n > 0 ? n : 0);
    }, 0);
    return sum > 0 ? sum.toLocaleString("en-PH", { minimumFractionDigits: 2 }) : "-";
  });

  // Auto-detect lowest compliant bidder from computedTotals
  let autoWinnerIdx = -1;
  let autoLowestVal = Infinity;
  computedTotals.forEach((tot, idx) => {
    if (!supplierNames[idx]?.trim()) return;
    if (tot.toLowerCase() === "non-compliant" || tot === "-") return;
    const n = Number(tot.replace(/[^0-9.-]/g, ""));
    if (!isNaN(n) && n > 0 && n < autoLowestVal) {
      autoLowestVal = n;
      autoWinnerIdx = idx;
    }
  });

  const displayWinnerAmount =
    manualWinnerAmount ??
    (autoWinnerIdx >= 0 ? computedTotals[autoWinnerIdx] : initialWinnerAmount || "—");
  const displayWinnerName =
    manualWinnerName ??
    (autoWinnerIdx >= 0 ? supplierNames[autoWinnerIdx] : initialWinnerName || "—");

  return (
    <PrintShell title="ABSTRACT OF QUOTATIONS">
      <div className="pt-4 text-black font-[Arial,sans-serif]">
        <div className="mb-2 flex items-center justify-between text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-1.5 print:hidden">
          <span>
            <strong>Editable AOQ Table:</strong> Click any cell, supplier header, total, lowest bidder, or signatory to edit directly before printing.
          </span>
        </div>

        {/* Top Annex F Header */}
        <div className="border-b border-black pb-1 text-xs">
          <span>Annex F</span>
        </div>
        <h2 className="mt-2 text-center text-base font-bold uppercase tracking-wide">
          ABSTRACT OF QUOTATIONS
        </h2>

        {/* Top Metadata Grid */}
        <div className="mt-3 grid grid-cols-12 gap-y-0.5 text-[11px] leading-snug">
          <div className="col-span-7 italic">
            <button
              type="button"
              onClick={() => setChecks((c) => ({ ...c, supplies: !c.supplies }))}
              className="text-left hover:underline"
            >
              ({checks.supplies ? "x" : " "}) Furnishing/delivery of supplies, and materials or equipment
            </button>
          </div>
          <div className="col-span-5 text-center italic">
            Bids opened at{" "}
            <span
              contentEditable
              suppressContentEditableWarning
              onBlur={(e) => setOpeningLocation(e.currentTarget.innerText.trim())}
              className="outline-none hover:bg-amber-50 px-1 rounded"
            >
              {openingLocation}
            </span>
          </div>

          <div className="col-span-7 italic">
            <button
              type="button"
              onClick={() => setChecks((c) => ({ ...c, labor: !c.labor }))}
              className="text-left hover:underline"
            >
              ({checks.labor ? "x" : " "}) Furnishing Labor, services, etc.
            </button>
          </div>
          <div
            contentEditable
            suppressContentEditableWarning
            onBlur={(e) => setOpeningDate(e.currentTarget.innerText.trim())}
            className="col-span-5 text-center border-b border-black mx-8 outline-none hover:bg-amber-50"
          >
            {openingDate}
          </div>

          <div className="col-span-12 italic">
            <button
              type="button"
              onClick={() => setChecks((c) => ({ ...c, rental: !c.rental }))}
              className="text-left hover:underline"
            >
              ({checks.rental ? "x" : " "}) Rental or use of transportation facilities equipment, quarters, rooms, lot or space, etc.
            </button>
          </div>

          <div className="col-span-3 italic pt-1">To be furnished at</div>
          <div
            contentEditable
            suppressContentEditableWarning
            onBlur={(e) => setEntityName(e.currentTarget.innerText.trim())}
            className="col-span-9 font-bold uppercase pt-1 outline-none hover:bg-amber-50 px-1 rounded"
          >
            {entityName}
          </div>
          <div className="col-span-3" />
          <div className="col-span-9 italic text-[10px]">
            (State place or site of Office or project where articles or services be furnished or returned)
          </div>
        </div>

        {/* Main Editable Official Annex F Table */}
        <table className="mt-2 w-full border-collapse border-t-4 border-double border-black text-[11px]">
          <thead>
            <tr>
              <th className="w-[34%] border border-black p-2 text-center font-bold uppercase leading-tight">
                NAME OF ARTICLES OR SERVICES TO BE FURNISHED, RENDERED OR FACILITIES TO BE RENTED
              </th>
              {supplierNames.map((name, idx) => (
                <th key={idx} className="border border-black p-1 text-center font-bold align-middle">
                  <textarea
                    rows={2}
                    value={name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSupplierNames((prev) => prev.map((n, i) => (i === idx ? val : n)));
                    }}
                    placeholder={`Supplier ${idx + 1}`}
                    className="w-full resize-none bg-transparent text-center font-bold text-[11px] leading-tight outline-none focus:bg-amber-50 px-1 py-0.5 print:placeholder:text-transparent"
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => (
              <tr key={rowIdx} className="h-6">
                <td className="border border-black px-1.5 py-0.5 align-middle">
                  <input
                    type="text"
                    value={row.article}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRows((prev) => prev.map((r, i) => (i === rowIdx ? { ...r, article: val } : r)));
                    }}
                    className="w-full bg-transparent text-[11px] outline-none focus:bg-amber-50 px-1"
                  />
                </td>
                {supplierNames.map((_, colIdx) => (
                  <td key={colIdx} className="border border-black px-1.5 py-0.5 align-middle">
                    <input
                      type="text"
                      value={row.cells[colIdx] ?? ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        setManualTotals(null);
                        setRows((prev) =>
                          prev.map((r, i) =>
                            i === rowIdx
                              ? { ...r, cells: r.cells.map((c, j) => (j === colIdx ? val : c)) }
                              : r
                          )
                        );
                      }}
                      className="w-full bg-transparent text-right font-mono text-[11px] outline-none focus:bg-amber-50 px-1"
                    />
                  </td>
                ))}
              </tr>
            ))}

            {/* TOTAL Row */}
            <tr className="border-t-2 border-black font-bold">
              <td className="border border-black p-2 text-center uppercase tracking-wide">
                TOTAL
              </td>
              {computedTotals.map((tot, colIdx) => (
                <td key={colIdx} className="border border-black p-1 text-right font-mono">
                  <input
                    type="text"
                    value={tot}
                    onChange={(e) => {
                      const val = e.target.value;
                      setManualTotals((prev) => {
                        const base = prev ?? [...computedTotals];
                        return base.map((v, i) => (i === colIdx ? val : v));
                      });
                    }}
                    className="w-full bg-transparent text-right font-bold font-mono text-[11px] outline-none focus:bg-amber-50 px-1"
                  />
                </td>
              ))}
            </tr>
          </tbody>
        </table>

        {/* Lowest Calculated Bidder Award Line */}
        <div className="mt-3 grid grid-cols-12 items-end gap-2 text-xs">
          <div className="col-span-3 font-bold text-center">Lowest calculated bidder</div>
          <div className="col-span-2 text-center">in the amount of</div>
          <div className="col-span-2 border-b border-black text-center font-bold font-mono">
            <input
              type="text"
              value={displayWinnerAmount}
              onChange={(e) => setManualWinnerAmount(e.target.value)}
              className="w-full bg-transparent text-center font-bold font-mono text-xs outline-none focus:bg-amber-50"
            />
          </div>
          <div className="col-span-2 text-center">is awarded to</div>
          <div className="col-span-3 border-b border-black text-center font-bold">
            <input
              type="text"
              value={displayWinnerName}
              onChange={(e) => setManualWinnerName(e.target.value)}
              className="w-full bg-transparent text-center font-bold text-xs outline-none focus:bg-amber-50"
            />
          </div>
        </div>

        {/* 2x3 BAC Signatories Grid (Editable) */}
        <div className="mt-10 grid grid-cols-3 gap-x-8 gap-y-10 text-center text-xs">
          {signatories.map((sig, idx) => (
            <div key={idx}>
              <input
                type="text"
                value={sig.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setSignatories((prev) => prev.map((s, i) => (i === idx ? { ...s, name: val } : s)));
                }}
                className="w-full bg-transparent text-center font-bold uppercase text-[11px] outline-none focus:bg-amber-50"
              />
              <p className="border-t border-black pt-1 italic text-[11px]">
                {idx < 3
                  ? "BAC Member"
                  : idx === 3
                  ? "End-User/Provisional Member"
                  : idx === 4
                  ? "BAC Vice Chair"
                  : "BAC Chairperson"}
              </p>
            </div>
          ))}
        </div>

        {/* Bottom Footer: RCC & BAC Sec. Cert. No */}
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-neutral-300 pt-2 text-[11px]">
          <div>
            <span className="font-semibold">RCC:</span>{" "}
            <span className="font-mono font-bold">{rcc || "—"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="font-semibold">BAC Sec. Cert. No:</span>
            <input
              type="text"
              value={certNo}
              onChange={(e) => setCertNo(e.target.value)}
              className="w-36 bg-transparent font-mono font-bold text-[11px] border-b border-neutral-400 outline-none focus:bg-amber-50"
            />
          </div>
        </div>
      </div>
    </PrintShell>
  );
}

export function PrintBacResolutionPage() {
  const [, setLocation] = useLocation();
  const search = new URLSearchParams(useSearch());
  const prId = Number(search.get("prId") || 0);
  const category = (search.get("category") as "mode_of_procurement" | "award_of_contract") || "mode_of_procurement";
  const resNo = search.get("resNo") || (category === "award_of_contract" ? "BAC-RES-AWARD-2026-001" : "2601-GAS2-009");
  const mode = search.get("mode") || "Small Value Procurement";
  const evalMode = (search.get("evalMode") as "lot_basis" | "per_item") || "lot_basis";
  const customAbc = search.get("abc");
  const customPurpose = search.get("purpose");
  const winningSupplier = search.get("winningSupplier") || undefined;
  const awardedAmount = search.get("awardedAmount") ? Number(search.get("awardedAmount")) : undefined;
  const savings = search.get("savings") ? Number(search.get("savings")) : undefined;
  const rfqNo = search.get("rfqNo") || undefined;

  const initialDocType = (search.get("docType") as "resolution" | "hope_approval" | "both") || "resolution";
  const [docType, setDocType] = useState<"resolution" | "hope_approval" | "both">(initialDocType);

  const prQuery = trpc.procurement.purchaseRequests.detail.useQuery({ purchaseRequestId: prId }, { enabled: Boolean(prId), retry: false });
  const setupQuery = trpc.procurement.setup.details.useQuery(undefined, { retry: false });

  const pr = prQuery.data?.purchaseRequest;
  const items = prQuery.data?.items ?? [];
  const entityName = setupQuery.data?.settings?.entityName || "Batanes State College";
  const collegePresidentName = "DJOVI REGALA DURANTE, DPA";
  const collegePresidentDesignation = "SUC President I";

  const totalCalculated = items.reduce((sum: number, item: any) => sum + Number(item.quantity) * Number(item.estimatedUnitCost), 0);
  const approvedBudget = customAbc ? Number(customAbc) : (totalCalculated || (pr?.totalEstimate ? Number(pr.totalEstimate) : 53600));

  const itemsSummary = items.length > 0
    ? items.map((i: any) => `${i.description}${i.specification ? ` (${i.specification})` : ""}`).join(", ")
    : "";
  const purposeOrItems = customPurpose || (pr ? (itemsSummary ? `${itemsSummary} -- ${pr.purpose}` : pr.purpose) : "AM snacks (Burger and Canned Juice/Soda), Packed Meals (Pork,Chicken,Veggie,Rice,Dessert,and Drinking Water),and PM Snacks (Special spaghetti and Canned Juice/ Soda)--Snacks and meals for the evaluation and interview of applicants for private sector representative (PSR).");
  const prNumber = pr?.prNumber || (search.get("prNo") || "2026-009");
  const endUserName = pr?.requesterDesignation ? `${pr.requesterDesignation}` : (search.get("endUser") || undefined);

  return (
    <div className="mx-auto max-w-[900px] print:max-w-none print:m-0 print:p-0">
      <div className="mb-6 flex items-center justify-between print:hidden no-print">
        <Button
          variant="outline"
          onClick={() => window.history.back()}
          className="rounded-[4px] border-[#d8d1c4] text-[#1f2933] hover:bg-[#f1f3f5] dark:border-[#46515c] dark:text-[#f1f5f8] dark:hover:bg-[#232c35]"
        >
          <ArrowLeft className="mr-1.5 h-4 w-4" />Back to workspace
        </Button>
        <Button
          onClick={() => window.print()}
          className="rounded-[4px] bg-[#7b1e1e] text-white hover:bg-[#641818] dark:bg-[#d65c50] dark:text-white dark:hover:bg-[#eb766a]"
        >
          <Printer className="mr-1.5 h-4 w-4 text-white" />
          {docType === "hope_approval"
            ? "Print HoPE Approval Letter"
            : docType === "both"
            ? "Print Full Package (Both Documents)"
            : category === "award_of_contract"
            ? "Print Award Resolution (5.8)"
            : "Print Official BAC Resolution"}
        </Button>
      </div>
      <OfficialBacResolutionCanvas
        documentType={docType}
        onDocumentTypeChange={setDocType}
        resolutionCategory={category}
        resolutionNumber={resNo}
        prNumber={prNumber}
        rfqNumber={rfqNo}
        winningSupplierName={winningSupplier}
        winningQuotationAmount={awardedAmount}
        savingsAmount={savings}
        purposeOrItems={purposeOrItems}
        approvedBudget={approvedBudget}
        modeOfProcurement={mode}
        evaluationMode={evalMode}
        entityName={entityName}
        collegePresidentName={collegePresidentName}
        collegePresidentDesignation={collegePresidentDesignation}
        endUserName={endUserName}
      />
    </div>
  );
}

export function PrintPurchaseOrderPage() {
  const [, setLocation] = useLocation();
  const search = new URLSearchParams(useSearch());
  const poId = Number(search.get("id")) || 0;
  const prId = Number(search.get("prId")) || 0;

  const dashboard = trpc.procurement.dashboard.useQuery(undefined, { retry: false });
  const setup = trpc.procurement.setup.details.useQuery(undefined, { retry: false });
  const prQuery = trpc.procurement.purchaseRequests.detail.useQuery(
    { purchaseRequestId: prId },
    { enabled: Boolean(prId) && prId > 0, retry: false }
  );

  const po = dashboard.data?.purchaseOrders.find((p) => p.id === poId);
  const supplier = setup.data?.suppliers.find((s) => s.id === po?.supplierId);
  const items = prQuery.data?.items ?? [];

  const formattedItems =
    items.length > 0
      ? items.map((it: any, idx: number) => ({
          no: String(idx + 1).padStart(3, "0"),
          unit: it.unit,
          description: it.specification ? `${it.description} (${it.specification})` : it.description,
          stockPropertyNo: it.stockPropertyNo || undefined,
          quantity: Number(it.quantity),
          estimatedUnitCost: Number(it.estimatedUnitCost),
          totalCost: Number(it.totalCost) || Number(it.quantity) * Number(it.estimatedUnitCost),
        }))
      : undefined;

  return (
    <div className="mx-auto max-w-[900px] print:max-w-none print:m-0 print:p-0">
      <div className="mb-6 flex items-center justify-between print:hidden no-print">
        <Button
          variant="outline"
          onClick={() => window.history.back()}
          className="rounded-[4px] border-[#d8d1c4] text-[#1f2933] hover:bg-[#f1f3f5]"
        >
          <ArrowLeft className="mr-1.5 h-4 w-4" />Back to workspace
        </Button>
        <Button
          onClick={() => window.print()}
          className="rounded-[4px] bg-[#7b1e1e] text-white hover:bg-[#641818]"
        >
          <Printer className="mr-1.5 h-4 w-4 text-white" />
          Print Official Purchase Order (App. 61)
        </Button>
      </div>

      <OfficialPurchaseOrderCanvas
        entityName={setup.data?.settings?.entityName || "BATANES STATE COLLEGE"}
        poNumber={po?.poNumber || search.get("poNo") || "2025-01-036"}
        poDate={
          po?.createdAt
            ? new Date(po.createdAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
            : undefined
        }
        supplierName={supplier?.companyName || search.get("supplier") || "0"}
        supplierAddress={supplier?.address || "Basco, Batanes"}
        supplierTin={supplier?.tin || "183-008-448"}
        modeOfProcurement={po?.modeOfProcurement || search.get("mode") || "Small Value Procurement"}
        placeOfDelivery={po?.placeOfDelivery || "Batanes State College"}
        dateOfDelivery="30 days upon receipt of PO"
        deliveryTerm={po?.deliveryTerm || "FOB Destination"}
        paymentTerm={po?.paymentTerm || "15 days upon complete delivery"}
        items={formattedItems}
        totalAmount={
          po?.totalAmount ? Number(po.totalAmount) : search.get("amount") ? Number(search.get("amount")) : 73130
        }
        purpose={
          prQuery.data?.purchaseRequest?.purpose ||
          search.get("purpose") ||
          "for the program/activity of (IGP-Printing) supplies for IGP Printing Services (Testbooklet) to be charged to Fund 165"
        }
        authorizedOfficialName={po?.authorizedOfficialName || "DJOVI REGALA DURANTE"}
        authorizedOfficialDesignation={po?.authorizedOfficialDesignation || "SUC President I"}
        fundCluster={po?.fundCluster || search.get("fundCluster") || "Fund 165"}
        orsBursNumber={po?.orsBursNumber || search.get("orsNo") || "2026-01-0089"}
        chiefAccountantName={po?.chiefAccountantName || "RHEA ANGELLICA B. ADDATU, CPA"}
        chiefAccountantTitle="Accountant I"
        refNumber={search.get("refNo") || "2601-GAS2-009"}
        showInstructions={false}
      />
    </div>
  );
}

export function PrintPurchaseRequestPage() {
  const [, setLocation] = useLocation();
  const id = useId("id");
  const detail = trpc.procurement.purchaseRequests.detail.useQuery(
    { purchaseRequestId: id },
    { enabled: id > 0, retry: false }
  );
  const setup = trpc.procurement.setup.details.useQuery(undefined, { retry: false });

  if (detail.isLoading) {
    return (
      <div className="mx-auto max-w-[900px] py-12">
        <Loading />
      </div>
    );
  }

  const pr = detail.data?.purchaseRequest;
  if (!pr) {
    return (
      <div className="mx-auto max-w-[900px] py-12">
        <NotFound />
      </div>
    );
  }

  const verified = isPrVerifiedForPrinting(pr);
  if (!verified) {
    return (
      <div className="mx-auto max-w-[720px] py-12 px-4">
        <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-6 text-center dark:border-amber-800 dark:bg-amber-950/40">
          <h2 className="text-lg font-bold text-amber-950 dark:text-amber-100">
            Procurement Officer Verification Required
          </h2>
          <p className="mt-2 text-sm text-amber-900 dark:text-amber-200">
            Purchase Request <strong>{pr.prNumber}</strong> cannot be printed yet. It must first be verified by the Procurement Officer.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation("/purchase-requests")}
            className="mt-4"
          >
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            Back to Purchase Requests
          </Button>
        </div>
      </div>
    );
  }

  const office = setup.data?.offices.find((o) => o.id === pr.officeId);
  const items = (detail.data?.items ?? []).map((item) => ({
    stockPropertyNo: item.stockPropertyNo || "",
    description: item.description,
    quantity: String(item.quantity),
    unit: item.unit,
    estimatedUnitCost: String(item.estimatedUnitCost),
  }));

  return (
    <PrintShell title={`PURCHASE REQUEST · ${pr.prNumber}`}>
      <OfficialPurchaseRequestCanvas
        entityName={setup.data?.settings?.entityName || "Batanes State College"}
        fundCluster={pr.fundCluster || ""}
        officeSection={office ? `${office.code} — ${office.name}` : ""}
        responsibilityCenterCode={pr.responsibilityCenterCode || ""}
        purpose={pr.purpose}
        requestedByName=""
        requestedByDesignation={pr.requesterDesignation || ""}
        approvedByName={setup.data?.settings?.authorizedOfficialName || ""}
        approvedByDesignation={setup.data?.settings?.authorizedOfficialDesignation || ""}
        items={items}
        isVerified={true}
        verifiedAt={pr.updatedAt}
      />
    </PrintShell>
  );
}

