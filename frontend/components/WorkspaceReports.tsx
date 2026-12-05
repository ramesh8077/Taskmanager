"use client";

import { useEffect, useState } from "react";
import API from "@/lib/axios";

interface ReportData {
  summary: {
    tasks: number;
    openTasks: number;
    completedTasks: number;
    tickets: number;
    openTickets: number;
    resolvedTickets: number;
    members: number;
    activeMembers: number;
    attendance?: {
      month: string;
      attendanceRate: number;
      onTimeRate: number;
      presentToday: number;
      onLeaveToday: number;
      lateDays: number;
      leaveDays: number;
    };
  };
  departments: {
    department: string;
    tasks: number;
    completedTasks: number;
    tickets: number;
    resolvedTickets: number;
    activeMembers?: number;
    presentToday?: number;
    onLeaveToday?: number;
    attendanceRate?: number;
    onTimeRate?: number;
    lateDays?: number;
    leaveDays?: number;
  }[];
}

export default function WorkspaceReports() {
  const [report, setReport] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const response = await API.get<{ success: boolean; data: ReportData; message?: string }>("/reports", { signal });
      setReport(response.data.data);
    } catch (requestError) {
      if (signal?.aborted) return;
      setError((requestError as { response?: { data?: { message?: string } } }).response?.data?.message || "Could not load reports.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void load(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const summary = report?.summary;
  return (
    <div className="space-y-5">
      <div><h1 className="dashboard-page-title">Reports</h1><p className="dashboard-page-subtitle">Workspace workload and completion totals from current records.</p></div>
      {error ? <div className="rounded-xl border border-red-500/30 p-4 text-sm text-red-500" role="alert">{error} <button className="ml-2 underline" onClick={() => void load()} type="button">Retry</button></div> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: "Total tasks", value: summary?.tasks },
              { label: "Open tasks", value: summary?.openTasks },
              { label: "Completed tasks", value: summary?.completedTasks },
              { label: "Task completion", value: summary?.tasks ? `${Math.round((summary.completedTasks / summary.tasks) * 100)}%` : "0%" },
              { label: "Total tickets", value: summary?.tickets },
              { label: "Open tickets", value: summary?.openTickets },
              { label: "Resolved tickets", value: summary?.resolvedTickets },
              { label: "Active members", value: summary ? `${summary.activeMembers} / ${summary.members}` : undefined },
              { label: `Attendance (${summary?.attendance?.month || "month"})`, value: summary?.attendance ? `${summary.attendance.attendanceRate}%` : "0%" },
              { label: "On-Time punctuality", value: summary?.attendance ? `${summary.attendance.onTimeRate}%` : "0%" },
              { label: "Today (Present / Leave)", value: summary?.attendance ? `${summary.attendance.presentToday} / ${summary.attendance.onLeaveToday}` : "0 / 0" },
              { label: "Month Late / Leave days", value: summary?.attendance ? `${summary.attendance.lateDays} / ${summary.attendance.leaveDays}` : "0 / 0" },
            ].map((stat) => <div className="rounded-xl border t-border-subtle t-bg-card p-4" key={stat.label}><p className="text-xs t-text-muted">{stat.label}</p><p className="mt-1 text-2xl font-bold t-text-primary">{loading ? "—" : stat.value}</p></div>)}
          </div>
          <section className="overflow-x-auto rounded-xl border t-border-subtle t-bg-card">
            <h2 className="px-4 py-4 text-lg font-semibold t-text-primary">Department breakdown (Tasks, Tickets &amp; Attendance)</h2>
            <table className="w-full min-w-[920px] text-left text-sm"><thead className="border-y t-border-subtle text-xs uppercase t-text-muted"><tr>{["Department", "Tasks", "Completed", "Tickets", "Resolved", "Present Today", "Attendance %", "On-Time %", "Late / Leave"].map((label) => <th className="px-4 py-3 font-semibold" key={label}>{label}</th>)}</tr></thead>
              <tbody className="divide-y t-border-subtle">{(report?.departments || []).map((row) => <tr className="t-text-primary" key={row.department}><td className="px-4 py-4 font-semibold">{row.department}</td><td className="px-4 py-4">{row.tasks}</td><td className="px-4 py-4">{row.completedTasks}</td><td className="px-4 py-4">{row.tickets}</td><td className="px-4 py-4">{row.resolvedTickets}</td><td className="px-4 py-4">{row.presentToday ?? 0}{row.activeMembers ? ` / ${row.activeMembers}` : ""}</td><td className="px-4 py-4">{row.attendanceRate ?? 0}%</td><td className="px-4 py-4">{row.onTimeRate ?? 0}%</td><td className="px-4 py-4">{row.lateDays ?? 0} / {row.leaveDays ?? 0}</td></tr>)}{!loading && !report?.departments.length && <tr><td className="px-4 py-8 text-center t-text-muted" colSpan={9}>No task or ticket records yet.</td></tr>}</tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
