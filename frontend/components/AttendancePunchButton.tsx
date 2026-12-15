"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";

interface TodaySummary {
  todayDate: string;
  timezone: string;
  status: "PRESENT" | "ABSENT" | "HALF_DAY" | "LEAVE" | "LATE";
  workMode: "WFO" | "WFH" | "FIELD";
  preferredWorkMode: "WFO" | "WFH" | "FIELD";
  isCheckedIn: boolean;
  isOnBreak: boolean;
  totalMinutes: number;
  breakMinutes: number;
  autoCheckIn: boolean;
  missedCheckOut?: { recordId: number; date: string; firstCheckInAt: string | null } | null;
  sessions: { id: number; checkInAt: string; checkOutAt: string | null }[];
}

function formatCompactDuration(minutes: number) {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

export default function AttendancePunchButton() {
  const { user } = useAuth();
  const [today, setToday] = useState<TodaySummary | null>(null);
  const [busy, setBusy] = useState(false);

  const canMark = can(user, "attendance:mark:own");

  const loadToday = useCallback(async () => {
    if (!user || !can(user, "attendance:view:own")) return;
    try {
      const { data } = await API.get<{ success: boolean; data: TodaySummary }>("/attendance/today");
      const next = data.data;
      setToday(next);

      if (
        next.autoCheckIn &&
        !next.isCheckedIn &&
        next.sessions.length === 0 &&
        next.status !== "LEAVE" &&
        can(user, "attendance:mark:own")
      ) {
        const key = `autoCheckedIn:${user.id}:${next.todayDate}`;
        if (!window.sessionStorage.getItem(key)) {
          window.sessionStorage.setItem(key, "1");
          const res = await API.post<{ success: boolean; data: TodaySummary }>("/attendance/check-in", {
            source: "AUTO",
            workMode: "WFO",
          });
          setToday(res.data.data);
          window.dispatchEvent(new CustomEvent("attendance:updated"));
          toast.success("Auto checked in (Office) for today");
        }
      }
    } catch {
      // Keep topbar resilient if attendance check fails temporarily.
    }
  }, [user]);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void loadToday();
    }, 0);
    const onUpdate = () => void loadToday();
    window.addEventListener("attendance:updated", onUpdate);
    const timer = window.setInterval(() => void loadToday(), 60_000);
    return () => {
      window.clearTimeout(initialTimer);
      window.removeEventListener("attendance:updated", onUpdate);
      window.clearInterval(timer);
    };
  }, [loadToday]);

  if (!user || !can(user, "attendance:view:own") || !today) return null;

  async function runAction(endpoint: string, payload: Record<string, unknown> = {}) {
    if (busy || !canMark) return;
    setBusy(true);
    try {
      const { data } = await API.post<{ success: boolean; message: string; data: TodaySummary }>(endpoint, payload);
      setToday(data.data);
      window.dispatchEvent(new CustomEvent("attendance:updated"));
      toast.success(data.message);
    } catch (error) {
      const msg =
        (error as { response?: { data?: { message?: string } } }).response?.data?.message ||
        "Could not update attendance.";
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  function handleClickCheckIn() {
    void runAction("/attendance/check-in", { workMode: today?.preferredWorkMode || "WFO" });
  }

  return (
    <div className="flex items-center gap-1.5">
      {today.missedCheckOut && (
        <Link
          href={`/dashboard/attendance?tab=requests&missedDate=${today.missedCheckOut.date}`}
          className="hidden sm:inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-500 hover:bg-amber-500/20"
          title={`Missed check-out on ${today.missedCheckOut.date} — Request correction`}
        >
          ⚠ Missed Out ({today.missedCheckOut.date.slice(5)})
        </Link>
      )}
      <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border t-border-subtle px-2.5 py-1 text-xs font-medium t-text-secondary">
        <span
          className={`h-2 w-2 rounded-full ${
            today.isOnBreak
              ? "bg-amber-500 animate-pulse"
              : today.isCheckedIn
                ? "bg-emerald-500 animate-pulse"
                : "bg-slate-400"
          }`}
        />
        {today.isOnBreak
          ? `On Break · ${formatCompactDuration(today.breakMinutes)}`
          : today.isCheckedIn
            ? `Working · ${formatCompactDuration(today.totalMinutes)} · ${today.workMode}`
            : today.status === "LEAVE"
              ? "On Leave"
              : today.sessions.length > 0
                ? `Out · ${formatCompactDuration(today.totalMinutes)}`
                : "Not Punched"}
      </span>
      {canMark && !today.isCheckedIn && (
        <button
          type="button"
          disabled={busy}
          onClick={handleClickCheckIn}
          className="dashboard-theme-button font-semibold !border-[var(--accent)] !text-[var(--accent)] hover:!bg-[var(--accent)]/10"
        >
          {busy ? "…" : "Check In"}
        </button>
      )}
      {canMark && today.isCheckedIn && (
        <select
          aria-label="Switch work mode"
          disabled={busy}
          value={today.workMode}
          onChange={(e) => void runAction("/attendance/switch-mode", { workMode: e.target.value })}
          className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2 py-1 text-xs font-medium t-text-primary"
          title="Switch Office / Home / Field mode without checking out"
        >
          <option value="WFO">Office</option>
          <option value="WFH">Home</option>
          <option value="FIELD">Field</option>
        </select>
      )}
      {canMark && today.isCheckedIn && !today.isOnBreak && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction("/attendance/break/start", { breakLabel: "SHORT" })}
            className="dashboard-theme-button !text-xs"
            title="Pause work and start a break"
          >
            Break
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction("/attendance/check-out")}
            className="dashboard-theme-button font-semibold !border-red-500/40 !text-red-500 hover:!bg-red-500/10"
          >
            {busy ? "…" : "Check Out"}
          </button>
        </>
      )}
      {canMark && today.isCheckedIn && today.isOnBreak && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction("/attendance/break/end")}
            className="dashboard-theme-button font-semibold !border-emerald-500/40 !text-emerald-500"
          >
            {busy ? "…" : "Resume"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction("/attendance/check-out")}
            className="dashboard-theme-button !border-red-500/40 !text-red-500"
          >
            Out
          </button>
        </>
      )}
    </div>
  );
}
