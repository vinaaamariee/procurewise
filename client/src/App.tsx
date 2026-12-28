import { Suspense, lazy } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Redirect, Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import DashboardLayout from "./components/DashboardLayout";
import { AppearanceRuntime } from "./components/AppearanceRuntime";
import { ThemeProvider } from "./contexts/ThemeContext";
// Eagerly loaded core entry screens for instant first paint
import Landing from "./pages/Landing";
import Access from "./pages/Access";
import Dashboard from "./pages/Dashboard";

// Lazy-loaded heavy & secondary pages (splits Tiptap/Yjs, Recharts, html2canvas, and Demo bundles)
const DocumentsPage = lazy(() => import("./pages/Documents"));
const NotificationsPage = lazy(() => import("./pages/Notifications"));
const PublicTrackingPage = lazy(() => import("./pages/PublicTracking"));
const SetupPage = lazy(() => import("./pages/Setup"));
const TestRecordManagementPage = lazy(() => import("./pages/TestRecordManagement"));
const FormTemplatesPage = lazy(() => import("./pages/FormTemplates"));
const CatalogPage = lazy(() => import("./pages/Catalog"));

const CollabDocsListPage = lazy(() =>
  import("./pages/CollabDocsPage").then((m) => ({ default: m.CollabDocsListPage })),
);
const CollabDocDetailPage = lazy(() =>
  import("./pages/CollabDocsPage").then((m) => ({ default: m.CollabDocDetailPage })),
);

const ForecastPage = lazy(() =>
  import("./pages/OfficerPages").then((m) => ({ default: m.ForecastPage })),
);
const SupplierEvaluationsPage = lazy(() =>
  import("./pages/OfficerPages").then((m) => ({ default: m.SupplierEvaluationsPage })),
);
const TransmittalsPage = lazy(() =>
  import("./pages/OfficerPages").then((m) => ({ default: m.TransmittalsPage })),
);
const TransmittalRegisterPage = lazy(() =>
  import("./pages/OfficerPages").then((m) => ({ default: m.TransmittalRegisterPage })),
);
const BacAwardResolutionPage = lazy(() =>
  import("./pages/OfficerPages").then((m) => ({ default: m.BacAwardResolutionPage })),
);
const BacAbstractOfQuotationsPage = lazy(() =>
  import("./pages/OfficerPages").then((m) => ({ default: m.BacAbstractOfQuotationsPage })),
);

const NoticeWorkflowPage = lazy(() =>
  import("./pages/NoticeWorkflowPage").then((m) => ({ default: m.NoticeWorkflowPage })),
);

const PrintBacResolutionPage = lazy(() =>
  import("./pages/PrintPages").then((m) => ({ default: m.PrintBacResolutionPage })),
);
const PrintNoticePage = lazy(() =>
  import("./pages/PrintPages").then((m) => ({ default: m.PrintNoticePage })),
);
const PrintPreCanvassAbstractPage = lazy(() =>
  import("./pages/PrintPages").then((m) => ({ default: m.PrintPreCanvassAbstractPage })),
);
const PrintPurchaseOrderPage = lazy(() =>
  import("./pages/PrintPages").then((m) => ({ default: m.PrintPurchaseOrderPage })),
);
const PrintPurchaseRequestPage = lazy(() =>
  import("./pages/PrintPages").then((m) => ({ default: m.PrintPurchaseRequestPage })),
);
const PrintTransmittalPage = lazy(() =>
  import("./pages/PrintPages").then((m) => ({ default: m.PrintTransmittalPage })),
);

const AnalyticsPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.AnalyticsPage })),
);
const AuditTrailPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.AuditTrailPage })),
);
const BudgetPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.BudgetPage })),
);
const HistoricalPmrPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.HistoricalPmrPage })),
);
const PlansPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.PlansPage })),
);
const PurchaseOrderPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.PurchaseOrderPage })),
);
const RfqPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.RfqPage })),
);
const SupplierRegistryPage = lazy(() =>
  import("./pages/ManagementPages").then((m) => ({ default: m.SupplierRegistryPage })),
);

