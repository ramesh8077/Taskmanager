"use client";

import { useCallback, useState, type CSSProperties, type ReactNode } from "react";
import Sidebar from "@/components/Sidebar";
import NotificationCenter from "@/components/NotificationCenter";
import AiAssistantWidget from "@/components/AiAssistantWidget";
import AttendancePunchButton from "@/components/AttendancePunchButton";
import MeetingRoom, { type ActiveMeetingState } from "@/components/MeetingRoom";
import { useTheme } from "@/context/ThemeContext";
import { usePathname, useRouter } from "next/navigation";

const MINI_MEETING_STYLE: CSSProperties = {
  position: "fixed",
  right: 20,
  bottom: 84,
  width: "min(360px, calc(100vw - 24px))",
  zIndex: 950,
  borderRadius: "14px",
  overflow: "hidden",
  background: "#0b1020",
  border: "1px solid rgba(255, 255, 255, 0.16)",
  boxShadow: "0 18px 48px rgba(0, 0, 0, 0.38)",
};

export default function DashboardShell({ children }: { children: ReactNode }) {
  const { isDark, toggleTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const isChatView = pathname === "/dashboard/chat";
  const meetingMatch = pathname.match(/^\/dashboard\/meetings\/([^/]+)$/);
  const routeMeetingId = meetingMatch?.[1] ? decodeURIComponent(meetingMatch[1]) : null;
  const [activeCall, setActiveCall] = useState<{ meetingId: string; title?: string } | null>(null);

  const handleCallStateChange = useCallback((state: ActiveMeetingState) => {
    setActiveCall((current) => {
      if (state.inCall) {
        if (current?.meetingId === state.meetingId && current?.title === state.title) return current;
        return { meetingId: state.meetingId, title: state.title };
      }
      if (current?.meetingId === state.meetingId) return null;
      return current;
    });
  }, []);

  // Keep any joined MeetingRoom mounted directly outside Next.js `children` so
  // route navigation never unmounts <LiveKitRoom> and disconnects the call.
  const persistentMeetingIds = Array.from(
    new Set([activeCall?.meetingId, routeMeetingId].filter((id): id is string => Boolean(id)))
  );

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
          {!routeMeetingId ? children : null}
          {persistentMeetingIds.map((meetingId) => {
            const isVisible = routeMeetingId === meetingId;
            return (
              <div
                key={meetingId}
                style={isVisible ? { width: "100%" } : MINI_MEETING_STYLE}
              >
                <MeetingRoom
                  meetingId={meetingId}
                  minimized={!isVisible}
                  onCallStateChange={handleCallStateChange}
                />
              </div>
            );
          })}
        </main>
        <AiAssistantWidget />
      </div>
    </div>
  );
}
