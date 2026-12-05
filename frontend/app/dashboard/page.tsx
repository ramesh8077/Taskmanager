"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import WorkItemsTable from "@/components/WorkItemsTable";
import WorkItemCreateActions from "@/components/WorkItemCreateActions";
import ProtectedRoute from "@/components/ProtectedRoute";
import { useAuth } from "@/context/AuthContext";
import API from "@/lib/axios";

interface DashboardTodayData {
  attendance: {
    status: string;
    workMode: string;
    isCheckedIn: boolean;
    isOnBreak: boolean;
    totalMinutes: number;
  };
  tasks: {
    dueTodayCount: number;
    overdueCount: number;
    openCount: number;
  };
  tickets: {
    openCount: number;
  };
  meetings: {
    todaysMeetingsCount: number;
  };
}

function formatMins(minutes: number) {
  const m = Math.max(0, Math.round(minutes || 0));
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  return `${hrs}h ${rem}m`;
}

export default function DashboardPage() {
  const { user } = useAuth();
  const [todayFocus, setTodayFocus] = useState<DashboardTodayData | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const { data } = await API.get<{ success: boolean; data: DashboardTodayData }>("/attendance/dashboard-today");
        if (!cancelled) setTodayFocus(data.data);
      } catch {
        // Keep dashboard usable even if focus summary fails to load.
      }
    };
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    const onRefresh = () => void load();
    window.addEventListener("attendance:updated", onRefresh);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("attendance:updated", onRefresh);
    };
  }, []);

  const isIndividual = user?.position === "EMPLOYEE" || user?.position === "INTERN";
  const isManager = user?.position === "MANAGER";
  const dashboardHint = isIndividual
    ? "Your tasks and tickets, with the newest items shown first. Click a column heading to change the order."
    : isManager
      ? "Review work across departments. Use the status tabs or filters to narrow the list, or click a column heading to sort."
      : "Review tasks and tickets assigned to your team. Use the status tabs to narrow the list, or click a column heading to sort.";

  const punchLabel = !todayFocus
    ? "Loading…"
    : todayFocus.attendance.isOnBreak
      ? `On Break (${formatMins(todayFocus.attendance.totalMinutes)})`
      : todayFocus.attendance.isCheckedIn
        ? `Working · ${todayFocus.attendance.workMode} (${formatMins(todayFocus.attendance.totalMinutes)})`
        : todayFocus.attendance.status === "LEAVE"
          ? "On Leave Today"
          : todayFocus.attendance.status === "HALF_DAY"
            ? "Half Day"
            : todayFocus.attendance.totalMinutes > 0
              ? `Checked Out (${formatMins(todayFocus.attendance.totalMinutes)})`
              : "Not Punched In";

  return (
    <ProtectedRoute>
      <section className="dashboard-page">
        <div className="dashboard-page-header">
          <div>
            <h1 className="dashboard-page-title">
              {isIndividual
                ? "My Tasks & Tickets"
                : isManager
                  ? "All Tasks & Tickets"
                  : "Team Tasks & Tickets"}
            </h1>
            <p className="dashboard-page-subtitle">
              {dashboardHint}
            </p>
          </div>
          <WorkItemCreateActions />
        </div>

        {todayFocus && (
          <div className="grid gap-2 grid-cols-2 sm:grid-cols-5">
            <Link
              href="/dashboard/attendance"
              className="rounded-xl border t-border-subtle t-bg-card px-3 py-2.5 hover:border-[var(--accent)]/60 transition-colors"
            >
              <p className="text-[11px] t-text-muted">Today&apos;s Attendance</p>
              <p className={`mt-0.5 text-sm font-semibold ${todayFocus.attendance.isCheckedIn ? "text-emerald-500" : "t-text-primary"}`}>
                {punchLabel}
              </p>
            </Link>
            <div className="rounded-xl border t-border-subtle t-bg-card px-3 py-2.5">
              <p className="text-[11px] t-text-muted">Tasks Due Today</p>
              <p className="mt-0.5 text-sm font-semibold t-text-primary">{todayFocus.tasks.dueTodayCount} due · {todayFocus.tasks.openCount} open</p>
            </div>
            <div className="rounded-xl border t-border-subtle t-bg-card px-3 py-2.5">
              <p className="text-[11px] t-text-muted">Overdue Tasks</p>
              <p className={`mt-0.5 text-sm font-semibold ${todayFocus.tasks.overdueCount > 0 ? "text-amber-500" : "t-text-primary"}`}>
                {todayFocus.tasks.overdueCount}
              </p>
            </div>
            <div className="rounded-xl border t-border-subtle t-bg-card px-3 py-2.5">
              <p className="text-[11px] t-text-muted">Open Tickets</p>
              <p className="mt-0.5 text-sm font-semibold t-text-primary">{todayFocus.tickets.openCount}</p>
            </div>
            <Link
              href="/dashboard/meetings"
              className="rounded-xl border t-border-subtle t-bg-card px-3 py-2.5 hover:border-[var(--accent)]/60 transition-colors col-span-2 sm:col-span-1"
            >
              <p className="text-[11px] t-text-muted">Meetings Today</p>
              <p className="mt-0.5 text-sm font-semibold t-text-primary">{todayFocus.meetings.todaysMeetingsCount}</p>
            </Link>
          </div>
        )}

        <WorkItemsTable />
      </section>
    </ProtectedRoute>
  );
}
