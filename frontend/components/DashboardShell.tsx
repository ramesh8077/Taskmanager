"use client";

import { useState, type ReactNode } from "react";
import Sidebar from "@/components/Sidebar";
import NotificationCenter from "@/components/NotificationCenter";
import AiAssistantWidget from "@/components/AiAssistantWidget";
import AttendancePunchButton from "@/components/AttendancePunchButton";
import { useTheme } from "@/context/ThemeContext";
import { usePathname, useRouter } from "next/navigation";

export default function DashboardShell({ children }: { children: ReactNode }) {
  const { isDark, toggleTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const isChatView = pathname === "/dashboard/chat";
  const isMeetingRoom = /^\/dashboard\/meetings\/[^/]+$/.test(pathname);
  const [keptMeeting, setKeptMeeting] = useState<{ pathname: string; node: ReactNode } | null>(null);

  // Keep the meeting page (and its LiveKitRoom) mounted across dashboard route
  // changes. LiveKit disconnects as soon as its owning component unmounts.
  if (isMeetingRoom && keptMeeting?.pathname !== pathname) {
    setKeptMeeting({ pathname, node: children });
  }

  return (
    <div className={`dashboard-shell${isChatView ? " is-chat-view" : ""}`}>
      <Sidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onClose={() => setMobileOpen(false)}
      />
      <div className="dashboard-shell-content">
        <header className="dashboard-topbar">
          <button
            type="button"
            className="dashboard-menu-button dashboard-mobile-menu"
            aria-label="Open navigation menu"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen(true)}
          >
            ☰
          </button>
          <button
            type="button"
            className="dashboard-menu-button dashboard-collapse-button"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-pressed={collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? "»" : "«"}
          </button>
          <span className="dashboard-topbar-title">Task Manager</span>
          <AttendancePunchButton />
          <button type="button" className="dashboard-theme-button" onClick={() => router.push("/dashboard/chat")}>Team Chat</button>
          <NotificationCenter />
          <button
            type="button"
            className="dashboard-theme-button"
            onClick={toggleTheme}
            aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
          >
            {isDark ? "Light theme" : "Dark theme"}
          </button>
        </header>
        <main className="dashboard-main">
          {isMeetingRoom && keptMeeting?.pathname === pathname ? keptMeeting.node : children}
          {!isMeetingRoom && keptMeeting && (
            <>
              <div aria-hidden="true" style={{ display: "none" }}>
                {keptMeeting.node}
              </div>
              <button
                type="button"
                onClick={() => router.push(keptMeeting.pathname)}
                style={{ position: "fixed", right: 20, bottom: 20, zIndex: 1000, border: 0, borderRadius: 999, padding: "12px 18px", background: "#dc2626", color: "white", fontWeight: 700, boxShadow: "0 8px 24px rgba(0,0,0,.22)", cursor: "pointer" }}
              >
                Meeting in progress · Return to call
              </button>
            </>
          )}
        </main>
        <AiAssistantWidget />
      </div>
    </div>
  );
}
