import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("official procurement form structure", () => {
  it("preserves the supplied Appendix 60, Annex D, Annex F, and Appendix 61 structural labels in PDF exports", () => {
    const pdf = readFileSync(new URL("../client/src/lib/procurementPdf.ts", import.meta.url), "utf8");
    ["Appendix 60", "PURCHASE REQUEST", "Entity Name:", "Fund Cluster:", "Office/Section:", "Responsibility Center Code:", "Stock/ Property", "Requested by:", "Approved by:", "Annex D", "REQUEST FOR PRICE QUOTATION", "WITHIN SEVEN (7) CALENDAR DAYS", "THE APPROVED BUDGET FOR THIS PROCUREMENT", "Item #", "PARTICULAR", "Printed Name/Signature", "BAC Chairperson", "Annex E", "Acknowledgement for Request for Quotation", "Retrieval of Request for Quotation", "Annex F", "ABSTRACT OF QUOTATION", "Bids opened at", "NAME OF ARTICLES OR SERVICES TO BE", "Lowest calculated bidder", "BAC Vice Chair", "Appendix 61", "PURCHASE ORDER", "Mode of Procurement", "Place of Delivery", "Delivery Term", "Payment Term", "Conforme:", "Very truly yours,", "ORS/BURS No.", "Funds Available", "Date of the ORS/BURS", "downloadRfqAcknowledgementPdf", "ELECTRONIC APPROVAL — SYSTEM RECORD", "PROJECT PROCUREMENT MANAGEMENT PLAN", "OFFICE / EXPENDITURE OBJECT", "ABSTRACT OF QUOTATION — PACKAGE", "LINKED END-USER ITEM SCHEDULE", "downloadPpmpPdf", "downloadAbstractPackagePdf"].forEach((label) => expect(pdf).toContain(label));
  });

  it("uses the Annex F heading and certification blocks in the printable Abstract route", () => {
    const print = readFileSync(new URL("../client/src/pages/PrintPages.tsx", import.meta.url), "utf8");
    expect(print).toContain("Annex F");
    expect(print).toContain("NAME OF ARTICLES OR SERVICES TO BE FURNISHED");
    expect(print).toContain("CERTIFICATION / RECOMMENDATION");
    expect(print).toContain("Prepared by Procurement / BAC");
  });

  it("keeps BSC letterhead print-only and applies it to generated official PDFs", () => {
    const pdf = readFileSync(new URL("../client/src/lib/procurementPdf.ts", import.meta.url), "utf8");
    const print = readFileSync(new URL("../client/src/pages/PrintPages.tsx", import.meta.url), "utf8");
    const styles = readFileSync(new URL("../client/src/index.css", import.meta.url), "utf8");
    ["/manus-storage/bsc-header_31d256ab.png", "/manus-storage/bsc-footer_9296dc8a.png", "addBscLetterhead", "await addBscLetterhead(doc)"].forEach((marker) => expect(pdf).toContain(marker));
    ["print-bsc-header", "print-bsc-footer", "print:hidden"].forEach((marker) => expect(print).toContain(marker));
    expect(styles).toContain(".print-bsc-header");
  });

  it("presents the supplied Appendix 60 and Annex D structure directly in their workspaces", () => {
    const purchaseRequests = readFileSync(new URL("../client/src/components/OfficialPurchaseRequestCanvas.tsx", import.meta.url), "utf8");
    const purchaseRequestWorkspace = readFileSync(new URL("../client/src/pages/Workspace.tsx", import.meta.url), "utf8");
    const preCanvass = readFileSync(new URL("../client/src/pages/WorkflowPages.tsx", import.meta.url), "utf8");
    ["Appendix 60", "PURCHASE REQUEST", "Entity Name:", "Fund Cluster:", "Office/Section :", "PR No.:", "Date:", "Responsibility Center Code :", "Stock/ Property No.", "Item Description", "Quantity", "Unit Cost", "Total Cost", "Purpose:", "Requested by:", "Approved by:", "Signature :", "Printed Name :", "Designation :", "MINIMUM_OFFICIAL_ROWS = 24"].forEach((label) => expect(purchaseRequests).toContain(label));
    expect(purchaseRequestWorkspace).toContain("Step 1 of 4");
    expect(purchaseRequestWorkspace).toContain("Step 2 of 4");
    expect(purchaseRequestWorkspace).toContain("Step 3 of 4");
    expect(purchaseRequestWorkspace).toContain("Step 4 of 4");
    expect(purchaseRequestWorkspace).toContain("Rule 5.1.1");
    const styles = readFileSync(new URL("../client/src/index.css", import.meta.url), "utf8");
    expect(styles).toContain("@page");
    expect(styles).toContain("size: A4 portrait");
    expect(styles).toContain(".official-pr-signature");
    ["REQUEST FOR PRICE QUOTATION", "Annex D", "THE APPROVED BUDGET FOR THIS PROCUREMENT", "Item # / Qty. / Unit / PARTICULAR / Unit Price / Total"].forEach((label) => expect(preCanvass).toContain(label));
  });

  it("presents Annex F certification and Appendix 61 signatory hierarchy in the execution workspace", () => {
    const workflow = readFileSync(new URL("../client/src/pages/WorkflowPages.tsx", import.meta.url), "utf8");
    ["Bids opened at location and date", "Prepared by Procurement / BAC", "Recommended / approved by", "Conforme", "Very truly yours", "ORS/BURS No.", "Signature over Printed Name of Chief Accountant"].forEach((label) => expect(workflow).toContain(label));
  });

  it("retains the required Abstract opening-date field in both schema and migration history", () => {
    const schema = readFileSync(new URL("../drizzle/schema.ts", import.meta.url), "utf8");
    const migration = readFileSync(new URL("../drizzle/0003_bright_hemingway.sql", import.meta.url), "utf8");
    expect(schema).toContain('openingDate: timestamp("openingDate").defaultNow().notNull()');
    expect(migration).toContain("ADD `openingDate` timestamp DEFAULT (now()) NOT NULL");
  });

  it("keeps Catalog and shopping absent from navigation and route wiring while retaining appearance and typography controls", () => {
    const navigation = readFileSync(new URL("../client/src/components/DashboardLayout.tsx", import.meta.url), "utf8");
    const routes = readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8");
    const catalog = readFileSync(new URL("../client/src/pages/Catalog.tsx", import.meta.url), "utf8");
    const appearanceControls = readFileSync(new URL("../client/src/components/GlobalAppearanceControls.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../client/src/index.css", import.meta.url), "utf8");
    expect(navigation).toContain('path: "/catalog"');
    expect(routes).toContain('path={"/catalog"}');
    expect(navigation).not.toContain("Officer settings");
    expect(navigation).not.toContain("/officer/settings");
    expect(routes).not.toContain("/officer/settings");
    expect(appearanceControls).toContain("Light");
    expect(appearanceControls).toContain("Dark");
    expect(appearanceControls).not.toContain("Accent color");
    expect(appearanceControls).not.toContain("Corner radius");
    expect(appearanceControls).not.toContain("Font scale");
    expect(appearanceControls).not.toContain("Reduced motion");
    expect(css).toContain("Public Sans");
    expect(css).toContain("--app-background");
    expect(css).toContain("--app-surface");
    ["trpc.procurement.catalog.list", "trpc.procurement.catalog.codeFamilies", "trpc.procurement.catalog.favorites"].forEach((marker) => expect(catalog).toContain(marker));
    const documents = readFileSync(new URL("../client/src/pages/Documents.tsx", import.meta.url), "utf8");
    const workspace = readFileSync(new URL("../client/src/pages/Workspace.tsx", import.meta.url), "utf8");
    expect(documents).toContain("Preview before printing");
    ["minReference", "maxReference", "reference_low", "reference_high", "Add saved items to new PR", "procurewise.catalogSelection", "Search catalog items by name or code", "Select", "Saved selection", "Clear all", "Quantity for"].forEach((marker) => expect(catalog).toContain(marker));
    expect(catalog).not.toContain("Reference price</p>");
    expect(workspace).toContain("PurchaseRequestsPage");
    const schema = readFileSync(new URL("../drizzle/schema.ts", import.meta.url), "utf8");
    const db = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    const router = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const drizzleConfig = readFileSync(new URL("../drizzle.config.ts", import.meta.url), "utf8");
    ["procurementCatalogSavedItems", "quantity: decimal", "procurement_catalog_saved_user_item_unique"].forEach((marker) => expect(schema).toContain(marker));
    ["listProcurementCatalogSavedItems", "replaceProcurementCatalogSavedItems", "clearProcurementCatalogSavedItems", "SUPABASE_DATABASE_URL"].forEach((marker) => expect(db).toContain(marker));
    ["saved: protectedProcedure", "save: protectedProcedure", "clearSaved: protectedProcedure"].forEach((marker) => expect(router).toContain(marker));
    expect(drizzleConfig).toContain("process.env.SUPABASE_DATABASE_URL");
  });

  it("prevents the Supabase sign-in redirect loop while the session and internal profile hydrate", () => {
    const authHook = readFileSync(new URL("../client/src/_core/hooks/useAuth.ts", import.meta.url), "utf8");
    const access = readFileSync(new URL("../client/src/pages/Access.tsx", import.meta.url), "utf8");
    expect(authHook).toContain("const [sessionReady, setSessionReady] = useState(false)");
    expect(authHook).toContain("enabled: sessionReady");
    expect(authHook).toContain("supabaseAuth.auth.onAuthStateChange");
    expect(authHook).toContain("void utils.auth.me.invalidate()");
    expect(access).toContain("Your Supabase sign-in succeeded, but ProcureWise could not load your workspace profile.");
    expect(access).toContain("if (!refreshed.data)");
  });

  it("keeps the Best Value policy history compliance PDF exporter available with version and criteria sections", () => {
    const pdf = readFileSync(new URL("../client/src/lib/procurementPdf.ts", import.meta.url), "utf8");
    expect(pdf).toContain("downloadBestValuePolicyHistoryPdf");
    expect(pdf).toContain("BEST VALUE POLICY HISTORY");
    expect(pdf).toContain("VERSION");
    expect(pdf).toContain("CRITERION");
  });

  it("presents the official Appendix 61 Purchase Order canvas, instructions, and procurement staff workflow", () => {
    const canvas = readFileSync(new URL("../client/src/components/OfficialPurchaseOrderCanvas.tsx", import.meta.url), "utf8");
    const management = readFileSync(new URL("../client/src/pages/ManagementPages.tsx", import.meta.url), "utf8");
    const navigation = readFileSync(new URL("../client/src/components/DashboardLayout.tsx", import.meta.url), "utf8");

    // Appendix 61 Structure and Clauses
    ["Appendix 61", "PURCHASE ORDER", "BATANES STATE COLLEGE", "(Agency)", "Supplier:", "PO No.", "Mode of Procurement:", "Place of Delivery:", "Delivery Term:", "Payment Term:", "In case of failure to make the full delivery within the time specified above", "Very truly yours,", "DJOVI REGALA DURANTE", "SUC President I", "Funds Cluster:", "ORS/BURS No.", "RHEA ANGELLICA B. ADDATU", "Accountant I", "See PO instructions at the back"].forEach((label) => expect(canvas).toContain(label));

    // Procurement Staff preparation navigation and workspace tabs
    expect(navigation).toContain("Prepare Purchase Order");
    expect(management).toContain("OfficialPurchaseOrderCanvas");
    expect(management).toContain("Prepare Purchase Order (Staff)");
    expect(management).toContain("PO Registry & Signing");
  });
});