const BestValuePolicySettingsPage = lazy(() =>
  import("./pages/BestValuePolicySettingsPage").then((m) => ({ default: m.BestValuePolicySettingsPage })),
);
const SupplierEvaluationFormPage = lazy(() =>
  import("./pages/SupplierEvaluationFormPage").then((m) => ({ default: m.SupplierEvaluationFormPage })),
);
const PreCanvassPage = lazy(() =>
  import("./pages/WorkflowPages").then((m) => ({ default: m.PreCanvassPage })),
);
const PmrRegistryPage = lazy(() =>
  import("./pages/PmrRegistryPage").then((m) => ({ default: m.PmrRegistryPage })),
);
const PurchaseRequestsPage = lazy(() =>
  import("./pages/Workspace").then((m) => ({ default: m.PurchaseRequestsPage })),
);
const OfficerPrVerificationPage = lazy(() =>
  import("./pages/OfficerPrVerificationPage").then((m) => ({ default: m.OfficerPrVerificationPage })),
);
const OfficerRfqDistributionPage = lazy(() =>
  import("./pages/OfficerRfqDistributionPage").then((m) => ({ default: m.OfficerRfqDistributionPage })),
);
const OfficerReleasingPage = lazy(() =>
  import("./pages/OfficerReleasingPage").then((m) => ({ default: m.OfficerReleasingPage })),
);
const OfficerDeliveryMonitoringPage = lazy(() =>
  import("./pages/OfficerDeliveryMonitoringPage").then((m) => ({ default: m.OfficerDeliveryMonitoringPage })),
);

// Defense workspace — lazy-loaded separately so it adds 0 KB to production user loads
const DemoEntryPage = lazy(() => import("./pages/demo/DemoEntry"));
const DemoOverviewPage = lazy(() => import("./pages/demo/DemoOverview"));
const DemoRequestsPage = lazy(() => import("./pages/demo/DemoRequests"));
const DemoRequestDetailPage = lazy(() => import("./pages/demo/DemoRequestDetail"));
const DemoUiKitPage = lazy(() =>
  import("./pages/demo/DemoRouteShells").then((m) => ({ default: m.DemoUiKitPage })),
);
const DemoApprovalsPage = lazy(() =>
  import("./pages/demo/DemoDay2").then((m) => ({ default: m.DemoApprovalsPage })),
);
const DemoAuditPage = lazy(() =>
  import("./pages/demo/DemoDay2").then((m) => ({ default: m.DemoAuditPage })),
);
const DemoGovernancePage = lazy(() =>
  import("./pages/demo/DemoDay2").then((m) => ({ default: m.DemoGovernancePage })),
);
const DemoValidationPage = lazy(() =>
  import("./pages/demo/DemoDay3").then((m) => ({ default: m.DemoValidationPage })),
);

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[45vh] flex-col items-center justify-center gap-3 px-6 py-12 text-center"
    >
      <div className="h-9 w-9 animate-spin rounded-full border-4 border-slate-200 border-t-[#881337] dark:border-slate-700 dark:border-t-rose-400" />
      <p className="text-base font-semibold text-slate-700 dark:text-slate-300">
        Loading page…
      </p>
    </div>
  );
}

