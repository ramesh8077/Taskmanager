"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";
import TeamAvailabilityHeatmap from "./attendance/TeamAvailabilityHeatmap";

type TeamTab =
  | "overview"
  | "availability"
  | "corrections"
  | "leaves"
  | "holidays_shifts";
type AttendanceStatus = "PRESENT" | "ABSENT" | "HALF_DAY" | "LEAVE" | "LATE";
type CoverStatus = "NONE" | "COVERED" | "PARTIAL" | "UNCOVERED";
type PresenceFilter = "ALL" | "WORKING" | "ON_BREAK" | "COVERED" | "PARTIAL" | "LATE" | "LEAVE" | "ABSENT";

interface TeamMemberRow {
  id: number;
  name: string;
  email: string;
  department: string;
  position: string;
  employeeId: string;
  date: string;
  status: AttendanceStatus;
  coverStatus?: CoverStatus;
  lateByMinutes?: number;
  lateCoveredMinutes?: number;
  deficitMinutes?: number;
  workMode: "WFO" | "WFH" | "FIELD";
  workModesSummary?: string | null;
  ipVerified: boolean;
  geoVerified?: boolean;
  geoStatus?: string;
  matchedSiteName?: string | null;
  gpsDistanceMeters?: number | null;
  selfieVerified?: boolean;
  faceVerificationStatus?: string;
  hasSelfie?: boolean;
  activeSessionId?: number | null;
  totalAllowanceAmount?: number;
  isCheckedIn: boolean;
  isOnBreak: boolean;
  shiftId: number | null;
  shiftName: string;
  firstCheckInAt: string | null;
  lastCheckOutAt: string | null;
  totalMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
  isEarlyOut: boolean;
  notes: string | null;
  monthly: {
    presentDays: number;
    coverDays?: number;
    partialCoverDays?: number;
    lateDays: number;
    leaveDays: number;
    halfDays: number;
    hours: number;
    overtimeHours: number;
    overtimeMinutes?: number;
    deficitMinutes?: number;
    netBalanceMinutes?: number;
    totalAllowanceAmount?: number;
    tasksCompleted: number;
    ticketsResolved: number;
    meetingsAttended: number;
  };
}

interface TeamSummary {
  totalMembers: number;
  checkedInNow: number;
  onBreakNow: number;
  present: number;
  covered?: number;
  partialCover?: number;
  late: number;
  onLeave: number;
  halfDay: number;
  absent: number;
}

interface TeamCorrectionRequest {
  id: number;
  userId: number;
  attendanceDate: string;
  correctionType: string;
  requestedCheckIn: string | null;
  requestedCheckOut: string | null;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewNote: string | null;
  user?: { id: number; name: string; department: string; position: string; employeeId: string };
}

interface TeamLeaveRequest {
  id: number;
  userId: number;
  leaveType: string;
  durationType: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reviewNote: string | null;
  user?: { id: number; name: string; department: string; position: string; employeeId: string };
}

interface HolidayItem {
  id: number;
  holidayDate: string;
  name: string;
  holidayType: "PUBLIC" | "COMPANY" | "FESTIVAL";
  isOptional: boolean;
}

interface MemberBirthday {
  id: number;
  name: string;
  department: string;
  employeeId: string;
  dateOfBirth: string | null;
}

interface ShiftItem {
  id: number;
  name: string;
  department: string | null;
  startTime: string;
  endTime: string;
  lateGraceMinutes: number;
  dailyHoursCap: number;
  isDefault: boolean;
  shiftType?: string;
}

function getErr(error: unknown, fallback: string) {
  return (error as { response?: { data?: { message?: string } } }).response?.data?.message || fallback;
}

