"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";

interface CapacityDay {
  date: string;
  weekday: string;
  isWorkingDay: boolean;
  holidayName: string | null;
  totalHeadcount: number;
  availableCount: number;
  onLeaveCount: number;
  pendingLeaveCount: number;
  halfDayCount: number;
  offCount: number;
  deadlineCount: number;
  conflictCount: number;
  capacityPercent: number;
  heatLevel: "HIGH" | "MEDIUM" | "LOW" | "OFF";
}

interface MemberCell {
  date: string;
  state: "AVAILABLE" | "ON_LEAVE" | "LEAVE_PENDING" | "HALF_DAY" | "HOLIDAY" | "WEEKOFF";
  leave: { id: number; type: string; duration: string } | null;
  tasksDue: { id: number; title: string; priority: string; projectId: number | null }[];
  deadlineConflict: boolean;
}

interface MemberRow {
  id: number;
  name: string;
  department: string;
  position: string;
  shiftName: string;
  cells: MemberCell[];
}

interface AvailabilityResponse {
  startDate: string;
  endDate: string;
  days: number;
  dates: string[];
  dailyCapacity: CapacityDay[];
  members: MemberRow[];
}

function heatBadgeClass(level: CapacityDay["heatLevel"]) {
  if (level === "HIGH") return "border-emerald-500/40 bg-emerald-500/15 text-emerald-500";
  if (level === "MEDIUM") return "border-amber-500/40 bg-amber-500/15 text-amber-500";
  if (level === "LOW") return "border-red-500/40 bg-red-500/15 text-red-500";
  return "border-slate-500/30 bg-slate-500/10 t-text-muted";
}

function cellClass(cell: MemberCell) {
  if (cell.deadlineConflict) return "border-red-500/70 bg-red-500/20 text-red-400";
  switch (cell.state) {
    case "ON_LEAVE":
      return "border-violet-500/50 bg-violet-500/20 text-violet-400";
    case "LEAVE_PENDING":
      return "border-amber-500/50 bg-amber-500/20 text-amber-400";
    case "HALF_DAY":
      return "border-sky-500/50 bg-sky-500/20 text-sky-400";
    case "HOLIDAY":
      return "border-indigo-500/40 bg-indigo-500/15 text-indigo-400";
    case "WEEKOFF":
      return "border-slate-500/25 bg-slate-500/10 t-text-muted";
    default:
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-500";
  }
}