function Router() {
  const protectedPage = (page: React.ReactNode) => (
    <DashboardLayout>
      <Suspense fallback={<RouteLoadingFallback />}>{page}</Suspense>
    </DashboardLayout>
  );
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Switch>
      <Route path={"/"} component={Landing} />
      <Route path={"/access"} component={Access} />
      <Route path={"/access%60"}>{() => <Redirect to="/access" replace />}</Route>
      <Route path={"/access`"}>{() => <Redirect to="/access" replace />}</Route>
      <Route path={"/track"} component={PublicTrackingPage} />
      <Route path={"/dashboard"}>{protectedPage(<Dashboard />)}</Route>
      <Route path={"/officer/pr-verification"}>{protectedPage(<OfficerPrVerificationPage />)}</Route>
      <Route path={"/officer/rfq-distribution"}>{protectedPage(<OfficerRfqDistributionPage initialTab="distribution" />)}</Route>
      <Route path={"/officer/philgeps"}>{protectedPage(<OfficerRfqDistributionPage initialTab="philgeps" />)}</Route>
      <Route path={"/officer/notices-serving"}>{protectedPage(<OfficerReleasingPage initialTab="notices" />)}</Route>
      <Route path={"/officer/releasing"}>{protectedPage(<OfficerReleasingPage initialTab="pos" />)}</Route>
      <Route path={"/officer/delivery-monitoring"}>{protectedPage(<OfficerDeliveryMonitoringPage />)}</Route>
      <Route path={"/pmr-registry"}>{protectedPage(<PmrRegistryPage />)}</Route>
      <Route path={"/rfq-management"}>{protectedPage(<RfqPage />)}</Route>
      <Route path={"/catalog"}>{protectedPage(<CatalogPage />)}</Route>
      <Route path={"/purchase-requests"}>{protectedPage(<PurchaseRequestsPage />)}</Route>
      <Route path={"/rfq"}>{protectedPage(<PreCanvassPage />)}</Route>
      <Route path={"/purchase-orders"}>{protectedPage(<PurchaseOrderPage />)}</Route>
      <Route path={"/documents"}>{protectedPage(<DocumentsPage />)}</Route>
      <Route path={"/docs"}>{protectedPage(<CollabDocsListPage />)}</Route>
      <Route path={"/docs/:id"}>{protectedPage(<CollabDocDetailPage />)}</Route>
      <Route path={"/notifications"}>{protectedPage(<NotificationsPage />)}</Route>
      <Route path={"/officer/notices"}>{protectedPage(<NoticeWorkflowPage />)}</Route>
      <Route path={"/officer/transmittals"}>{protectedPage(<TransmittalsPage />)}</Route>
      <Route path={"/officer/bac-resolution"}>{protectedPage(<TransmittalsPage />)}</Route>
      <Route path={"/officer/abstract-of-quotations"}>{protectedPage(<BacAbstractOfQuotationsPage />)}</Route>
      <Route path={"/officer/aoq"}>{protectedPage(<BacAbstractOfQuotationsPage />)}</Route>
      <Route path={"/officer/award-resolution"}>{protectedPage(<BacAwardResolutionPage />)}</Route>
      <Route path={"/officer/transmittal-register"}>{protectedPage(<TransmittalRegisterPage />)}</Route>
      <Route path={"/officer/forecast"}>{protectedPage(<ForecastPage />)}</Route>
      <Route path={"/supplier-evaluations"}>{protectedPage(<SupplierEvaluationsPage />)}</Route>
      <Route path={"/supplier-evaluation-form"}>{protectedPage(<SupplierEvaluationFormPage />)}</Route>
      <Route path={"/print/notice"}>{protectedPage(<PrintNoticePage />)}</Route>
      <Route path={"/print/transmittal"}>{protectedPage(<PrintTransmittalPage />)}</Route>
      <Route path={"/print/bac-resolution"}>{protectedPage(<PrintBacResolutionPage />)}</Route>
      <Route path={"/print/purchase-order"}>{protectedPage(<PrintPurchaseOrderPage />)}</Route>
      <Route path={"/print/purchase-request"}>{protectedPage(<PrintPurchaseRequestPage />)}</Route>
      <Route path={"/print/pre-canvass-abstract"}>{protectedPage(<PrintPreCanvassAbstractPage />)}</Route>
      <Route path={"/plans"}>{protectedPage(<PlansPage />)}</Route>
      <Route path={"/suppliers"}>{protectedPage(<SupplierRegistryPage />)}</Route>
      <Route path={"/budgets"}>{protectedPage(<BudgetPage />)}</Route>
      <Route path={"/analytics"}>{protectedPage(<AnalyticsPage />)}</Route>
      <Route path={"/audit"}>{protectedPage(<AuditTrailPage />)}</Route>
      <Route path={"/pmr-history"}>{protectedPage(<HistoricalPmrPage />)}</Route>
      <Route path={"/setup"}>{protectedPage(<SetupPage />)}</Route>
      <Route path={"/form-templates"}>{protectedPage(<FormTemplatesPage />)}</Route>
      <Route path={"/test-records"}>{protectedPage(<TestRecordManagementPage />)}</Route>
      <Route path={"/best-value-policy"}>{protectedPage(<BestValuePolicySettingsPage />)}</Route>
      {/* Defense workspace — no auth required */}
      <Route path={"/demo"} component={DemoEntryPage} />
      <Route path={"/demo/overview"} component={DemoOverviewPage} />
      <Route path={"/demo/requests"} component={DemoRequestsPage} />
      <Route path={"/demo/requests/:id"} component={DemoRequestDetailPage} />
      <Route path={"/demo/approvals"} component={DemoApprovalsPage} />
      <Route path={"/demo/audit"} component={DemoAuditPage} />
      <Route path={"/demo/validation"} component={DemoValidationPage} />
      <Route path={"/demo/governance"} component={DemoGovernancePage} />
      <Route path={"/demo/ui-kit"} component={DemoUiKitPage} />
      <Route path={"/404"} component={NotFound} />
      <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

// NOTE: About Theme
// - First choose a default theme according to your design style (dark or light bg), than change color palette in index.css
//   to keep consistent foreground/background color across components
// - If you want to make theme switchable, pass `switchable` ThemeProvider and use `useTheme` hook

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider
        attribute={["class", "data-appearance-theme"]}
        defaultTheme="light"
        enableSystem={false}
        disableTransitionOnChange
        storageKey="procurewise.appearanceTheme"
      >
        <AppearanceRuntime />
        <TooltipProvider>
          <Toaster position="bottom-right" richColors />
          <Router />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;

