import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("Global Notification Architecture Decoupling across All Roles", () => {
  const dashboardLayoutPath = path.resolve(__dirname, "../client/src/components/DashboardLayout.tsx");
  const helpSupportDialogPath = path.resolve(__dirname, "../client/src/components/HelpSupportDialog.tsx");
  const notificationBellPath = path.resolve(__dirname, "../client/src/components/NotificationBell.tsx");

  const dashboardLayoutSource = fs.readFileSync(dashboardLayoutPath, "utf-8");
  const helpSupportDialogSource = fs.readFileSync(helpSupportDialogPath, "utf-8");
  const notificationBellSource = fs.readFileSync(notificationBellPath, "utf-8");

  describe("1. Complete Removal of Notifications from Help & Support", () => {
    it("HelpSupportDialog does not contain notification queries or notification badge counters", () => {
      expect(helpSupportDialogSource).not.toContain("notifications.list");
      expect(helpSupportDialogSource).not.toContain("unreadNotifications");
      expect(helpSupportDialogSource).not.toContain("unreadCount");
      expect(helpSupportDialogSource).not.toContain("NotificationCenterDrawer");
    });

    it("HelpSupportDialog is dedicated to user manuals, RA 12009 guidelines, and support tickets", () => {
      expect(helpSupportDialogSource).toContain("User Manuals");
      expect(helpSupportDialogSource).toContain("Section 5.1.1 Category Segregation Rule");
      expect(helpSupportDialogSource).toContain("Official Procedure 5 Workflow Stages");
      expect(helpSupportDialogSource).toContain("RA 12009 (NGPA) Guidelines");
      expect(helpSupportDialogSource).toContain("8 Governing Principles");
      expect(helpSupportDialogSource).toContain("Small Value Procurement (SVP)");
      expect(helpSupportDialogSource).toContain("Procurement by Electronic Means");
      expect(helpSupportDialogSource).toContain("Support Tickets");
      expect(helpSupportDialogSource).toContain("PW-TICK-");
      expect(helpSupportDialogSource).toContain("Submit Support Ticket");
    });

    it("DashboardLayout Help & Support trigger does not render notification badges", () => {
      expect(dashboardLayoutSource).toContain("setHelpOpen(true)");
      const helpButtonIndex = dashboardLayoutSource.indexOf("setHelpOpen(true)");
      expect(helpButtonIndex).toBeGreaterThan(-1);
      const surroundingCode = dashboardLayoutSource.slice(helpButtonIndex - 100, helpButtonIndex + 300);
      expect(surroundingCode).not.toContain("unreadCount");
      expect(surroundingCode).not.toContain("Badge");
    });
  });

  describe("2. Unified Top Header & Accessible Phase 2 Navigation", () => {
    it("preserves clean ProcureWise brand and BSC logo", () => {
      expect(dashboardLayoutSource).not.toContain("Gov. Procurement");
      expect(dashboardLayoutSource).toContain("ProcureWise");
      expect(dashboardLayoutSource).toContain("/bsc-logo.jpg");
    });

    it("deduplicates notification bell and theme toggle controls to unified spots", () => {
      expect(dashboardLayoutSource).toContain("<NotificationBell />");
      expect(dashboardLayoutSource).toContain("Dark Mode");
      expect(dashboardLayoutSource).toContain("Light Mode");
    });

    it("NotificationBell uses Lucide Bell icon, reactive badge indicator, and Realtime listener", () => {
      expect(notificationBellSource).toContain("Bell");
      expect(notificationBellSource).toContain("unreadCount > 0");
      expect(notificationBellSource).toContain("postgres_changes");
      expect(notificationBellSource).toContain("markAllAsRead");
      expect(notificationBellSource).toContain("print:hidden");
    });
  });

  describe("3. Accessible 48px Touch Targets & Collapsible Sidebar Navigation", () => {
    it("enforces min-h-12 accessible nav targets and mobile drawer controls", () => {
      expect(dashboardLayoutSource).toContain("min-h-12");
      expect(dashboardLayoutSource).toContain("OFFICIAL PROCEDURE STEPS");
      expect(dashboardLayoutSource).toContain("Close Menu");
    });
  });
});
