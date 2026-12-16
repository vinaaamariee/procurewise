import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Redirect, Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import DashboardLayout from "./components/DashboardLayout";
import { AppearanceRuntime } from "./components/AppearanceRuntime";
import { ThemeProvider } from "./contexts/ThemeContext";
import Dashboard from "./pages/Dashboard";
import Access from "./pages/Access";
import DocumentsPage from "./pages/Documents";
import { CollabDocDetailPage, CollabDocsListPage } from "./pages/CollabDocsPage";
import NotificationsPage from "./pages/Notifications";
import {
  ForecastPage,
  SupplierEvaluationsPage,
  TransmittalsPage,
  TransmittalRegisterPage,
  BacAwardResolutionPage,
  BacAbstractOfQuotationsPage,
} from "./pages/OfficerPages";
import { NoticeWorkflowPage } from "./pages/NoticeWorkflowPage";
import { PrintBacResolutionPage, PrintNoticePage, PrintPreCanvassAbstractPage, PrintPurchaseOrderPage, PrintTransmittalPage } from "./pages/PrintPages";
import PublicTrackingPage from "./pages/PublicTracking";
import Landing from "./pages/Landing";
import { AnalyticsPage, AuditTrailPage, BudgetPage, HistoricalPmrPage, PlansPage, PurchaseOrderPage, RfqPage, SupplierRegistryPage } from "./pages/ManagementPages";
import { BestValuePolicySettingsPage } from "./pages/BestValuePolicySettingsPage";
import { SupplierEvaluationFormPage } from "./pages/SupplierEvaluationFormPage";
import { PreCanvassPage } from "./pages/WorkflowPages";
import SetupPage from "./pages/Setup";
import TestRecordManagementPage from "./pages/TestRecordManagement";
import FormTemplatesPage from "./pages/FormTemplates";
import CatalogPage from "./pages/Catalog";
import { PmrRegistryPage } from "./pages/PmrRegistryPage";
import { PurchaseRequestsPage, WorkspacePage } from "./pages/Workspace";
import { OfficerPrVerificationPage } from "./pages/OfficerPrVerificationPage";
import { OfficerRfqDistributionPage } from "./pages/OfficerRfqDistributionPage";
import { OfficerReleasingPage } from "./pages/OfficerReleasingPage";
import { OfficerDeliveryMonitoringPage } from "./pages/OfficerDeliveryMonitoringPage";
// Defense workspace — no authentication required
import DemoEntryPage from "./pages/demo/DemoEntry";
import DemoOverviewPage from "./pages/demo/DemoOverview";
import DemoRequestsPage from "./pages/demo/DemoRequests";
import DemoRequestDetailPage from "./pages/demo/DemoRequestDetail";
import { DemoUiKitPage } from "./pages/demo/DemoRouteShells";
import { DemoApprovalsPage, DemoAuditPage, DemoGovernancePage } from "./pages/demo/DemoDay2";
import { DemoValidationPage } from "./pages/demo/DemoDay3";

function Router() {
  const protectedPage = (page: React.ReactNode) => <DashboardLayout>{page}</DashboardLayout>;
  return (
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