function formatTime(value: string | null, timezone = "Asia/Kolkata") {
  if (!value) return "--:--";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function statusBadge(status: string) {
  switch (status) {
    case "PRESENT":
    case "APPROVED":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-500";
    case "COVER":
      return "border-teal-500/45 bg-teal-500/10 text-teal-500";
    case "PARTIAL_COVER":
      return "border-orange-500/45 bg-orange-500/10 text-orange-500";
    case "LATE":
    case "PENDING":
    case "ON_BREAK":
      return "border-amber-500/40 bg-amber-500/10 text-amber-500";
    case "HALF_DAY":
      return "border-sky-500/40 bg-sky-500/10 text-sky-500";
    case "LEAVE":
      return "border-violet-500/40 bg-violet-500/10 text-violet-500";
    default:
      return "border-red-500/40 bg-red-500/10 text-red-500";
  }
}

export default function TeamAttendanceWorkspace() {
  const { user } = useAuth();
  const [tab, setTab] = useState<TeamTab>("overview");
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [presenceFilter, setPresenceFilter] = useState<PresenceFilter>("ALL");
  const [roleFilter, setRoleFilter] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState("");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [summary, setSummary] = useState<TeamSummary | null>(null);
  const [members, setMembers] = useState<TeamMemberRow[]>([]);
  const [corrections, setCorrections] = useState<TeamCorrectionRequest[]>([]);
  const [leaves, setLeaves] = useState<TeamLeaveRequest[]>([]);
  const [holidays, setHolidays] = useState<HolidayItem[]>([]);
  const [shifts, setShifts] = useState<ShiftItem[]>([]);
  const [memberBirthdays, setMemberBirthdays] = useState<MemberBirthday[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [leaveImpacts, setLeaveImpacts] = useState<
    Record<
      number,
      {
        tasksDue: { id: number; title: string; dueDate: string }[];
        ticketsDue: { id: number; title: string; dueDate: string }[];
        meetings: { id: number; title: string; scheduledAt: string }[];
        departmentLeaves: { id: number; name: string; startDate: string; endDate: string }[];
      }
    >
  >({});
  const [impactLoadingId, setImpactLoadingId] = useState<number | null>(null);

  // Manual override modal
  const [overrideTarget, setOverrideTarget] = useState<TeamMemberRow | null>(null);
  const [overrideStatus, setOverrideStatus] = useState<AttendanceStatus>("PRESENT");
  const [overrideNotes, setOverrideNotes] = useState("");
  const [overrideSaving, setOverrideSaving] = useState(false);

  // Holiday form
  const [holDate, setHolDate] = useState("");
  const [holName, setHolName] = useState("");
  const [holType, setHolType] = useState<"PUBLIC" | "COMPANY" | "FESTIVAL">("FESTIVAL");
  const [holOptional, setHolOptional] = useState(false);

  // Shift form
  const [shiftName, setShiftName] = useState("");
  const [shiftDept, setShiftDept] = useState("");
  const [shiftStart, setShiftStart] = useState("09:30");
  const [shiftEnd, setShiftEnd] = useState("17:30");
  const [shiftGrace, setShiftGrace] = useState(15);
  const [shiftCap, setShiftCap] = useState(8);
  const [shiftType, setShiftType] = useState<"DAY" | "EVENING" | "NIGHT" | "ROTATIONAL">("DAY");

  // Manager leave quota policy
  const [attSettings, setAttSettings] = useState<Record<string, unknown> | null>(null);
  const [sickLeaveQuota, setSickLeaveQuota] = useState(0);
  const [monthlyCasualQuota, setMonthlyCasualQuota] = useState(0);
  const [earnedLeaveBaseQuota, setEarnedLeaveBaseQuota] = useState(0);
  const [savingLeavePolicy, setSavingLeavePolicy] = useState(false);

  const canManageAny = can(user, "attendance:manage:any");
  const canManageSettings = can(user, "attendance:settings:manage");
  const canApproveAttendance = can(user, "attendance:approve");
  const canApproveLeave = can(user, "leave:approve");
  const selectedMonth = selectedDate.slice(0, 7);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [teamRes, corrRes, leaveRes, holRes, shiftRes] = await Promise.all([
        API.get<{ success: boolean; data: { timezone: string; summary: TeamSummary; members: TeamMemberRow[] } }>(
          "/attendance/team",
          { params: { date: selectedDate, month: selectedMonth } }
        ),
        canApproveAttendance
          ? API.get<{ success: boolean; data: { requests: TeamCorrectionRequest[] } }>("/attendance/requests", {
              params: { scope: "team", status: "ALL" },
            })
          : Promise.resolve({ data: { data: { requests: [] } } }),
        canApproveLeave
          ? API.get<{ success: boolean; data: { leaves: TeamLeaveRequest[] } }>("/leaves", {
              params: { scope: "team", status: "ALL" },
            })
          : Promise.resolve({ data: { data: { leaves: [] } } }),
        API.get<{ success: boolean; data: { holidays: HolidayItem[] } }>("/attendance/holidays"),
        API.get<{ success: boolean; data: { shifts: ShiftItem[] } }>("/attendance/shifts"),
      ]);
      setTimezone(teamRes.data.data.timezone || "Asia/Kolkata");
      setSummary(teamRes.data.data.summary);
      setMembers(teamRes.data.data.members || []);
      setCorrections(corrRes.data.data.requests || []);
      setLeaves(leaveRes.data.data.leaves || []);
      setHolidays(holRes.data.data.holidays || []);
      setShifts(shiftRes.data.data.shifts || []);

      if (canManageSettings) {
        const [settingsRes, bdayRes, attSettingsRes] = await Promise.all([
          API.get<{ success: boolean; data: { departments: string[] } }>("/settings"),
          API.get<{ success: boolean; data: { members: MemberBirthday[] } }>("/attendance/birthdays"),
          API.get<{ success: boolean; data: { settings: Record<string, unknown> } }>("/attendance/settings"),
        ]);
        setDepartments(settingsRes.data.data.departments || []);
        setMemberBirthdays(bdayRes.data.data.members || []);
        const rawAtt = attSettingsRes.data.data.settings;
        setAttSettings(rawAtt);
        setSickLeaveQuota(Number(rawAtt?.sickLeaveQuota ?? 0));
        setMonthlyCasualQuota(Number((Number(rawAtt?.casualLeaveQuota ?? 0) / 12).toFixed(2)));
        setEarnedLeaveBaseQuota(Number(rawAtt?.earnedLeaveQuota ?? 0));
      }
    } catch (error) {
      toast.error(getErr(error, "Unable to load team attendance."));
    } finally {
      setLoading(false);
    }
  }, [selectedDate, selectedMonth, canApproveAttendance, canApproveLeave, canManageSettings]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAll();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAll]);

  async function reviewCorrection(id: number, decision: "APPROVED" | "REJECTED") {
    const key = `corr:${id}`;
    setBusyKey(key);
    try {
      await API.put(`/attendance/requests/${id}`, {
        decision,
        reviewNote: reviewNotes[key]?.trim() || undefined,
      });
      toast.success(`Correction ${decision.toLowerCase()}.`);
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Failed to review correction."));
    } finally {
      setBusyKey(null);
    }
  }

  async function reviewLeave(id: number, decision: "APPROVED" | "REJECTED") {
    const key = `leave:${id}`;
    setBusyKey(key);
    try {
      await API.put(`/leaves/${id}`, {
        decision,
        reviewNote: reviewNotes[key]?.trim() || undefined,
      });
      toast.success(`Leave ${decision.toLowerCase()}.`);
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Failed to review leave."));
    } finally {
      setBusyKey(null);
    }
  }

  async function saveLeavePolicy(event: React.FormEvent) {
    event.preventDefault();
    if (!attSettings) return;
    setSavingLeavePolicy(true);
    try {
      const payload = {
        ...attSettings,
        sickLeaveQuota: Number(sickLeaveQuota || 0),
        casualLeaveQuota: Number((Number(monthlyCasualQuota || 0) * 12).toFixed(1)),
        earnedLeaveQuota: Number(earnedLeaveBaseQuota || 0),
      };
      const { data } = await API.put<{ success: boolean; data: { settings: Record<string, unknown> } }>(
        "/attendance/settings",
        payload
      );
      setAttSettings(data.data.settings);
      toast.success("Team leave quotas saved.");
    } catch (error) {
      toast.error(getErr(error, "Failed to update team leave quotas."));
    } finally {
      setSavingLeavePolicy(false);
    }
  }

  async function handleSaveOverride(event: React.FormEvent) {
    event.preventDefault();
    if (!overrideTarget) return;
    setOverrideSaving(true);
    try {
      await API.put("/attendance/records/manual", {
        userId: overrideTarget.id,
        attendanceDate: selectedDate,
        status: overrideStatus,
        notes: overrideNotes.trim() || undefined,
      });
      toast.success(`Updated attendance for ${overrideTarget.name}.`);
      setOverrideTarget(null);
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not update member attendance."));
    } finally {
      setOverrideSaving(false);
    }
  }

  async function handleAssignShift(userId: number, shiftIdValue: string) {
    try {
      await API.put("/attendance/shifts/assign", {
        userId,
        shiftId: shiftIdValue ? Number(shiftIdValue) : null,
      });
      toast.success("Shift updated.");
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not assign shift."));
    }
  }

  async function handleCreateHoliday(event: React.FormEvent) {
    event.preventDefault();
    try {
      await API.post("/attendance/holidays", {
        holidayDate: holDate,
        name: holName.trim(),
        holidayType: holType,
        isOptional: holOptional,
      });
      toast.success("Holiday added.");
      setHolDate("");
      setHolName("");
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not add holiday."));
    }
  }

  async function handleDeleteHoliday(id: number) {
    try {
      await API.delete(`/attendance/holidays/${id}`);
      toast.success("Holiday removed.");
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not remove holiday."));
    }
  }

  async function handleCreateShift(event: React.FormEvent) {
    event.preventDefault();
    try {
      await API.post("/attendance/shifts", {
        name: shiftName.trim(),
        department: shiftDept || null,
        startTime: shiftStart,
        endTime: shiftEnd,
        lateGraceMinutes: shiftGrace,
        dailyHoursCap: shiftCap,
        shiftType,
      });
      toast.success("Shift created.");
      setShiftName("");
      setShiftDept("");
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not create shift."));
    }
  }

  async function handleDeleteShift(id: number) {
    try {
      await API.delete(`/attendance/shifts/${id}`);
      toast.success("Shift deleted.");
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not delete shift."));
    }
  }

  async function handleSaveMemberBirthday(userId: number, dateOfBirth: string) {
    try {
      await API.put("/attendance/birthdays", { userId, dateOfBirth: dateOfBirth || null });
      toast.success("Member birthday updated.");
      await loadAll();
    } catch (error) {
      toast.error(getErr(error, "Could not update birthday."));
    }
  }

  async function handlePostTodaysCelebrations() {
    try {
      const { data } = await API.post<{ success: boolean; message: string }>("/attendance/celebrations/sync", {});
      toast.success(data.message);
    } catch (error) {
      toast.error(getErr(error, "Could not post celebrations to chat."));
    }
  }

  const filteredMembers = useMemo(() => {
    return members.filter((m) => {
      if (roleFilter !== "ALL" && m.position !== roleFilter) return false;
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        if (
          !m.name.toLowerCase().includes(q) &&
          !m.department.toLowerCase().includes(q) &&
          !m.position.toLowerCase().includes(q)
        )
          return false;
      }
      if (presenceFilter === "WORKING") return m.isCheckedIn && !m.isOnBreak;
      if (presenceFilter === "ON_BREAK") return m.isOnBreak;
      if (presenceFilter === "COVERED") return m.coverStatus === "COVERED";
      if (presenceFilter === "PARTIAL") return m.coverStatus === "PARTIAL";
      if (presenceFilter === "LATE")
        return m.status === "LATE" && m.coverStatus !== "COVERED" && m.coverStatus !== "PARTIAL";
      if (presenceFilter === "LEAVE") return m.status === "LEAVE";
      if (presenceFilter === "ABSENT") return m.status === "ABSENT";
      return true;
    });
  }, [members, searchTerm, presenceFilter, roleFilter]);

  const pendingCorrectionsCount = corrections.filter((c) => c.status === "PENDING").length;
  const pendingLeavesCount = leaves.filter((l) => l.status === "PENDING").length;

  return (
    <section className="dashboard-page !gap-3.5">
      <div className="dashboard-page-header flex-wrap !gap-3">
        <div>
          <h1 className="dashboard-page-title">Team Attendance</h1>
          <p className="dashboard-page-subtitle">
            Live team presence, work output correlation, approvals, holidays & shifts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Select team date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll()}
            className="work-item-create-button !min-h-[34px] !text-xs"
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {summary && (
        <div className="grid gap-2 grid-cols-2 sm:grid-cols-4 lg:grid-cols-8">
          {[
            ["ALL", "Team", summary.totalMembers, "t-text-primary"],
            ["WORKING", "Working", summary.checkedInNow, "text-emerald-500"],
            ["ON_BREAK", "On Break", summary.onBreakNow, "text-amber-500"],
            ["COVERED", "Cover", summary.covered || 0, "text-teal-500"],
            ["PARTIAL", "Partial", summary.partialCover || 0, "text-orange-500"],
            ["LATE", "Late", summary.late, "text-amber-500"],
            ["LEAVE", "On Leave", summary.onLeave, "text-violet-500"],
            ["ABSENT", "Not Punched", summary.absent, "text-red-500"],
          ].map(([key, label, value, color]) => (
            <button
              key={String(key)}
              type="button"
              onClick={() => {
                setPresenceFilter(key as PresenceFilter);
                setTab("overview");
              }}
              className={`rounded-xl border p-3 text-left transition-colors t-bg-card ${
                presenceFilter === key ? "border-[var(--accent)]" : "t-border-subtle"
              }`}
            >
              <p className="text-[11px] t-text-muted">{label}</p>
              <p className={`mt-0.5 text-lg font-bold ${color}`}>{value}</p>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-b t-border-subtle pb-2.5">
        <button type="button" onClick={() => setTab("overview")} className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${tab === "overview" ? "is-primary" : ""}`}>
          Team Status ({filteredMembers.length})
        </button>
        <button type="button" onClick={() => setTab("availability")} className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${tab === "availability" ? "is-primary" : ""}`}>
          Availability Heatmap
        </button>
        {canApproveAttendance && (
          <button type="button" onClick={() => setTab("corrections")} className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${tab === "corrections" ? "is-primary" : ""}`}>
            Corrections{pendingCorrectionsCount ? ` (${pendingCorrectionsCount})` : ""}
          </button>
        )}
        {canApproveLeave && (
          <button type="button" onClick={() => setTab("leaves")} className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${tab === "leaves" ? "is-primary" : ""}`}>
            Leaves{pendingLeavesCount ? ` (${pendingLeavesCount})` : ""}
          </button>
        )}
        {canManageSettings && (
          <button type="button" onClick={() => setTab("holidays_shifts")} className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${tab === "holidays_shifts" ? "is-primary" : ""}`}>
            Holidays &amp; Shifts
          </button>
        )}
      </div>

      {loading ? (
        <p className="p-4 text-sm t-text-muted" role="status">Loading team attendance…</p>
      ) : (
        <>
          {tab === "overview" && (
            <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Filter by member, dept, or role…"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary w-64"
                  />
                  <select
                    aria-label="Filter by role"
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value)}
                    className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                  >
                    <option value="ALL">All Roles</option>
                    <option value="MANAGER">Manager</option>
                    <option value="SUB_MANAGER">Sub Manager</option>
                    <option value="TEAM_LEAD">Team Lead</option>
                    <option value="EMPLOYEE">Employee</option>
                    <option value="INTERN">Intern</option>
                  </select>
                </div>
                {(presenceFilter !== "ALL" || roleFilter !== "ALL") && (
                  <button
                    type="button"
                    onClick={() => {
                      setPresenceFilter("ALL");
                      setRoleFilter("ALL");
                    }}
                    className="text-xs text-[var(--accent)] underline"
                  >
                    Clear filters
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b t-border-subtle t-text-muted">
                      <th className="py-2 pr-3">Member & Shift</th>
                      <th className="py-2 pr-3">Live Presence</th>
                      <th className="py-2 pr-3">In / Out & Work</th>
                      <th className="py-2 pr-3">Month ({selectedMonth})</th>
                      <th className="py-2 pr-3">Work Output</th>
                      {canManageAny && <th className="py-2">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filteredMembers.map((member) => (
                      <tr key={member.id}>
                        <td className="py-2 pr-3">
                          <p className="font-semibold t-text-primary">{member.name}</p>
                          <p className="text-[11px] t-text-muted">
                            {member.position.replaceAll("_", " ")} · {member.department} · {member.shiftName}
                          </p>
                        </td>
                        <td className="py-2 pr-3">
                          <div className="flex flex-wrap items-center gap-1">
                            {(() => {
                              const badgeKey = member.isOnBreak
                                ? "ON_BREAK"
                                : member.coverStatus === "COVERED"
                                  ? "COVER"
                                  : member.coverStatus === "PARTIAL"
                                    ? "PARTIAL_COVER"
                                    : member.status;
                              const badgeLabel = member.isOnBreak
                                ? "ON BREAK"
                                : member.coverStatus === "COVERED"
                                  ? "COVER"
                                  : member.coverStatus === "PARTIAL"
                                    ? "PARTIAL COVER"
                                    : member.status.replace("_", " ");
                              return (
                                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge(badgeKey)}`}>
                                  {badgeLabel}
                                </span>
                              );
                            })()}
                            <span className="rounded border t-border-subtle px-1.5 py-0.5 text-[10px] t-text-secondary">
                              {member.workModesSummary || member.workMode}
                            </span>
                            {member.isCheckedIn && !member.isOnBreak && (
                              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" title="Live" />
                            )}
                          </div>
                          {member.coverStatus === "COVERED" && (member.lateCoveredMinutes || 0) > 0 && (
                            <p className="mt-0.5 text-[10px] text-teal-500">{member.lateCoveredMinutes}m covered</p>
                          )}
                          {member.coverStatus === "PARTIAL" && (
                            <p className="mt-0.5 text-[10px] text-orange-500">
                              {member.lateCoveredMinutes || 0}m/{member.lateByMinutes || 0}m · -{member.deficitMinutes || 0}m
                            </p>
                          )}
                        </td>
                        <td className="py-2 pr-3 t-text-secondary">
                          <p>{formatTime(member.firstCheckInAt, timezone)} – {formatTime(member.lastCheckOutAt, timezone)}</p>
                          <p className="text-[11px] t-text-muted">
                            {Math.floor(member.totalMinutes / 60)}h {member.totalMinutes % 60}m
                            {member.breakMinutes ? ` · ${member.breakMinutes}m brk` : ""}
                            {member.overtimeMinutes ? ` · +${member.overtimeMinutes}m OT` : ""}
                            {member.deficitMinutes ? ` · -${member.deficitMinutes}m short` : ""}
                          </p>
                        </td>
                        <td className="py-2 pr-3 t-text-secondary">
                          <p>
                            {member.monthly.presentDays}P · {member.monthly.coverDays || 0}C · {member.monthly.partialCoverDays || 0}PC · {member.monthly.lateDays}L · {member.monthly.leaveDays}LV
                            {member.monthly.halfDays > 0 ? ` · ${member.monthly.halfDays}HD` : ""}
                          </p>
                          {member.monthly.netBalanceMinutes !== undefined && (
                            <p className={`text-[10px] font-medium ${member.monthly.netBalanceMinutes >= 0 ? "text-teal-500" : "text-amber-500"}`}>
                              Pool: {member.monthly.netBalanceMinutes >= 0 ? "+" : "-"}{Math.abs(member.monthly.netBalanceMinutes)}m
                            </p>
                          )}
                        </td>
                        <td className="py-2 pr-3 t-text-secondary">
                          <span>{member.monthly.tasksCompleted}T · {member.monthly.ticketsResolved}K · {member.monthly.meetingsAttended}M</span>
                        </td>
                        {canManageAny && (
                          <td className="py-2">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setOverrideTarget(member);
                                  setOverrideStatus(member.status);
                                  setOverrideNotes(member.notes || "");
                                }}
                                className="work-item-create-button !min-h-[26px] !px-2 !text-[11px]"
                              >
                                Edit
                              </button>
                              {canManageSettings && shifts.length > 0 && (
                                <select
                                  aria-label={`Shift for ${member.name}`}
                                  value={member.shiftId || ""}
                                  onChange={(e) => void handleAssignShift(member.id, e.target.value)}
                                  className="rounded border t-border-subtle bg-[var(--surface-input)] px-1.5 py-1 text-[11px] t-text-primary"
                                >
                                  <option value="">Default shift</option>
                                  {shifts.map((s) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === "availability" && <TeamAvailabilityHeatmap departments={departments} />}

          {tab === "corrections" && (
            <div className="space-y-2.5">
              {corrections.length === 0 ? (
                <p className="rounded-xl border t-border-subtle t-bg-card p-4 text-xs t-text-muted">No correction requests in your scope.</p>
              ) : (
                corrections.map((req) => {
                  const key = `corr:${req.id}`;
                  return (
                    <article key={req.id} className="rounded-xl border t-border-subtle t-bg-card p-3.5 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold t-text-primary">{req.user?.name || "Member"} · {req.attendanceDate}</span>
                          <span className="ml-2 t-text-muted">
                            {req.correctionType.replaceAll("_", " ")} {req.requestedCheckIn ? `In: ${req.requestedCheckIn}` : ""} {req.requestedCheckOut ? `Out: ${req.requestedCheckOut}` : ""}
                          </span>
                        </div>
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge(req.status)}`}>{req.status}</span>
                      </div>
                      <p className="t-text-secondary">{req.reason}</p>
                      {req.status === "PENDING" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            placeholder="Review note (optional)…"
                            value={reviewNotes[key] || ""}
                            onChange={(e) => setReviewNotes((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="flex-1 min-w-[180px] rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
                          />
                          <button type="button" disabled={busyKey === key} onClick={() => void reviewCorrection(req.id, "APPROVED")} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
                            Approve
                          </button>
                          <button type="button" disabled={busyKey === key} onClick={() => void reviewCorrection(req.id, "REJECTED")} className="work-item-create-button !min-h-[30px] !text-xs !border-red-500/40 !text-red-500">
                            Reject
                          </button>
                        </div>
                      ) : req.reviewNote ? (
                        <p className="t-text-muted">Note: {req.reviewNote}</p>
                      ) : null}
                    </article>
                  );
                })
              )}
            </div>
          )}

          {tab === "leaves" && (
            <div className="space-y-3">
              {canManageSettings && attSettings && (
                <form onSubmit={(e) => void saveLeavePolicy(e)} className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold t-text-primary">Manager Leave Policy</h2>
                      <p className="text-[11px] t-text-muted">
                        Employees receive only the quotas you set here. Unused monthly Casual Leaves automatically add to Earned Leave.
                      </p>
                    </div>
                    <button type="submit" disabled={savingLeavePolicy} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
                      {savingLeavePolicy ? "Saving…" : "Save Leave Policy"}
                    </button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3 text-xs">
                    <label className="t-text-secondary">
                      Sick Leave (Yearly Quota)
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        value={sickLeaveQuota}
                        onChange={(e) => setSickLeaveQuota(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      />
                    </label>
                    <label className="t-text-secondary">
                      Casual Leave (Per Month)
                      <input
                        type="number"
                        min={0}
                        max={30}
                        step={0.5}
                        value={monthlyCasualQuota}
                        onChange={(e) => setMonthlyCasualQuota(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      />
                      <span className="mt-0.5 block text-[10px] t-text-muted">
                        = {Number((monthlyCasualQuota * 12).toFixed(1))} days / year
                      </span>
                    </label>
                    <label className="t-text-secondary">
                      Earned Leave Base (Optional Bonus)
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        value={earnedLeaveBaseQuota}
                        onChange={(e) => setEarnedLeaveBaseQuota(Number(e.target.value))}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      />
                      <span className="mt-0.5 block text-[10px] t-text-muted">
                        Auto-adds unused monthly casual leaves
                      </span>
                    </label>
                  </div>
                </form>
              )}
              {leaves.length === 0 ? (
                <p className="rounded-xl border t-border-subtle t-bg-card p-4 text-xs t-text-muted">No leave applications in your scope.</p>
              ) : (
                leaves.map((lv) => {
                  const key = `leave:${lv.id}`;
                  const impact = leaveImpacts[lv.id];
                  return (
                    <article key={lv.id} className="rounded-xl border t-border-subtle t-bg-card p-3.5 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold t-text-primary">{lv.user?.name || "Member"} · {lv.leaveType} ({lv.totalDays}d)</span>
                          <span className="ml-2 t-text-muted">{lv.startDate} → {lv.endDate}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {lv.status === "PENDING" && !impact && (
                            <button
                              type="button"
                              disabled={impactLoadingId === lv.id}
                              onClick={async () => {
                                setImpactLoadingId(lv.id);
                                try {
                                  const { data } = await API.get<{
                                    success: boolean;
                                    data: {
                                      tasksDue: { id: number; title: string; dueDate: string }[];
                                      ticketsDue: { id: number; title: string; dueDate: string }[];
                                      meetings: { id: number; title: string; scheduledAt: string }[];
                                      departmentLeaves: { id: number; name: string; startDate: string; endDate: string }[];
                                    };
                                  }>("/attendance/leave-impact", {
                                    params: { userId: lv.userId, startDate: lv.startDate, endDate: lv.endDate },
                                  });
                                  setLeaveImpacts((prev) => ({ ...prev, [lv.id]: data.data }));
                                } catch {
                                  toast.error("Unable to check task clashes.");
                                } finally {
                                  setImpactLoadingId(null);
                                }
                              }}
                              className="work-item-create-button !min-h-[24px] !px-2 !text-[10px]"
                            >
                              {impactLoadingId === lv.id ? "Checking…" : "Check Clashes"}
                            </button>
                          )}
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge(lv.status)}`}>{lv.status}</span>
                        </div>
                      </div>
                      <p className="t-text-secondary">{lv.reason}</p>
                      {impact && (
                        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-[11px] space-y-0.5">
                          <p className="font-semibold text-amber-600 dark:text-amber-400">
                            Impact: {impact.tasksDue.length} task(s) due · {impact.ticketsDue.length} ticket(s) · {impact.meetings.length} meeting(s) · {impact.departmentLeaves.length} teammate(s) off
                          </p>
                          {impact.tasksDue.length > 0 && (
                            <p className="t-text-primary">Tasks: {impact.tasksDue.map((t) => t.title).join(", ")}</p>
                          )}
                          {impact.ticketsDue.length > 0 && (
                            <p className="t-text-primary">Tickets: {impact.ticketsDue.map((t) => t.title).join(", ")}</p>
                          )}
                          {impact.meetings.length > 0 && (
                            <p className="t-text-primary">Meetings: {impact.meetings.map((m) => m.title).join(", ")}</p>
                          )}
                          {impact.departmentLeaves.length > 0 && (
                            <p className="t-text-secondary">
                              Already on leave: {impact.departmentLeaves.map((l) => l.name).join(", ")}
                            </p>
                          )}
                        </div>
                      )}
                      {lv.status === "PENDING" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            placeholder="Review note (optional)…"
                            value={reviewNotes[key] || ""}
                            onChange={(e) => setReviewNotes((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="flex-1 min-w-[180px] rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
                          />
                          <button type="button" disabled={busyKey === key} onClick={() => void reviewLeave(lv.id, "APPROVED")} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
                            Approve
                          </button>
                          <button type="button" disabled={busyKey === key} onClick={() => void reviewLeave(lv.id, "REJECTED")} className="work-item-create-button !min-h-[30px] !text-xs !border-red-500/40 !text-red-500">
                            Reject
                          </button>
                        </div>
                      ) : lv.reviewNote ? (
                        <p className="t-text-muted">Note: {lv.reviewNote}</p>
                      ) : null}
                    </article>
                  );
                })
              )}
            </div>
          )}

          {tab === "holidays_shifts" && canManageSettings && (
            <div className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold t-text-primary">Festival &amp; Company Holidays</h2>
                <p className="text-[11px] t-text-muted">2nd &amp; 4th Saturdays are automatically marked off every month.</p>
                <form onSubmit={(e) => void handleCreateHoliday(e)} className="grid gap-2 sm:grid-cols-2">
                  <input type="date" required value={holDate} onChange={(e) => setHolDate(e.target.value)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary" />
                  <input type="text" required placeholder="Holiday / Festival name…" value={holName} onChange={(e) => setHolName(e.target.value)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary" />
                  <select value={holType} onChange={(e) => setHolType(e.target.value as "PUBLIC" | "COMPANY" | "FESTIVAL")} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary">
                    <option value="FESTIVAL">Festival Holiday</option>
                    <option value="PUBLIC">Public Holiday</option>
                    <option value="COMPANY">Company Holiday</option>
                  </select>
                  <label className="flex items-center gap-2 text-xs t-text-secondary">
                    <input type="checkbox" checked={holOptional} onChange={(e) => setHolOptional(e.target.checked)} />
                    Optional holiday
                  </label>
                  <button type="submit" className="work-item-create-button is-primary !min-h-[32px] !text-xs sm:col-span-2">
                    Add Holiday
                  </button>
                </form>
                <ul className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
                  {holidays.map((h) => (
                    <li key={h.id} className="flex items-center justify-between rounded border t-border-subtle px-2.5 py-1.5">
                      <span>
                        <strong className="t-text-primary">{h.holidayDate}</strong> · {h.holidayType === "FESTIVAL" ? "🎉 " : ""}{h.name} ({h.holidayType})
                      </span>
                      <button type="button" onClick={() => void handleDeleteHoliday(h.id)} className="text-red-500 underline">Remove</button>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold t-text-primary">Department &amp; Team Shifts</h2>
                <form onSubmit={(e) => void handleCreateShift(e)} className="grid gap-2 sm:grid-cols-2">
                  <input type="text" required placeholder="Shift name (e.g. Morning Shift)" value={shiftName} onChange={(e) => setShiftName(e.target.value)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary" />
                  <select value={shiftDept} onChange={(e) => setShiftDept(e.target.value)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary">
                    <option value="">All / Custom Assignment</option>
                    {departments.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <select value={shiftType} onChange={(e) => setShiftType(e.target.value as typeof shiftType)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary">
                    <option value="DAY">Day Shift</option>
                    <option value="EVENING">Evening Shift</option>
                    <option value="NIGHT">Night Shift</option>
                    <option value="ROTATIONAL">Rotational</option>
                  </select>
                  <input type="number" min={0} max={180} value={shiftGrace} onChange={(e) => setShiftGrace(Number(e.target.value))} placeholder="Grace min" className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary" />
                  <input type="time" required value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary" />
                  <input type="time" required value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary" />
                  <input type="number" min={1} max={24} step={0.5} value={shiftCap} onChange={(e) => setShiftCap(Number(e.target.value))} placeholder="Hours cap" className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary sm:col-span-2" />
                  <button type="submit" className="work-item-create-button is-primary !min-h-[32px] !text-xs sm:col-span-2">
                    Create Shift
                  </button>
                </form>
                <ul className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
                  {shifts.map((s) => (
                    <li key={s.id} className="flex items-center justify-between rounded border t-border-subtle px-2.5 py-1.5">
                      <span>
                        <strong className="t-text-primary">{s.name}</strong> ({s.startTime}–{s.endTime}) · {s.shiftType || "DAY"} · {s.department || "Custom"}
                      </span>
                      <button type="button" onClick={() => void handleDeleteShift(s.id)} className="text-red-500 underline">Delete</button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold t-text-primary">🎂 Team Birthdays &amp; Chat Celebrations</h2>
                  <p className="text-[11px] t-text-muted">Birthdays and Work Anniversaries auto-post a celebration card in Team Chat every morning.</p>
                </div>
                <button type="button" onClick={() => void handlePostTodaysCelebrations()} className="work-item-create-button !min-h-[30px] !text-xs">
                  Post Today&apos;s Celebrations
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {memberBirthdays.map((m) => (
                  <label key={m.id} className="flex items-center justify-between gap-2 rounded-lg border t-border-subtle px-2.5 py-1.5 text-xs">
                    <span className="truncate">
                      <strong className="t-text-primary">{m.name}</strong>{" "}
                      <span className="text-[11px] t-text-muted">({m.department})</span>
                    </span>
                    <input
                      type="date"
                      aria-label={`Birthday for ${m.name}`}
                      value={m.dateOfBirth || ""}
                      onChange={(e) => void handleSaveMemberBirthday(m.id, e.target.value)}
                      className="rounded border t-border-subtle bg-[var(--surface-input)] px-2 py-0.5 text-[11px] t-text-primary"
                    />
                  </label>
                ))}
              </div>
            </div>
            </div>
          )}
        </>
      )}

      {overrideTarget && (
        <div className="work-item-dialog-backdrop" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void handleSaveOverride(e)} className="w-full max-w-sm rounded-xl border t-border-subtle bg-[var(--modal-bg)] p-4 shadow-xl space-y-3">
            <h2 className="text-sm font-semibold t-text-primary">
              Update · {overrideTarget.name} ({selectedDate})
            </h2>
            <select
              aria-label="Override status"
              value={overrideStatus}
              onChange={(e) => setOverrideStatus(e.target.value as AttendanceStatus)}
              className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
            >
              <option value="PRESENT">Present</option>
              <option value="ABSENT">Absent</option>
              <option value="HALF_DAY">Half Day</option>
              <option value="LEAVE">Leave</option>
              <option value="LATE">Late</option>
            </select>
            <textarea
              rows={2}
              placeholder="Reason…"
              value={overrideNotes}
              onChange={(e) => setOverrideNotes(e.target.value)}
              className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOverrideTarget(null)} className="work-item-dialog-cancel !min-h-[30px] !text-xs">Cancel</button>
              <button type="submit" disabled={overrideSaving} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
                {overrideSaving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}

    </section>
  );
}
