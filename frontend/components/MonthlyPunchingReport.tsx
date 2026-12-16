"use client";

import React, { useEffect, useMemo, useState } from "react";
import api from "@/lib/axios";

interface ReportableUser {
  id: number;
  name: string;
  role: string;
  department?: string | null;
}

interface PunchLog {
  date: string;
  in: string;
  out: string;
  val: string;
}

interface BreakdownItem {
  id: string;
  label: string;
  sub: string;
  days: number;
  display: string;
  pct: number;
  colorVar: string;
  logs: PunchLog[];
}

interface MonthlyReportData {
  month: string;
  monthTotalDays?: number;
  totalWorkingDays: number;
  elapsedWorkingDays: number;
  holidaysCount: number;
  workedMinutes: number;
  workedDisplay: string;
  avgInTime: string;
  avgOutTime: string;
  avgShiftDisplay: string;
  shiftTiming: string;
  currentStreak: number;
  bestStreak: number;
  streakHistory?: { month: string; currentStreak: number; bestStreak: number }[];
  graceUsed: number;
  graceLimit: number;
  missedPunchCount: number;
  momChangePct: number;
  weeklyHours: { week: string; hours: number }[];
  overtimeLogs: PunchLog[];
  breakdown: BreakdownItem[];
}

const COLOR_MAP: Record<string, string> = {
  "--success": "#059669",
  "--chart-1": "#0d9488",
  "--chart-2": "#2563eb",
  "--warning": "#7c3aed",
  "--chart-4": "#0284c7",
  "--error": "#dc2626",
};

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx: number, cy: number, rOuter: number, rInner: number, startAngle: number, endAngle: number) {
  const p1 = polarToCartesian(cx, cy, rOuter, endAngle);
  const p2 = polarToCartesian(cx, cy, rOuter, startAngle);
  const p3 = polarToCartesian(cx, cy, rInner, startAngle);
  const p4 = polarToCartesian(cx, cy, rInner, endAngle);
  const largeArc = endAngle - startAngle <= 180 ? "0" : "1";
  return [
    "M", p1.x, p1.y,
    "A", rOuter, rOuter, 0, largeArc, 0, p2.x, p2.y,
    "L", p3.x, p3.y,
    "A", rInner, rInner, 0, largeArc, 1, p4.x, p4.y,
    "Z",
  ].join(" ");
}