function shiftDays(dateStr: string, delta: number) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export default function TeamAvailabilityHeatmap({ departments = [] }: { departments?: string[] }) {
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [days, setDays] = useState<7 | 14>(7);
  const [department, setDepartment] = useState("");
  const [data, setData] = useState<AvailabilityResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAvailability = useCallback(async () => {
    setLoading(true);
    try {
      const res = await API.get<{ success: boolean; data: AvailabilityResponse }>(
        "/attendance/team/availability",
        {
          params: {
            startDate,
            days,
            department: department || undefined,
          },
        }
      );
      setData(res.data.data);
    } catch {
      toast.error("Unable to load team availability heatmap.");
    } finally {
      setLoading(false);
    }
  }, [startDate, days, department]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAvailability();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAvailability]);

  const totalConflicts = data?.dailyCapacity.reduce((sum, d) => sum + d.conflictCount, 0) || 0;

  return (
    <div className="space-y-3.5">
      <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold t-text-primary">
              Team Availability &amp; Capacity Heatmap
            </h2>
            <p className="text-[11px] t-text-muted">
              Plan shifts and project deadlines against upcoming approved &amp; pending leaves.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setStartDate((s) => shiftDays(s, -days))}
              className="work-item-create-button !min-h-[30px] !px-2.5 !text-xs"
            >
              ← Prev
            </button>
            <input
              type="date"
              aria-label="Heatmap start date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
            />
            <button
              type="button"
              onClick={() => setStartDate((s) => shiftDays(s, days))}
              className="work-item-create-button !min-h-[30px] !px-2.5 !text-xs"
            >
              Next →
            </button>
            <select
              aria-label="Range days"
              value={days}
              onChange={(e) => setDays(Number(e.target.value) as 7 | 14)}
              className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
            >
              <option value={7}>7 Days</option>
              <option value={14}>14 Days</option>
            </select>
            {departments.length > 0 && (
              <select
                aria-label="Filter department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {totalConflicts > 0 && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            ⚠ <strong>{totalConflicts} Deadline Conflict(s)</strong> detected where a team member has a task deadline falling on a scheduled leave day.
          </div>
        )}

        {loading ? (
          <p className="text-xs t-text-muted py-4">Loading availability heatmap…</p>
        ) : data ? (
          <>
            {/* Daily Capacity Strip */}
            <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${data.dailyCapacity.length}, minmax(82px, 1fr))` }}>
              {data.dailyCapacity.map((cap) => (
                <div
                  key={cap.date}
                  className={`rounded-lg border p-2 text-center ${heatBadgeClass(cap.heatLevel)}`}
                >
                  <p className="text-[10px] font-semibold">
                    {cap.weekday} {cap.date.slice(5)}
                  </p>
                  <p className="text-sm font-bold mt-0.5">
                    {cap.isWorkingDay ? `${cap.capacityPercent}%` : "OFF"}
                  </p>
                  <p className="text-[10px]">
                    {cap.isWorkingDay
                      ? `${cap.availableCount}/${cap.totalHeadcount} avail`
                      : cap.holidayName || "Week Off"}
                  </p>
                  {(cap.onLeaveCount > 0 || cap.conflictCount > 0) && (
                    <p className="text-[9px] mt-0.5">
                      {cap.onLeaveCount > 0 ? `${cap.onLeaveCount} LV` : ""}
                      {cap.conflictCount > 0 ? ` · ⚠ ${cap.conflictCount}` : ""}
                    </p>
                  )}
                </div>
              ))}
            </div>

            {/* Member x Day Calendar Matrix */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b t-border-subtle t-text-muted">
                    <th className="py-2 pr-3 min-w-[170px]">Member &amp; Shift</th>
                    {data.dailyCapacity.map((cap) => (
                      <th key={cap.date} className="py-2 px-1 text-center min-w-[78px]">
                        <div>{cap.weekday}</div>
                        <div className="text-[10px] font-normal">{cap.date.slice(5)}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {data.members.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2 pr-3">
                        <p className="font-semibold t-text-primary">{m.name}</p>
                        <p className="text-[10px] t-text-muted">
                          {m.department} · {m.shiftName}
                        </p>
                      </td>
                      {m.cells.map((cell) => (
                        <td key={cell.date} className="py-1.5 px-1 text-center">
                          <div
                            title={[
                              `${m.name} (${cell.date}): ${cell.state.replace("_", " ")}`,
                              cell.leave ? `Leave: ${cell.leave.type}` : "",
                              cell.tasksDue.length
                                ? `Tasks due: ${cell.tasksDue.map((t) => t.title).join(", ")}`
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" | ")}
                            className={`rounded border px-1 py-1 text-[10px] font-medium ${cellClass(cell)}`}
                          >
                            <div>
                              {cell.state === "AVAILABLE"
                                ? "Avail"
                                : cell.state === "ON_LEAVE"
                                  ? `Leave (${cell.leave?.type?.slice(0, 3) || "LV"})`
                                  : cell.state === "LEAVE_PENDING"
                                    ? "Pending LV"
                                    : cell.state === "HALF_DAY"
                                      ? "Half Day"
                                      : cell.state === "HOLIDAY"
                                        ? "Holiday"
                                        : "Off"}
                            </div>
                            {cell.tasksDue.length > 0 && (
                              <div className="text-[9px] font-semibold mt-0.5">
                                {cell.deadlineConflict ? "⚠ " : "📌 "}
                                {cell.tasksDue.length} due
                              </div>
                            )}
                          </div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