export default function MonthlyPunchingReport({ initialMonth }: { initialMonth?: string }) {
  const [month, setMonth] = useState(() => initialMonth || new Date().toISOString().slice(0, 7));
  const [users, setUsers] = useState<ReportableUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [report, setReport] = useState<MonthlyReportData | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>("extra");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get("/attendance/reportable-users")
      .then((res) => {
        if (!active) return;
        const list: ReportableUser[] = res.data?.users || [];
        setUsers(list);
        if (list.length > 0 && !selectedUserId) {
          setSelectedUserId(String(list[0].id));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({ month });
    if (selectedUserId) params.set("userId", selectedUserId);
    api
      .get(`/attendance/monthly-punching-report?${params.toString()}`)
      .then((res) => {
        if (active) setReport(res.data);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [month, selectedUserId]);

  const monthOptions = useMemo(() => {
    const opts: string[] = [];
    const now = new Date();
    for (let i = 0; i < 6; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      opts.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    return opts;
  }, []);

  const visibleBreakdown = useMemo(() => {
    if (!report) return [];
    return report.breakdown.filter((b) => b.id !== "halfday" || b.days > 0);
  }, [report]);

  const slices = useMemo(() => {
    const total = visibleBreakdown.reduce((s, item) => s + Math.max(0, item.pct), 0);
    if (!total) return [];
    let angle = 0;
    return visibleBreakdown
      .filter((item) => item.pct > 0)
      .map((item) => {
        const span = (item.pct / total) * 360;
        const end = span >= 359.9 ? angle + 359.9 : angle + span;
        const path = arcPath(110, 110, selectedCategory === item.id ? 94 : 88, 56, angle, end);
        angle += span;
        return { ...item, path, color: COLOR_MAP[item.colorVar] || "#3b82f6" };
      });
  }, [visibleBreakdown, selectedCategory]);

  const activeCategory = useMemo(() => {
    if (!report) return null;
    return report.breakdown.find((b) => b.id === selectedCategory) || report.breakdown.find((b) => b.id === "extra");
  }, [report, selectedCategory]);

  const handleExportCsv = () => {
    if (!report) return;
    const rows = [
      ["Category", "Days", "Hours", "Percentage"],
      ...report.breakdown.map((b) => [b.label, String(b.days), b.display, `${b.pct}%`]),
    ];
    const csv = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `monthly-punching-report-${report.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b t-border-subtle">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold t-text-primary">Monthly Time & Punching Report</h2>
          {report && (
            <>
              <span className="text-xs font-medium text-emerald-500 tabular-nums">
                Avg Shift: {report.avgShiftDisplay}
              </span>
              <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-emerald-500/15 text-emerald-500 tabular-nums">
                {report.momChangePct >= 0 ? `↑ +${report.momChangePct}%` : `↓ ${report.momChangePct}%`} vs prev
              </span>
              <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-sky-500/10 text-sky-600 tabular-nums">
                {report.currentStreak}d Streak · Best: {report.bestStreak}d
              </span>
              {report.missedPunchCount > 0 && (
                <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-red-500/10 text-red-600 tabular-nums">
                  {report.missedPunchCount} Missed Punch
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {users.length > 1 && (
            <select
              value={selectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
              className="text-xs px-2 py-1 rounded border t-border-subtle t-bg-card t-text-primary"
            >
              {users.map((u) => (
                <option key={u.id} value={String(u.id)}>
                  {u.name} {u.department ? `(${u.department})` : ""}
                </option>
              ))}
            </select>
          )}
          <select
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="text-xs px-2 py-1 rounded border t-border-subtle t-bg-card t-text-primary"
          >
            {monthOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!report}
            className="text-xs px-2.5 py-1 rounded bg-emerald-600 text-white font-medium hover:bg-emerald-500 disabled:opacity-50"
          >
            Export
          </button>
        </div>
      </div>

      {loading && !report ? (
        <div className="py-8 text-center text-xs t-text-muted">Loading monthly report…</div>
      ) : report ? (
        <>
          {/* Top 4 KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="p-2 rounded-md border t-border-subtle bg-slate-500/5">
              <div className="text-xs t-text-muted">Total Worked</div>
              <div className="text-sm font-bold tabular-nums t-text-primary">{report.workedDisplay}</div>
            </div>
            <div className="p-2 rounded-md border t-border-subtle bg-slate-500/5">
              <div className="text-xs t-text-muted">Avg Punch-In</div>
              <div className="text-sm font-bold tabular-nums text-emerald-500">{report.avgInTime}</div>
            </div>
            <div className="p-2 rounded-md border t-border-subtle bg-slate-500/5">
              <div className="text-xs t-text-muted">Avg Punch-Out</div>
              <div className="text-sm font-bold tabular-nums t-text-primary">{report.avgOutTime}</div>
            </div>
            <div className="p-2 rounded-md border t-border-subtle bg-slate-500/5">
              <div className="text-xs t-text-muted">Shift Timing</div>
              <div className="text-sm font-bold tabular-nums t-text-primary">{report.shiftTiming}</div>
            </div>
          </div>

          {/* Donut Chart + Breakdown */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
            <div className="sm:col-span-5 flex flex-col items-center justify-center relative">
              <svg viewBox="0 0 220 220" className="w-44 h-44 overflow-visible">
                {slices.map((s) => (
                  <path
                    key={s.id}
                    d={s.path}
                    fill={s.color}
                    className="cursor-pointer transition-all duration-150"
                    style={{ opacity: selectedCategory && selectedCategory !== s.id ? 0.45 : 1 }}
                    onClick={() => setSelectedCategory(s.id)}
                  />
                ))}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                <span className="text-base font-bold tabular-nums t-text-primary">{report.workedDisplay}</span>
                <span className="text-xs t-text-muted tabular-nums">
                  {report.elapsedWorkingDays} / {report.totalWorkingDays} days
                </span>
              </div>
            </div>

            <div className="sm:col-span-7 space-y-1.5">
              {visibleBreakdown.map((item) => {
                const isSel = selectedCategory === item.id;
                const color = COLOR_MAP[item.colorVar] || "#3b82f6";
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedCategory(item.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md border text-left text-xs transition-colors ${
                      isSel ? "border-sky-500 bg-sky-500/10" : "t-border-subtle bg-slate-500/5 hover:bg-slate-500/10"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color }} />
                      <div className="truncate">
                        <div className="font-medium t-text-primary truncate">{item.label}</div>
                        <div className="t-text-muted tabular-nums">{item.sub}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <div className="font-semibold t-text-primary">{item.display}</div>
                      <div className="t-text-muted">{item.pct}%</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Weekly Hours & Grace Summary */}
          <div className="pt-2 border-t t-border-subtle flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="t-text-muted font-medium">Weekly:</span>
              {report.weeklyHours.map((w) => (
                <span key={w.week} className="px-1.5 py-0.5 rounded border t-border-subtle bg-slate-500/5 tabular-nums">
                  {w.week}: <strong>{w.hours}h</strong>
                </span>
              ))}
            </div>
            <span className="t-text-muted tabular-nums">
              Grace Used: <strong className="text-amber-500 font-semibold">{report.graceUsed} / {report.graceLimit}</strong> (15m)
            </span>
          </div>

          {/* Streak History */}
          {report.streakHistory && report.streakHistory.length > 0 && (
            <div className="pt-2 border-t t-border-subtle flex flex-wrap items-center gap-2 text-xs">
              <span className="t-text-muted font-medium">Streak History:</span>
              {report.streakHistory.map((h) => (
                <span key={h.month} className="px-2 py-0.5 rounded border t-border-subtle bg-slate-500/5 tabular-nums">
                  {h.month}: <strong className="text-sky-400">{h.bestStreak}d</strong>
                </span>
              ))}
            </div>
          )}

          {/* Bottom: Overtime Dates (or clicked category dates) */}
          <div className="pt-2 border-t t-border-subtle space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium t-text-muted">
                {activeCategory?.id === "extra" ? "Overtime Dates" : `${activeCategory?.label || "Overtime"} — Dates`}
              </span>
              {activeCategory?.id !== "extra" && (
                <button
                  type="button"
                  onClick={() => setSelectedCategory("extra")}
                  className="text-xs text-sky-400 hover:underline"
                >
                  Show Overtime
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
              {(activeCategory?.logs?.length ? activeCategory.logs : [{ date: "None", in: "--:--", out: "--:--", val: "0h" }]).map(
                (l, idx) => (
                  <div
                    key={`${l.date}-${idx}`}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded border t-border-subtle bg-slate-500/5 tabular-nums"
                  >
                    <span className="font-medium t-text-primary">{l.date}</span>
                    <span className="t-text-muted">{l.in} → {l.out}</span>
                    <span className="font-semibold text-emerald-500">{l.val}</span>
                  </div>
                )
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
