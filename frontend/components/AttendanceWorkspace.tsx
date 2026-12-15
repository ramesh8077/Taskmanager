"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";

type TabKey = "overview" | "calendar" | "records" | "requests" | "leave";
type AttendanceStatus = "PRESENT" | "ABSENT" | "HALF_DAY" | "LEAVE" | "LATE";
type CoverStatus = "NONE" | "COVERED" | "PARTIAL" | "UNCOVERED";
type WorkMode = "WFO" | "WFH" | "FIELD";

interface AttendanceSession {
  id: number;
  sessionType: "WORK" | "BREAK";
  breakLabel: "LUNCH" | "SHORT" | "OTHER" | null;
  workMode: WorkMode;
  checkInAt: string;
  checkOutAt: string | null;
  durationMinutes: number;
  source: "MANUAL" | "AUTO" | "CORRECTION";
  notes?: string | null;
  isOpen?: boolean;
}

interface AttendanceRecord {
  id: number;
  userId: number;
  attendanceDate: string;
  status: AttendanceStatus;
  coverStatus?: CoverStatus;
  lateByMinutes?: number;
  lateCoveredMinutes?: number;
  workMode: WorkMode;
  workModesSummary?: string | null;
  firstCheckInAt: string | null;
  lastCheckOutAt: string | null;
  totalMinutes: number;
  breakMinutes: number;
  liveTotalMinutes?: number;
  liveBreakMinutes?: number;
  breakCount?: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  isEarlyOut: boolean;
  isCompOffEligible: boolean;
  ipVerified: boolean;
  geoVerified?: boolean;
  geoStatus?: string;
  matchedSiteName?: string | null;
  gpsDistanceMeters?: number | null;
  selfieVerified?: boolean;
  faceVerificationStatus?: string;
  totalAllowanceAmount?: number;
  cappedMinutes?: number;
  notes: string | null;
  sessions?: AttendanceSession[];
}

interface HolidayItem {
  id: number | string;
  holidayDate: string;
  name: string;
  holidayType: "PUBLIC" | "COMPANY" | "FESTIVAL" | "WEEKOFF";
  isOptional: boolean;
}

interface BirthdayOccurrence {
  dateStr: string;
  userId: number;
  name: string;
  department: string;
  isSelf: boolean;
}

interface EffectiveRules {
  officeStartTime: string;
  officeEndTime: string;
  lateGraceMinutes: number;
  dailyHoursCap: number;
  timezone: string;
  workingDays: string;
  shiftName?: string;
  shiftType?: string;
  isNightShift?: boolean;
  isHazardous?: boolean;
  nightAllowancePerDay?: number;
  fieldAllowancePerDay?: number;
  hazardousAllowancePerDay?: number;
  lateToHalfDayThreshold?: number;
  geoFencingEnabled?: boolean;
  geoFenceEnforcement?: "FLAG" | "BLOCK";
  ipRestrictionEnabled?: boolean;
  ipRestrictionMode?: "FLAG" | "BLOCK";
  selfieRequiredOnCheckIn?: boolean;
  selfieRequiredMode?: "ALL" | "WFO_ONLY" | "FIELD_ONLY" | "OUTSIDE_FENCE";
  faceVerificationEnabled?: boolean;
}

interface TodayData {
  todayDate: string;
  timezone: string;
  status: AttendanceStatus;
  coverStatus?: CoverStatus;
  lateByMinutes?: number;
  lateCoveredMinutes?: number;
  remainingCoverMinutes?: number;
  suggestedCoverOutAt?: string | null;
  deficitMinutes?: number;
  workMode: WorkMode;
  workModesSummary?: string | null;
  preferredWorkMode: WorkMode;
  isCheckedIn: boolean;
  isOnBreak: boolean;
  activeBreakLabel: string | null;
  firstCheckInAt: string | null;
  lastCheckOutAt: string | null;
  totalMinutes: number;
  breakMinutes: number;
  grossMinutes: number;
  cappedMinutes: number;
  overtimeMinutes: number;
  isEarlyOut: boolean;
  isCompOffEligible: boolean;
  ipVerified: boolean;
  wifiSsid?: string | null;
  geoVerified?: boolean;
  geoStatus?: string;
  gpsDistanceMeters?: number | null;
  matchedSiteName?: string | null;
  selfieVerified?: boolean;
  faceVerificationStatus?: string;
  faceEnrolled?: boolean;
  nightAllowanceAmount?: number;
  fieldAllowanceAmount?: number;
  hazardousAllowanceAmount?: number;
  totalAllowanceAmount?: number;
  notes: string | null;
  autoCheckIn: boolean;
  whatsappNumber?: string | null;
  notifyInApp?: boolean;
  notifyEmail?: boolean;
  notifyWhatsapp?: boolean;
  dateOfBirth?: string | null;
  holiday: HolidayItem | null;
  todaysBirthdays?: BirthdayOccurrence[];
  missedCheckOut?: { recordId: number; date: string; firstCheckInAt: string | null } | null;
  settings: EffectiveRules;
  sessions: AttendanceSession[];
}

interface StatsData {
  month: string;
  timezone: string;
  dailyHoursCap: number;
  shiftName: string;
  attendanceRate: number;
  attendedDays: number;
  eligibleWorkingDays: number;
  onTimeCheckIns: number;
  attendedWithCheckIn: number;
  pendingRequestsCount: number;
  totalWorkingDays: number;
  holidaysCount: number;
  totalPresent: number;
  totalAbsent: number;
  totalHalfDays: number;
  totalLeaves: number;
  lateCount: number;
  coverCount?: number;
  partialCoverCount?: number;
  earlyOutCount: number;
  compOffEarned: number;
  lateToHalfDayThreshold: number;
  latePenaltyHalfDays: number;
  totalOvertimeMinutes: number;
  totalDeficitMinutes?: number;
  totalLateByMinutes?: number;
  totalLateCoveredMinutes?: number;
  netMinuteBalance?: number;
  coverMinutePoolEnabled?: boolean;
  totalBreakMinutes: number;
  weeklyHours: { date: string; label: string; rawMinutes: number; breakMinutes: number; cappedMinutes: number; hours: number }[];
  totalWeeklyHours: number;
  dailyAverageHours: number;
  monthlyDistribution: Record<string, number>;
  productivity?: {
    tasksCompleted: number;
    ticketsResolved: number;
    meetingsAttended: number;
  };
}

interface CorrectionRequest {
  id: number;
  attendanceDate: string;
  sessionId: number | null;
  correctionType: "MISSED_CHECK_IN" | "MISSED_CHECK_OUT" | "CORRECT_SESSION";
  requestedCheckIn: string | null;
  requestedCheckOut: string | null;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewNote: string | null;
}

interface LeaveBalances {
  year: number;
  configured?: boolean;
  quotas: { SICK: number; CASUAL: number; EARNED: number };
  annualQuotas?: { SICK: number; CASUAL: number; EARNED_BASE: number };
  monthlyCasualQuota?: number;
  autoEarnedAccrued?: number;
  earnedFromMonthsCount?: number;
  used: Record<string, number>;
  pending: Record<string, number>;
  remaining: { SICK: number; CASUAL: number; EARNED: number };
}

interface LeaveRequest {
  id: number;
  leaveType: "SICK" | "CASUAL" | "EARNED" | "PERSONAL" | "OTHER";
  durationType: "FULL_DAY" | "HALF_DAY";
  startDate: string;
  endDate: string;
  totalDays: number;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reviewNote: string | null;
}

interface CalendarWorkItem {
  type: "task" | "ticket";
  id: number;
  referenceId: string;
  title: string;
  status: string;
  priority: string;
  progress: number;
  startDate: string | null;
  dueDate: string | null;
  completedDate: string | null;
  relation: "COMPLETED" | "OVERDUE" | "DUE" | "ACTIVE_SPAN" | "DEADLINE_MOVED";
  isDeadlineDay: boolean;
  isDeliveryDay?: boolean;
  isOverdue?: boolean;
  isOverdueCarry?: boolean;
  daysOverdue?: number;
  dayIndex?: number | null;
  totalSpanDays?: number | null;
  wasExtended?: boolean;
  originalDueDate?: string | null;
  previousDueDate?: string | null;
  extensionCount?: number;
  extensionReason?: string | null;
  pendingExtensionTo?: string | null;
  pendingExtensionReason?: string | null;
  movedToDate?: string | null;
  movedReason?: string | null;
}

interface CalendarDayWork {
  completedCount: number;
  dueCount: number;
  overdueCount: number;
  activeCount: number;
  movedCount?: number;
  items: CalendarWorkItem[];
  logs: { id: number; description: string; clientName: string | null; status: string }[];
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

function formatDuration(minutes: number) {
  const safe = Math.max(0, Math.round(minutes || 0));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function resolveDisplayStatus(status: string, coverStatus?: CoverStatus) {
  if (coverStatus === "COVERED") return { key: "COVER", label: "Cover" };
  if (coverStatus === "PARTIAL") return { key: "PARTIAL_COVER", label: "Partial Cover" };
  return { key: status, label: status.replace("_", " ") };
}

function statusPillClass(status: string) {
  switch (status) {
    case "PRESENT":
    case "APPROVED":
      return "border-emerald-400 bg-emerald-100 text-emerald-800 dark:border-emerald-500/45 dark:bg-emerald-500/20 dark:text-emerald-200";
    case "COVER":
      return "border-teal-400 bg-teal-100 text-teal-900 dark:border-teal-500/50 dark:bg-teal-500/20 dark:text-teal-200";
    case "PARTIAL_COVER":
      return "border-orange-400 bg-orange-100 text-orange-900 dark:border-orange-500/50 dark:bg-orange-500/20 dark:text-orange-200";
    case "LATE":
    case "PENDING":
    case "ON_BREAK":
      return "border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-500/45 dark:bg-amber-500/20 dark:text-amber-200";
    case "HALF_DAY":
      return "border-sky-400 bg-sky-100 text-sky-800 dark:border-sky-500/45 dark:bg-sky-500/20 dark:text-sky-200";
    case "LEAVE":
      return "border-violet-400 bg-violet-100 text-violet-800 dark:border-violet-500/45 dark:bg-violet-500/20 dark:text-violet-200";
    default:
      return "border-red-400 bg-red-100 text-red-800 dark:border-red-500/45 dark:bg-red-500/20 dark:text-red-200";
  }
}

function shortMonthDay(dateStr: string | null | undefined) {
  if (!dateStr) return "";
  const parts = String(dateStr).slice(0, 10).split("-");
  if (parts.length !== 3) return dateStr;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mIdx = Number(parts[1]) - 1;
  return `${Number(parts[2])} ${monthNames[mIdx] || parts[1]}`;
}

function calendarTileClass(
  record?: AttendanceRecord,
  holiday?: HolidayItem,
  dayBirthdays: BirthdayOccurrence[] = [],
  isWeeklyOff = false,
  isImplicitAbsent = false
) {
  if (record?.coverStatus === "COVERED") return "bg-teal-50 border-teal-400 dark:bg-teal-950/35 dark:border-teal-500/55";
  if (record?.coverStatus === "PARTIAL") return "bg-orange-50 border-orange-400 dark:bg-orange-950/35 dark:border-orange-500/55";
  if (record?.status === "PRESENT") return "bg-emerald-50 border-emerald-400 dark:bg-emerald-950/35 dark:border-emerald-500/50";
  if (record?.status === "LATE") return "bg-amber-50 border-amber-400 dark:bg-amber-950/35 dark:border-amber-500/55";
  if (record?.status === "HALF_DAY") return "bg-sky-50 border-sky-400 dark:bg-sky-950/35 dark:border-sky-500/55";
  if (record?.status === "LEAVE") return "bg-violet-50 border-violet-400 dark:bg-violet-950/35 dark:border-violet-500/55";
  if (record?.status === "ABSENT" || isImplicitAbsent) return "bg-red-50/85 border-red-300 dark:bg-red-950/30 dark:border-red-500/45";
  if (holiday && holiday.holidayType === "WEEKOFF") return "bg-slate-100 border-slate-300 dark:bg-slate-800/45 dark:border-slate-600/45";
  if (holiday) return "bg-teal-50 border-teal-400 dark:bg-teal-950/35 dark:border-teal-500/50";
  if (dayBirthdays.length > 0) return "bg-pink-50 border-pink-400 dark:bg-pink-950/35 dark:border-pink-500/50";
  if (isWeeklyOff) return "bg-slate-100 border-slate-300 dark:bg-slate-800/45 dark:border-slate-600/45";
  return "t-border-subtle t-bg-card";
}

function workModeLabel(mode: WorkMode) {
  return mode === "WFO" ? "Office" : mode === "WFH" ? "Home" : "Field";
}

function shiftMonth(monthStr: string, delta: number) {
  const [y, m] = monthStr.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function countEstimatedDays(
  startDate: string,
  endDate: string,
  durationType: "FULL_DAY" | "HALF_DAY",
  workingDaysCsv: string,
  holidaySet: Set<string>
) {
  if (!startDate || !endDate || endDate < startDate) return 0;
  if (durationType === "HALF_DAY") {
    if (startDate !== endDate || holidaySet.has(startDate)) return 0;
    const day = new Date(`${startDate}T00:00:00Z`).getUTCDay();
    return workingDaysCsv.split(",").map(Number).includes(day) ? 0.5 : 0;
  }
  const workingSet = new Set(workingDaysCsv.split(",").map(Number));
  let count = 0;
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (cursor <= end) {
    const iso = cursor.toISOString().slice(0, 10);
    if (workingSet.has(cursor.getUTCDay()) && !holidaySet.has(iso)) count += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return count;
}

export default function AttendanceWorkspace() {
  const { user } = useAuth();
  const [tab, setTab] = useState<TabKey>("overview");
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7));

  const [today, setToday] = useState<TodayData | null>(null);
  const [stats, setStats] = useState<StatsData | null>(null);
  const [calendarRecords, setCalendarRecords] = useState<AttendanceRecord[]>([]);
  const [holidays, setHolidays] = useState<HolidayItem[]>([]);
  const [birthdays, setBirthdays] = useState<BirthdayOccurrence[]>([]);
  const [calendarWorkByDate, setCalendarWorkByDate] = useState<Record<string, CalendarDayWork>>({});
  const [calendarWorkingDays, setCalendarWorkingDays] = useState("1,2,3,4,5,6");
  const [calendarTodayDate, setCalendarTodayDate] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
  );
  const [allHolidays, setAllHolidays] = useState<HolidayItem[]>([]);
  const [myBirthday, setMyBirthday] = useState("");
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [requests, setRequests] = useState<CorrectionRequest[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [balances, setBalances] = useState<LeaveBalances | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [punchBusy, setPunchBusy] = useState(false);
  const [selectedWorkMode, setSelectedWorkMode] = useState<WorkMode>("WFO");
  const [breakLabel, setBreakLabel] = useState<"SHORT" | "LUNCH">("SHORT");

  // Records filters
  const [recordSearch, setRecordSearch] = useState("");
  const [recordStatus, setRecordStatus] = useState("ALL");
  const [recordMode, setRecordMode] = useState("ALL");

  // Calendar modal
  const [modalDate, setModalDate] = useState<string | null>(null);
  const [manualStatus, setManualStatus] = useState<AttendanceStatus>("PRESENT");
  const [manualNotes, setManualNotes] = useState("");
  const [manualSaving, setManualSaving] = useState(false);

  // Correction form
  const [reqDate, setReqDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reqType, setReqType] = useState<"MISSED_CHECK_IN" | "MISSED_CHECK_OUT" | "CORRECT_SESSION">("MISSED_CHECK_IN");
  const [reqSessionId, setReqSessionId] = useState<string>("");
  const [reqCheckIn, setReqCheckIn] = useState("");
  const [reqCheckOut, setReqCheckOut] = useState("");
  const [reqReason, setReqReason] = useState("");
  const [reqFilter, setReqFilter] = useState("ALL");
  const [reqSubmitting, setReqSubmitting] = useState(false);

  // Leave form
  const [leaveStart, setLeaveStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [leaveEnd, setLeaveEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [leaveType, setLeaveType] = useState<"SICK" | "CASUAL" | "EARNED" | "PERSONAL" | "OTHER">("CASUAL");
  const [leaveDuration, setLeaveDuration] = useState<"FULL_DAY" | "HALF_DAY">("FULL_DAY");
  const [leaveReason, setLeaveReason] = useState("");
  const [leaveSubmitting, setLeaveSubmitting] = useState(false);

  // Leave impact preview (tasks, tickets, meetings, teammates on leave)
  const [leaveImpact, setLeaveImpact] = useState<{
    tasksDue: { id: number; title: string; status: string; dueDate: string }[];
    ticketsDue: { id: number; title: string; status: string; dueDate: string }[];
    meetings: { id: number; title: string; scheduledAt: string }[];
    departmentLeaves: { id: number; name: string; startDate: string; endDate: string; status: string }[];
    departmentSize: number;
  } | null>(null);
  const [leaveImpactLoading, setLeaveImpactLoading] = useState(false);

  // Check-Out EOD summary modal
  const [eodOpen, setEodOpen] = useState(false);
  const [eodText, setEodText] = useState("");
  const [eodPostToChat, setEodPostToChat] = useState(true);
  const [eodStats, setEodStats] = useState<{
    dueTodayCount: number;
    overdueCount: number;
    openTicketsCount: number;
    todaysMeetingsCount: number;
  } | null>(null);

  const canManualOverride = can(user, "attendance:manage:any");
  const timezone = today?.timezone || "Asia/Kolkata";

  const loadCore = useCallback(async (month = selectedMonth) => {
    setLoading(true);
    try {
      const [todayRes, statsRes, calRes, holRes] = await Promise.all([
        API.get<{ success: boolean; data: TodayData }>("/attendance/today"),
        API.get<{ success: boolean; data: StatsData }>("/attendance/stats", { params: { month } }),
        API.get<{
          success: boolean;
          data: {
            records: AttendanceRecord[];
            holidays: HolidayItem[];
            birthdays?: BirthdayOccurrence[];
            workByDate?: Record<string, CalendarDayWork>;
            workingDays?: string;
            todayDate?: string;
          };
        }>("/attendance/calendar", { params: { month } }),
        API.get<{ success: boolean; data: { holidays: HolidayItem[] } }>("/attendance/holidays"),
      ]);
      setToday(todayRes.data.data);
      setMyBirthday(todayRes.data.data.dateOfBirth || "");
      setSelectedWorkMode(todayRes.data.data.workMode || todayRes.data.data.preferredWorkMode || "WFO");
      setStats(statsRes.data.data);
      setCalendarRecords(calRes.data.data.records || []);
      setHolidays(calRes.data.data.holidays || []);
      setBirthdays(calRes.data.data.birthdays || []);
      setCalendarWorkByDate(calRes.data.data.workByDate || {});
      setCalendarWorkingDays(calRes.data.data.workingDays || "1,2,3,4,5,6");
      if (calRes.data.data.todayDate || todayRes.data.data.todayDate) {
        setCalendarTodayDate(calRes.data.data.todayDate || todayRes.data.data.todayDate);
      }
      setAllHolidays(holRes.data.data.holidays || []);
    } catch (error) {
      toast.error(getErr(error, "Unable to load attendance overview."));
    } finally {
      setLoading(false);
    }
  }, [selectedMonth]);

  const loadRecords = useCallback(async () => {
    try {
      const { data } = await API.get<{ success: boolean; data: { records: AttendanceRecord[] } }>("/attendance/records", {
        params: {
          month: recordSearch ? undefined : selectedMonth,
          search: recordSearch || undefined,
          status: recordStatus,
          workMode: recordMode,
        },
      });
      setRecords(data.data.records || []);
    } catch (error) {
      toast.error(getErr(error, "Unable to load attendance records."));
    }
  }, [selectedMonth, recordSearch, recordStatus, recordMode]);

  const loadRequests = useCallback(async () => {
    try {
      const { data } = await API.get<{ success: boolean; data: { requests: CorrectionRequest[] } }>("/attendance/requests", {
        params: { status: reqFilter },
      });
      setRequests(data.data.requests || []);
    } catch (error) {
      toast.error(getErr(error, "Unable to load correction requests."));
    }
  }, [reqFilter]);

  const loadLeaves = useCallback(async () => {
    try {
      const { data } = await API.get<{ success: boolean; data: { balances: LeaveBalances; leaves: LeaveRequest[] } }>("/leaves");
      setBalances(data.data.balances);
      setLeaves(data.data.leaves || []);
    } catch (error) {
      toast.error(getErr(error, "Unable to load leave records."));
    }
  }, []);

  const handleRefreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        loadCore(selectedMonth),
        loadRecords(),
        loadRequests(),
        loadLeaves(),
      ]);
      toast.success("Refreshed.");
    } finally {
      setRefreshing(false);
    }
  }, [loadCore, loadRecords, loadRequests, loadLeaves, selectedMonth]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadCore(selectedMonth);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadCore, selectedMonth]);

  useEffect(() => {
    const onExternalUpdate = () => {
      void loadCore(selectedMonth);
      if (tab === "records") void loadRecords();
    };
    window.addEventListener("attendance:updated", onExternalUpdate);
    return () => window.removeEventListener("attendance:updated", onExternalUpdate);
  }, [loadCore, loadRecords, selectedMonth, tab]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (tab === "records") void loadRecords();
      if (tab === "requests") void loadRequests();
      if (tab === "leave") void loadLeaves();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [tab, loadRecords, loadRequests, loadLeaves]);

  useEffect(() => {
    if (tab !== "leave" || !leaveStart || !leaveEnd || leaveEnd < leaveStart) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLeaveImpactLoading(true);
      try {
        const { data } = await API.get<{
          success: boolean;
          data: {
            tasksDue: { id: number; title: string; status: string; dueDate: string }[];
            ticketsDue: { id: number; title: string; status: string; dueDate: string }[];
            meetings: { id: number; title: string; scheduledAt: string }[];
            departmentLeaves: { id: number; name: string; startDate: string; endDate: string; status: string }[];
            departmentSize: number;
          };
        }>("/attendance/leave-impact", { params: { startDate: leaveStart, endDate: leaveEnd } });
        if (!cancelled) setLeaveImpact(data.data);
      } catch {
        if (!cancelled) setLeaveImpact(null);
      } finally {
        if (!cancelled) setLeaveImpactLoading(false);
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, leaveStart, leaveEnd]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const missedDate = params.get("missedDate");
    const reqTab = params.get("tab");
    if (!missedDate && reqTab !== "requests") return;
    const timer = window.setTimeout(() => {
      if (missedDate) {
        setReqDate(missedDate);
        setReqType("MISSED_CHECK_OUT");
      }
      if (reqTab === "requests" || missedDate) setTab("requests");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function runPunch(endpoint: string, payload: Record<string, unknown> = {}) {
    setPunchBusy(true);
    try {
      const { data } = await API.post<{ success: boolean; message: string; data: TodayData }>(endpoint, payload);
      setToday(data.data);
      window.dispatchEvent(new CustomEvent("attendance:updated"));
      toast.success(data.message);
      await loadCore(selectedMonth);
    } catch (error) {
      toast.error(getErr(error, "Failed to update attendance."));
    } finally {
      setPunchBusy(false);
    }
  }

  function handleCheckInClick() {
    void runPunch("/attendance/check-in", { workMode: selectedWorkMode });
  }

  async function openCheckOutEodModal() {
    setEodOpen(true);
    setEodText((prev) => prev || "Completed today's assigned work.");
    try {
      const { data } = await API.get<{
        success: boolean;
        data: {
          tasks: {
            dueTodayCount: number;
            overdueCount: number;
            openCount: number;
            todaysTasks?: { id: number; title: string; status: string }[];
          };
          tickets: { openCount: number; todaysTickets?: { id: number; title: string; status: string }[] };
          meetings: { todaysMeetingsCount: number };
        };
      }>("/attendance/dashboard-today");
      const d = data.data;
      setEodStats({
        dueTodayCount: d.tasks?.dueTodayCount || 0,
        overdueCount: d.tasks?.overdueCount || 0,
        openTicketsCount: d.tickets?.openCount || 0,
        todaysMeetingsCount: d.meetings?.todaysMeetingsCount || 0,
      });
      const doneTitles = (d.tasks?.todaysTasks || [])
        .filter((t) => ["Completed", "COMPLETED", "DONE"].includes(t.status))
        .map((t) => t.title);
      const activeTitles = (d.tasks?.todaysTasks || [])
        .filter((t) => !["Completed", "COMPLETED", "DONE"].includes(t.status))
        .map((t) => `${t.title} (${t.status.replaceAll("_", " ")})`);
      const lines: string[] = [];
      if (doneTitles.length) lines.push(`Completed: ${doneTitles.join(", ")}`);
      if (activeTitles.length) lines.push(`In progress / Due: ${activeTitles.join(", ")}`);
      if ((d.tickets?.todaysTickets || []).length) {
        lines.push(
          `Tickets: ${(d.tickets.todaysTickets || [])
            .map((t) => `${t.title} (${t.status.replaceAll("_", " ")})`)
            .join(", ")}`
        );
      }
      if (!lines.length) {
        lines.push(
          `Open tasks: ${d.tasks?.openCount || 0}, Open tickets: ${d.tickets?.openCount || 0}, Meetings today: ${d.meetings?.todaysMeetingsCount || 0}`
        );
      }
      setEodText(lines.join("\n"));
    } catch {
      // Keep default text editable if summary fetch fails.
    }
  }

  async function confirmCheckOutWithEod() {
    await runPunch("/attendance/check-out", {
      eodSummary: eodText.trim() || undefined,
      postEodToChat: eodPostToChat && Boolean(eodText.trim()),
    });
    setEodOpen(false);
  }

  async function handleSelectWorkMode(mode: WorkMode) {
    if (today?.isCheckedIn) {
      if (mode === today.workMode || punchBusy) return;
      setSelectedWorkMode(mode);
      await runPunch("/attendance/switch-mode", { workMode: mode });
      return;
    }
    setSelectedWorkMode(mode);
    try {
      await API.put("/attendance/preference", { preferredWorkMode: mode });
    } catch {
      // Preference save is best-effort for next check-in.
    }
  }

  async function handleToggleAutoCheckIn(nextValue: boolean) {
    try {
      await API.put("/attendance/preference", { autoCheckIn: nextValue });
      setToday((prev) => (prev ? { ...prev, autoCheckIn: nextValue } : prev));
      toast.success(`Auto check-in ${nextValue ? "enabled" : "disabled"}.`);
    } catch (error) {
      toast.error(getErr(error, "Could not save auto check-in preference."));
    }
  }

  async function handleSaveMyBirthday(nextDob: string) {
    setMyBirthday(nextDob);
    try {
      await API.put("/attendance/preference", { dateOfBirth: nextDob || null });
      toast.success("Birthday saved to calendar.");
      await loadCore(selectedMonth);
    } catch (error) {
      toast.error(getErr(error, "Could not save birthday."));
    }
  }

  async function handleExportCsv() {
    try {
      const response = await API.get("/attendance/export", {
        params: { month: selectedMonth, status: recordStatus, workMode: recordMode },
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.download = `attendance-${selectedMonth}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(getErr(error, "Unable to export CSV."));
    }
  }

  async function handleManualUpdate(event: React.FormEvent) {
    event.preventDefault();
    if (!modalDate) return;
    setManualSaving(true);
    try {
      await API.put("/attendance/records/manual", {
        attendanceDate: modalDate,
        status: manualStatus,
        notes: manualNotes.trim() || undefined,
      });
      toast.success("Attendance record updated.");
      setModalDate(null);
      await loadCore(selectedMonth);
    } catch (error) {
      toast.error(getErr(error, "Unable to update attendance record."));
    } finally {
      setManualSaving(false);
    }
  }

  async function handleSubmitCorrection(event: React.FormEvent) {
    event.preventDefault();
    setReqSubmitting(true);
    try {
      await API.post("/attendance/requests", {
        attendanceDate: reqDate,
        correctionType: reqType,
        sessionId: reqType === "CORRECT_SESSION" && reqSessionId ? Number(reqSessionId) : null,
        requestedCheckIn: reqCheckIn || null,
        requestedCheckOut: reqCheckOut || null,
        reason: reqReason.trim(),
      });
      toast.success("Correction request submitted.");
      setReqCheckIn("");
      setReqCheckOut("");
      setReqReason("");
      await Promise.all([loadRequests(), loadCore(selectedMonth)]);
    } catch (error) {
      toast.error(getErr(error, "Could not submit correction request."));
    } finally {
      setReqSubmitting(false);
    }
  }

  async function handleApplyLeave(event: React.FormEvent) {
    event.preventDefault();
    setLeaveSubmitting(true);
    try {
      await API.post("/leaves", {
        startDate: leaveStart,
        endDate: leaveDuration === "HALF_DAY" ? leaveStart : leaveEnd,
        leaveType,
        durationType: leaveDuration,
        reason: leaveReason.trim(),
      });
      toast.success("Leave application submitted.");
      setLeaveReason("");
      await loadLeaves();
    } catch (error) {
      toast.error(getErr(error, "Could not submit leave application."));
    } finally {
      setLeaveSubmitting(false);
    }
  }

  async function handleCancelLeave(id: number) {
    try {
      await API.delete(`/leaves/${id}`);
      toast.success("Leave application cancelled.");
      await loadLeaves();
    } catch (error) {
      toast.error(getErr(error, "Could not cancel leave application."));
    }
  }

  const holidayByDate = useMemo(() => new Map(holidays.map((h) => [h.holidayDate, h])), [holidays]);
  const birthdaysByDate = useMemo(() => {
    const map = new Map<string, BirthdayOccurrence[]>();
    for (const b of birthdays) {
      const list = map.get(b.dateStr) || [];
      list.push(b);
      map.set(b.dateStr, list);
    }
    return map;
  }, [birthdays]);
  const workingDaySet = useMemo(() => new Set(calendarWorkingDays.split(",").map(Number)), [calendarWorkingDays]);
  const requiredHolidaySet = useMemo(
    () => new Set(allHolidays.filter((h) => !h.isOptional).map((h) => h.holidayDate)),
    [allHolidays]
  );

  const calendarCells = useMemo(() => {
    const [year, month] = selectedMonth.split("-").map(Number);
    const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const totalDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const byDate = new Map(calendarRecords.map((record) => [record.attendanceDate, record]));
    const cells: {
      dateStr: string | null;
      dayNum: number | null;
      record?: AttendanceRecord;
      holiday?: HolidayItem;
      dayBirthdays: BirthdayOccurrence[];
      dayWork: CalendarDayWork | null;
      isWeeklyOff: boolean;
      isToday: boolean;
      isImplicitAbsent: boolean;
    }[] = [];
    for (let i = 0; i < firstWeekday; i += 1) {
      cells.push({
        dateStr: null,
        dayNum: null,
        dayBirthdays: [],
        dayWork: null,
        isWeeklyOff: false,
        isToday: false,
        isImplicitAbsent: false,
      });
    }
    for (let day = 1; day <= totalDays; day += 1) {
      const dateStr = `${selectedMonth}-${String(day).padStart(2, "0")}`;
      const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
      const record = byDate.get(dateStr);
      const holiday = holidayByDate.get(dateStr);
      const dayBirthdays = birthdaysByDate.get(dateStr) || [];
      const isWeeklyOff = !workingDaySet.has(weekday);
      const isSelfBirthdayOff = dayBirthdays.some((b) => b.isSelf);
      const isNonWorking = Boolean(
        isWeeklyOff || (holiday && !holiday.isOptional) || isSelfBirthdayOff
      );
      const isToday = dateStr === calendarTodayDate;
      const isImplicitAbsent = Boolean(
        !record &&
          dateStr < calendarTodayDate &&
          !isNonWorking
      );
      cells.push({
        dateStr,
        dayNum: day,
        record,
        holiday,
        dayBirthdays,
        dayWork: calendarWorkByDate[dateStr] || null,
        isWeeklyOff,
        isToday,
        isImplicitAbsent,
      });
    }
    return cells;
  }, [selectedMonth, calendarRecords, holidayByDate, birthdaysByDate, calendarWorkByDate, workingDaySet, calendarTodayDate]);

  const modalRecord = useMemo(
    () => calendarRecords.find((record) => record.attendanceDate === modalDate) || null,
    [calendarRecords, modalDate]
  );
  const modalHoliday = modalDate ? holidayByDate.get(modalDate) || null : null;
  const modalBirthdays = useMemo(
    () => (modalDate ? birthdaysByDate.get(modalDate) || [] : []),
    [birthdaysByDate, modalDate]
  );
  const modalDayWork = modalDate ? calendarWorkByDate[modalDate] || null : null;

  const sessionsForReqDate = useMemo(() => {
    const match = calendarRecords.find((record) => record.attendanceDate === reqDate);
    if (match?.sessions?.length) return match.sessions.filter((s) => s.sessionType !== "BREAK");
    if (today?.todayDate === reqDate) return today.sessions.filter((s) => s.sessionType !== "BREAK");
    return [];
  }, [calendarRecords, reqDate, today]);

  const estimatedLeaveDays = countEstimatedDays(
    leaveStart,
    leaveDuration === "HALF_DAY" ? leaveStart : leaveEnd,
    leaveDuration,
    today?.settings?.workingDays || "1,2,3,4,5",
    requiredHolidaySet
  );

  return (
    <section className="dashboard-page !gap-3.5">
      {/* Compact Page Header */}
      <div className="dashboard-page-header flex-wrap !gap-3">
        <div>
          <h1 className="dashboard-page-title">Attendance & Leave</h1>
          <p className="dashboard-page-subtitle">
            Shift: {today?.settings?.shiftName || "Default"} ({today?.settings?.officeStartTime || "09:30"}–{today?.settings?.officeEndTime || "17:30"}) · {timezone}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            aria-label="Selected month"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
          />
          <button type="button" onClick={() => void handleExportCsv()} className="work-item-create-button !min-h-[34px] !text-xs">
            Export CSV
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshAll()}
            className="work-item-create-button !min-h-[34px] !text-xs"
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {/* Compact Sub-tabs */}
      <div className="flex flex-wrap gap-1.5 border-b t-border-subtle pb-2.5" role="tablist" aria-label="Attendance sections">
        {(
          [
            ["overview", "Overview"],
            ["calendar", "Calendar"],
            ["records", "Records"],
            ["requests", `Corrections${stats?.pendingRequestsCount ? ` (${stats.pendingRequestsCount})` : ""}`],
            ["leave", "Leave & Holidays"],
          ] as [TabKey, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${tab === key ? "is-primary" : ""}`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && !today ? (
        <p className="p-4 text-sm t-text-muted" role="status">Loading attendance…</p>
      ) : (
        <>
          {/* OVERVIEW TAB */}
          {tab === "overview" && today && (
            <div className="space-y-3.5">
              {today.missedCheckOut && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-2.5 text-xs">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-amber-600 dark:text-amber-400">
                      ⚠ Missed Check-out on {today.missedCheckOut.date}
                    </p>
                    <p className="t-text-secondary">
                      Your previous session was auto-closed so today starts fresh. Submit a missed check-out correction for {today.missedCheckOut.date}.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setReqDate(today.missedCheckOut!.date);
                      setReqType("MISSED_CHECK_OUT");
                      setTab("requests");
                    }}
                    className="work-item-create-button is-primary !min-h-[30px] !px-3 !text-xs"
                  >
                    Request Correction
                  </button>
                </div>
              )}

              {/* Compact Today Action Strip */}
              <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide t-text-muted">Today · {today.todayDate}</span>
                      {(() => {
                        const badge = today.isOnBreak
                          ? { key: "ON_BREAK", label: "ON BREAK" }
                          : resolveDisplayStatus(today.status, today.coverStatus);
                        return (
                          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusPillClass(badge.key)}`}>
                            {badge.label}
                          </span>
                        );
                      })()}
                      <span className="rounded-full border t-border-subtle px-2 py-0.5 text-[11px] font-medium t-text-secondary">
                        {today.workModesSummary && today.workModesSummary.includes("+")
                          ? today.workModesSummary
                          : workModeLabel(today.workMode)}
                      </span>
                      {today.isCompOffEligible && (
                        <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-500">
                          Comp-Off Eligible
                        </span>
                      )}
                      {today.holiday && (
                        <span className="rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2 py-0.5 text-[11px] text-indigo-400">
                          {today.holiday.holidayType === "FESTIVAL" ? "🎉 " : ""}Holiday: {today.holiday.name}
                        </span>
                      )}
                      {today.todaysBirthdays && today.todaysBirthdays.length > 0 && (
                        <span className="rounded-full border border-pink-500/35 bg-pink-500/15 px-2 py-0.5 text-[11px] text-pink-400">
                          🎂 {today.todaysBirthdays.map((b) => (b.isSelf ? "Your Birthday!" : `${b.name}'s Birthday`)).join(", ")}
                        </span>
                      )}
                    </div>
                    <p className="text-xs t-text-muted">
                      {today.isOnBreak
                        ? `Break active (${today.activeBreakLabel || "SHORT"}) — switch mode or click Resume Work when back.`
                        : today.isCheckedIn
                          ? "You are clocked in. Switch Office/Home/Field anytime without checking out, take a break, or Check Out."
                          : "Choose Office, Home, or Field mode and click Check In to start your day."}
                    </p>
                  </div>

                  {/* Punch Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border t-border-subtle p-0.5 bg-[var(--surface-input)]">
                      {(["WFO", "WFH", "FIELD"] as WorkMode[]).map((mode) => {
                        const activeMode = today.isCheckedIn ? today.workMode : selectedWorkMode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            disabled={punchBusy}
                            onClick={() => void handleSelectWorkMode(mode)}
                            title={today.isCheckedIn ? `Switch to ${workModeLabel(mode)} without checking out` : `Select ${workModeLabel(mode)}`}
                            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                              activeMode === mode
                                ? "bg-[var(--accent)] text-white"
                                : "t-text-secondary hover:t-text-primary"
                            }`}
                          >
                            {workModeLabel(mode)}
                          </button>
                        );
                      })}
                    </div>

                    {!today.isCheckedIn && (
                      <button
                        type="button"
                        disabled={punchBusy}
                        onClick={handleCheckInClick}
                        className="work-item-create-button is-primary !min-h-[34px] !text-xs"
                      >
                        {punchBusy ? "Saving…" : "Check In"}
                      </button>
                    )}

                    {today.isCheckedIn && !today.isOnBreak && (
                      <>
                        <select
                          aria-label="Break type"
                          value={breakLabel}
                          onChange={(e) => setBreakLabel(e.target.value as "SHORT" | "LUNCH")}
                          className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2 py-1.5 text-xs t-text-primary"
                        >
                          <option value="SHORT">Short Break</option>
                          <option value="LUNCH">Lunch Break</option>
                        </select>
                        <button
                          type="button"
                          disabled={punchBusy}
                          onClick={() => void runActionBreakStart()}
                          className="work-item-create-button !min-h-[34px] !text-xs"
                        >
                          Take Break
                        </button>
                        <button
                          type="button"
                          disabled={punchBusy}
                          onClick={() => void openCheckOutEodModal()}
                          className="work-item-create-button !min-h-[34px] !text-xs !border-red-500/40 !bg-red-600 !text-white"
                        >
                          Check Out
                        </button>
                      </>
                    )}

                    {today.isCheckedIn && today.isOnBreak && (
                      <>
                        <button
                          type="button"
                          disabled={punchBusy}
                          onClick={() => void runPunch("/attendance/break/end")}
                          className="work-item-create-button is-primary !min-h-[34px] !text-xs"
                        >
                          Resume Work
                        </button>
                        <button
                          type="button"
                          disabled={punchBusy}
                          onClick={() => void openCheckOutEodModal()}
                          className="work-item-create-button !min-h-[34px] !text-xs !border-red-500/40 !text-red-500"
                        >
                          Check Out
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* 4-Cell Compact Metrics Strip */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border t-border-subtle px-3 py-2">
                    <p className="text-[11px] t-text-muted">First In</p>
                    <p className="text-sm font-semibold t-text-primary">{formatTime(today.firstCheckInAt, timezone)}</p>
                  </div>
                  <div className="rounded-lg border t-border-subtle px-3 py-2">
                    <p className="text-[11px] t-text-muted">Last Out</p>
                    <p className="text-sm font-semibold t-text-primary">{formatTime(today.lastCheckOutAt, timezone)}</p>
                  </div>
                  <div className="rounded-lg border t-border-subtle px-3 py-2">
                    <p className="text-[11px] t-text-muted">Net Work Today</p>
                    <p className="text-sm font-semibold text-emerald-500">{formatDuration(today.totalMinutes)}</p>
                  </div>
                  <div className="rounded-lg border t-border-subtle px-3 py-2">
                    <p className="text-[11px] t-text-muted">Break Time</p>
                    <p className="text-sm font-semibold text-amber-500">{formatDuration(today.breakMinutes)}</p>
                  </div>
                </div>

                {today.lateByMinutes !== undefined && today.lateByMinutes > 0 && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
                      today.coverStatus === "COVERED"
                        ? "border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-200"
                        : today.coverStatus === "PARTIAL"
                          ? "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-200"
                          : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-200"
                    }`}
                  >
                    <span>
                      {today.coverStatus === "COVERED" ? (
                        <>
                          <strong>Cover Complete:</strong> {today.lateByMinutes}m late fully covered ({formatDuration(today.totalMinutes)} worked
                          {today.overtimeMinutes > 0 ? ` · +${formatDuration(today.overtimeMinutes)} OT` : ""}).
                        </>
                      ) : today.coverStatus === "PARTIAL" ? (
                        <>
                          <strong>Partial Cover ({today.lateCoveredMinutes || 0}m / {today.lateByMinutes}m):</strong>{" "}
                          {today.remainingCoverMinutes || 0}m short —{" "}
                          {today.suggestedCoverOutAt
                            ? `stay or work from home till ~${formatTime(today.suggestedCoverOutAt, timezone)} to mark Cover.`
                            : "complete remaining minutes via late sitting or WFH."}
                        </>
                      ) : (
                        <>
                          <strong>Late by {today.lateByMinutes}m:</strong>{" "}
                          {today.remainingCoverMinutes && today.remainingCoverMinutes > 0
                            ? `${formatDuration(today.remainingCoverMinutes)} remaining${
                                today.suggestedCoverOutAt ? ` (till ~${formatTime(today.suggestedCoverOutAt, timezone)})` : ""
                              } via late sitting or WFH to cover.`
                            : "Not eligible for cover."}
                        </>
                      )}
                    </span>
                    <span className="font-semibold">
                      {today.coverStatus === "COVERED"
                        ? "Cover"
                        : today.coverStatus === "PARTIAL"
                          ? `${today.lateCoveredMinutes || 0}m/${today.lateByMinutes}m`
                          : `-${today.remainingCoverMinutes || today.lateByMinutes}m`}
                    </span>
                  </div>
                )}
              </div>

              {/* Compact Monthly KPIs & Productivity (no monthly working hours) */}
              {stats && (
                <>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
                      <p className="text-xs t-text-muted">Attendance Rate</p>
                      <div className="mt-1 flex items-baseline justify-between">
                        <span className="text-xl font-bold t-text-primary">{stats.attendanceRate}%</span>
                        <span className="text-[11px] t-text-muted">{stats.attendedDays}/{stats.eligibleWorkingDays} working days</span>
                      </div>
                    </div>
                    <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
                      <p className="text-xs t-text-muted">Punctuality &amp; Cover Pool</p>
                      <div className="mt-1 flex items-baseline justify-between gap-2">
                        <span className="text-xl font-bold t-text-primary">{stats.onTimeCheckIns}/{stats.attendedWithCheckIn}</span>
                        <span className="text-[11px] t-text-muted">
                          {stats.coverCount || 0} cover · {stats.partialCoverCount || 0} partial · {stats.lateCount} late
                        </span>
                      </div>
                      {stats.coverMinutePoolEnabled !== false && (
                        <p className="mt-1 text-[11px] t-text-muted">
                          Pool Balance:{" "}
                          <strong className={(stats.netMinuteBalance ?? 0) >= 0 ? "text-teal-500" : "text-amber-500"}>
                            {(stats.netMinuteBalance ?? 0) >= 0 ? "+" : "-"}
                            {formatDuration(Math.abs(stats.netMinuteBalance ?? 0))}
                          </strong>{" "}
                          (+{formatDuration(stats.totalOvertimeMinutes || 0)} OT / -{formatDuration(stats.totalDeficitMinutes || 0)} short)
                        </p>
                      )}
                    </div>
                    <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
                      <p className="text-xs t-text-muted">Work Output ({stats.month})</p>
                      <div className="mt-1 flex items-center gap-3 text-xs">
                        <span><strong className="text-sm t-text-primary">{stats.productivity?.tasksCompleted ?? 0}</strong> Tasks</span>
                        <span><strong className="text-sm t-text-primary">{stats.productivity?.ticketsResolved ?? 0}</strong> Tickets</span>
                        <span><strong className="text-sm t-text-primary">{stats.productivity?.meetingsAttended ?? 0}</strong> Meetings</span>
                      </div>
                    </div>
                  </div>

                  {/* Compact Bottom Grid: Today Timeline & Preferences + Month Breakdown */}
                  <div className="grid gap-3.5 lg:grid-cols-2">
                    <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h2 className="text-sm font-semibold t-text-primary">Today&apos;s Timeline</h2>
                        <span className="text-[11px] t-text-muted">{today.sessions.length} session(s)</span>
                      </div>
                      {today.sessions.length === 0 ? (
                        <p className="text-xs t-text-muted py-3">No sessions recorded today yet.</p>
                      ) : (
                        <ul className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                          {today.sessions.map((s) => (
                            <li key={s.id} className="flex items-center justify-between rounded-lg border t-border-subtle px-2.5 py-1.5 text-xs">
                              <span className="font-medium t-text-primary">
                                <span className={s.sessionType === "BREAK" ? "text-amber-500" : "text-emerald-500"}>●</span>{" "}
                                {s.sessionType === "BREAK" ? `Break (${s.breakLabel || "Short"})` : `Work (${workModeLabel(s.workMode)})`}
                              </span>
                              <span className="t-text-muted">
                                {formatTime(s.checkInAt, timezone)}–{s.checkOutAt ? formatTime(s.checkOutAt, timezone) : "Now"} · {formatDuration(s.durationMinutes)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <label className="flex items-center gap-2 rounded-lg border t-border-subtle px-2.5 py-2 cursor-pointer text-xs">
                        <input
                          type="checkbox"
                          checked={today.autoCheckIn}
                          onChange={(e) => void handleToggleAutoCheckIn(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[var(--accent)]"
                        />
                        <span className="t-text-secondary">Auto check-in on first daily visit</span>
                      </label>
                      <label className="flex items-center justify-between gap-2 rounded-lg border t-border-subtle px-2.5 py-1.5 text-xs">
                        <span className="t-text-secondary">🎂 My Birthday</span>
                        <input
                          type="date"
                          aria-label="My Birthday"
                          value={myBirthday}
                          onChange={(e) => void handleSaveMyBirthday(e.target.value)}
                          className="rounded border t-border-subtle bg-[var(--surface-input)] px-2 py-0.5 text-[11px] t-text-primary"
                        />
                      </label>
                    </div>

                    <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <h2 className="text-sm font-semibold t-text-primary">Month Breakdown</h2>
                        <span className="text-[11px] t-text-muted">{stats.totalWorkingDays} work days · {stats.holidaysCount} holidays</span>
                      </div>
                      <div className="space-y-2 pt-1">
                        {(
                          [
                            ["PRESENT", "On-Time", "bg-emerald-500"],
                            ["COVER", "Cover", "bg-teal-500"],
                            ["PARTIAL_COVER", "Partial Cover", "bg-orange-500"],
                            ["LATE", "Late", "bg-amber-500"],
                            ["HALF_DAY", "Half Day", "bg-sky-500"],
                            ["LEAVE", "Leave", "bg-violet-500"],
                            ["ABSENT", "Absent", "bg-red-500"],
                          ] as [string, string, string][]
                        ).map(([key, label, barColor]) => {
                          const count = stats.monthlyDistribution[key] || 0;
                          const total = Math.max(1, Object.values(stats.monthlyDistribution).reduce((a, b) => a + b, 0));
                          const pct = Math.round((count / total) * 100);
                          return (
                            <div key={key} className="space-y-0.5">
                              <div className="flex justify-between text-[11px]">
                                <span className="t-text-secondary">{label}</span>
                                <span className="t-text-muted">{count}d ({pct}%)</span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-slate-500/15 overflow-hidden">
                                <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* CALENDAR TAB */}
          {tab === "calendar" && (
            <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b t-border-subtle pb-2">
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={() => setSelectedMonth((m) => shiftMonth(m, -1))} className="work-item-create-button !min-h-[30px] !px-2.5 !text-xs">
                    ← Prev
                  </button>
                  <span className="px-2 text-xs font-semibold t-text-primary">{selectedMonth}</span>
                  <button type="button" onClick={() => setSelectedMonth((m) => shiftMonth(m, 1))} className="work-item-create-button !min-h-[30px] !px-2.5 !text-xs">
                    Next →
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold t-text-muted">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                  <div key={d}>{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {calendarCells.map((cell, idx) =>
                  cell.dateStr === null ? (
                    <div key={`empty-${idx}`} className="min-h-[96px] rounded-lg bg-slate-500/5" />
                  ) : (
                    <button
                      key={cell.dateStr}
                      type="button"
                      onClick={() => {
                        setModalDate(cell.dateStr);
                        setManualStatus(cell.record?.status || "PRESENT");
                        setManualNotes(cell.record?.notes || "");
                      }}
                      className={`min-h-[96px] rounded-lg border p-1.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 hover:ring-2 hover:ring-sky-500/60 transition-all flex flex-col justify-between gap-1 ${calendarTileClass(
                        cell.record,
                        cell.holiday,
                        cell.dayBirthdays,
                        cell.isWeeklyOff,
                        cell.isImplicitAbsent
                      )} ${cell.isToday ? "ring-2 ring-sky-500/80 ring-offset-1 ring-offset-[var(--surface-card)]" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1">
                          <span className="text-xs font-bold t-text-primary">{cell.dayNum}</span>
                          {cell.isToday && (
                            <span className="rounded bg-sky-600 px-1 py-0.2 text-[8px] font-bold uppercase text-white">
                              Today
                            </span>
                          )}
                        </div>
                        {cell.record ? (
                          (() => {
                            const badge = resolveDisplayStatus(cell.record.status, cell.record.coverStatus);
                            return (
                              <span className={`rounded px-1 py-0.5 text-[9px] font-bold border ${statusPillClass(badge.key)}`}>
                                {badge.label}
                              </span>
                            );
                          })()
                        ) : cell.isImplicitAbsent ? (
                          <span className="rounded border border-red-400 bg-red-100 px-1 py-0.5 text-[9px] font-bold text-red-800 dark:border-red-500/45 dark:bg-red-500/20 dark:text-red-200">
                            ABSENT
                          </span>
                        ) : cell.holiday ? (
                          cell.holiday.holidayType === "WEEKOFF" ? (
                            <span className="rounded border border-slate-400 bg-slate-200 px-1 py-0.5 text-[9px] font-semibold text-slate-800 dark:border-slate-500/50 dark:bg-slate-700/60 dark:text-slate-200">
                              SAT OFF
                            </span>
                          ) : (
                            <span className="rounded border border-teal-400 bg-teal-100 px-1 py-0.5 text-[9px] font-semibold text-teal-800 dark:border-teal-500/45 dark:bg-teal-500/20 dark:text-teal-200">
                              {cell.holiday.holidayType === "FESTIVAL" ? "FEST" : "HOL"}
                            </span>
                          )
                        ) : cell.isWeeklyOff ? (
                          <span className="rounded border border-slate-400 bg-slate-200 px-1 py-0.5 text-[9px] font-semibold text-slate-800 dark:border-slate-500/50 dark:bg-slate-700/60 dark:text-slate-200">
                            OFF
                          </span>
                        ) : null}
                      </div>
                      <div className="space-y-1">
                        {cell.holiday && (
                          <p
                            className={`text-[10px] font-semibold truncate ${
                              cell.holiday.holidayType === "WEEKOFF"
                                ? "text-slate-700 dark:text-slate-300"
                                : "text-teal-800 dark:text-teal-200"
                            }`}
                            title={cell.holiday.name}
                          >
                            {cell.holiday.name}
                          </p>
                        )}
                        {cell.dayBirthdays.length > 0 && (
                          <p
                            className="text-[10px] font-semibold text-pink-700 dark:text-pink-300 truncate"
                            title={cell.dayBirthdays.map((b) => `${b.name}'s Birthday`).join(", ")}
                          >
                            Birthday: {cell.dayBirthdays.map((b) => (b.isSelf ? "You" : b.name)).join(", ")}
                          </p>
                        )}
                        {cell.record?.firstCheckInAt && (
                          <div className="space-y-0.5">
                            <p className="text-[10px] font-semibold t-text-primary truncate">
                              {formatTime(cell.record.firstCheckInAt, timezone)}
                              {cell.record.lastCheckOutAt ? `–${formatTime(cell.record.lastCheckOutAt, timezone)}` : ""} ·{" "}
                              {formatDuration(cell.record.totalMinutes)}
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {cell.record.workModesSummary && cell.record.workModesSummary.includes("+") && (
                                <span className="rounded border border-sky-400/50 bg-sky-500/10 px-1 text-[8px] font-semibold text-sky-700 dark:text-sky-300">
                                  {cell.record.workModesSummary}
                                </span>
                              )}
                              {cell.record.coverStatus === "COVERED" && (cell.record.lateCoveredMinutes || 0) > 0 && (
                                <span className="rounded bg-teal-500/15 px-1 text-[8px] font-semibold text-teal-700 dark:text-teal-300">
                                  {cell.record.lateCoveredMinutes}m covered
                                </span>
                              )}
                              {cell.record.coverStatus === "PARTIAL" && (
                                <span className="rounded bg-orange-500/15 px-1 text-[8px] font-semibold text-orange-700 dark:text-orange-300">
                                  {cell.record.lateCoveredMinutes || 0}m/{cell.record.lateByMinutes || 0}m · -{cell.record.deficitMinutes || 0}m
                                </span>
                              )}
                              {(cell.record.coverStatus === "NONE" || cell.record.coverStatus === "UNCOVERED" || !cell.record.coverStatus) &&
                                (cell.record.deficitMinutes || 0) > 0 && (
                                  <span className="rounded bg-red-500/15 px-1 text-[8px] font-semibold text-red-700 dark:text-red-300">
                                    -{cell.record.deficitMinutes}m short
                                  </span>
                                )}
                              {(cell.record.overtimeMinutes || 0) > 0 && (
                                <span className="rounded bg-emerald-500/15 px-1 text-[8px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  +{cell.record.overtimeMinutes}m OT
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                        {cell.dayWork && cell.dayWork.items.length > 0 ? (
                          <div className="space-y-1 pt-0.5">
                            {cell.dayWork.items.slice(0, 2).map((item) => {
                              const chipClass =
                                item.relation === "OVERDUE"
                                  ? "border-red-400 bg-white/95 text-red-900 dark:border-red-500/60 dark:bg-zinc-900/90 dark:text-red-200"
                                  : item.relation === "DUE"
                                    ? "border-orange-500 bg-orange-100 text-orange-950 border-l-2 border-l-orange-600 dark:border-orange-500/70 dark:bg-orange-950/75 dark:text-orange-100"
                                    : item.relation === "DEADLINE_MOVED"
                                      ? "border-dashed border-violet-400 bg-violet-100 text-violet-950 dark:border-violet-500/60 dark:bg-violet-950/70 dark:text-violet-100"
                                      : item.relation === "COMPLETED"
                                        ? "border-emerald-400 bg-white/95 text-emerald-900 dark:border-emerald-500/55 dark:bg-zinc-900/90 dark:text-emerald-200"
                                        : "border-sky-400 bg-sky-100 text-sky-950 dark:border-sky-500/55 dark:bg-sky-950/70 dark:text-sky-100";

                              const chipTag =
                                item.relation === "OVERDUE"
                                  ? item.daysOverdue ? `${item.daysOverdue}d Late` : "Overdue"
                                  : item.relation === "DUE"
                                    ? cell.isToday
                                      ? "Deliver Today"
                                      : "Delivery"
                                    : item.relation === "DEADLINE_MOVED"
                                      ? `Ext to ${shortMonthDay(item.movedToDate || item.dueDate)}`
                                      : item.relation === "COMPLETED"
                                        ? item.isDeliveryDay || item.isDeadlineDay
                                          ? "Delivered"
                                          : "Done"
                                        : item.dayIndex && item.totalSpanDays && item.totalSpanDays > 1
                                          ? `Day ${item.dayIndex}/${item.totalSpanDays}`
                                          : "Working";

                              const tipParts = [
                                item.title,
                                `(${item.referenceId})`,
                                item.relation === "DUE" ? "Delivery Day" : item.relation === "OVERDUE" ? `Overdue ${item.daysOverdue || 1}d` : "",
                                item.wasExtended && item.originalDueDate ? `Extended from ${item.originalDueDate} to ${item.dueDate}` : "",
                                item.pendingExtensionTo ? `Extension requested to ${item.pendingExtensionTo}` : "",
                              ].filter(Boolean);

                              return (
                                <div
                                  key={`${item.type}-${item.id}-${item.relation}`}
                                  title={tipParts.join(" · ")}
                                  className={`rounded border px-1.5 py-0.5 text-[9px] leading-tight shadow-2xs ${chipClass}`}
                                >
                                  <div className="flex items-center justify-between gap-1 font-bold">
                                    <span className="truncate">{chipTag}</span>
                                    {item.wasExtended && item.relation !== "DEADLINE_MOVED" && (
                                      <span className="shrink-0 rounded bg-violet-200 px-1 text-[8px] font-bold text-violet-900 dark:bg-violet-500/35 dark:text-violet-100">
                                        Ext
                                      </span>
                                    )}
                                    {!item.wasExtended && item.pendingExtensionTo && (
                                      <span className="shrink-0 rounded bg-amber-200 px-1 text-[8px] font-bold text-amber-900 dark:bg-amber-500/35 dark:text-amber-100">
                                        Ext Req
                                      </span>
                                    )}
                                  </div>
                                  <p className="truncate font-semibold">{item.title}</p>
                                </div>
                              );
                            })}
                            {cell.dayWork.items.length > 2 && (
                              <p className="text-[9px] font-bold t-text-primary">
                                +{cell.dayWork.items.length - 2} more
                              </p>
                            )}
                          </div>
                        ) : cell.record?.notes ? (
                          <p className="text-[10px] t-text-secondary truncate" title={cell.record.notes}>
                            {cell.record.notes}
                          </p>
                        ) : null}
                      </div>
                    </button>
                  )
                )}
              </div>
            </div>
          )}

          {/* RECORDS TAB */}
          {tab === "records" && (
            <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    placeholder="Search date (YYYY-MM-DD)…"
                    value={recordSearch}
                    onChange={(e) => setRecordSearch(e.target.value)}
                    className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                  />
                  <select
                    aria-label="Filter status"
                    value={recordStatus}
                    onChange={(e) => setRecordStatus(e.target.value)}
                    className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                  >
                    <option value="ALL">All Status</option>
                    <option value="PRESENT">Present</option>
                    <option value="LATE">Late</option>
                    <option value="HALF_DAY">Half Day</option>
                    <option value="LEAVE">Leave</option>
                    <option value="ABSENT">Absent</option>
                  </select>
                  <select
                    aria-label="Filter work mode"
                    value={recordMode}
                    onChange={(e) => setRecordMode(e.target.value)}
                    className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                  >
                    <option value="ALL">All Modes</option>
                    <option value="WFO">Office (WFO)</option>
                    <option value="WFH">Home (WFH)</option>
                    <option value="FIELD">Field</option>
                  </select>
                </div>
                <span className="text-xs t-text-muted">{records.length} record(s)</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b t-border-subtle t-text-muted">
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Mode</th>
                      <th className="py-2 pr-3">In / Out</th>
                      <th className="py-2 pr-3">Net Work</th>
                      <th className="py-2 pr-3">Break</th>
                      <th className="py-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {records.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-5 text-center t-text-muted">
                          No attendance records match your filters.
                        </td>
                      </tr>
                    ) : (
                      records.map((rec) => {
                        const breakSessions = (rec.sessions || []).filter((s) => s.sessionType === "BREAK");
                        const breakMins = rec.liveBreakMinutes ?? rec.breakMinutes ?? 0;
                        const netWorkMins = rec.liveTotalMinutes ?? rec.totalMinutes ?? 0;
                        return (
                        <tr key={rec.id}>
                          <td className="py-2 pr-3 font-medium t-text-primary">{rec.attendanceDate}</td>
                          <td className="py-2 pr-3">
                            {(() => {
                              const badge = resolveDisplayStatus(rec.status, rec.coverStatus);
                              return (
                                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClass(badge.key)}`}>
                                  {badge.label}
                                </span>
                              );
                            })()}
                            {rec.coverStatus === "COVERED" && (rec.lateCoveredMinutes || 0) > 0 && (
                              <span className="ml-1 text-[10px] text-teal-500">({rec.lateCoveredMinutes}m covered)</span>
                            )}
                            {rec.coverStatus === "PARTIAL" && (
                              <span className="ml-1 text-[10px] text-orange-500">
                                ({rec.lateCoveredMinutes || 0}m/{rec.lateByMinutes || 0}m · -{rec.deficitMinutes || 0}m)
                              </span>
                            )}
                            {rec.isEarlyOut && <span className="ml-1 text-[10px] text-amber-500">Early Out</span>}
                          </td>
                          <td className="py-2 pr-3 t-text-secondary">
                            {rec.workModesSummary && rec.workModesSummary.includes("+")
                              ? rec.workModesSummary
                              : workModeLabel(rec.workMode || "WFO")}
                          </td>
                          <td className="py-2 pr-3 t-text-secondary">
                            {formatTime(rec.firstCheckInAt, timezone)} – {formatTime(rec.lastCheckOutAt, timezone)}
                          </td>
                          <td className="py-2 pr-3 font-medium t-text-primary">{formatDuration(netWorkMins)}</td>
                          <td className="py-2 pr-3 t-text-secondary">
                            <span className="font-medium t-text-primary">{formatDuration(breakMins)}</span>
                            {breakSessions.length > 0 && (
                              <span className="block text-[10px] t-text-muted">
                                {breakSessions
                                  .map(
                                    (b) =>
                                      `${b.breakLabel === "LUNCH" ? "Lunch" : "Short"} (${formatTime(b.checkInAt, timezone)}–${b.checkOutAt ? formatTime(b.checkOutAt, timezone) : "Now"})`
                                  )
                                  .join(", ")}
                              </span>
                            )}
                          </td>
                          <td className="py-2 t-text-muted">{rec.notes || "—"}</td>
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* CORRECTION REQUESTS TAB */}
          {tab === "requests" && (
            <div className="grid gap-4 lg:grid-cols-2">
              <form onSubmit={(e) => void handleSubmitCorrection(e)} className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                <h2 className="text-sm font-semibold t-text-primary">Request Attendance Correction</h2>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="text-xs t-text-secondary">
                    Date
                    <input
                      type="date"
                      required
                      value={reqDate}
                      onChange={(e) => setReqDate(e.target.value)}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs t-text-secondary">
                    Type
                    <select
                      value={reqType}
                      onChange={(e) => setReqType(e.target.value as typeof reqType)}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                    >
                      <option value="MISSED_CHECK_IN">Missed check-in</option>
                      <option value="MISSED_CHECK_OUT">Missed check-out</option>
                      <option value="CORRECT_SESSION">Correct existing session</option>
                    </select>
                  </label>
                </div>

                {reqType === "CORRECT_SESSION" && (
                  <label className="block text-xs t-text-secondary">
                    Work session
                    <select
                      value={reqSessionId}
                      onChange={(e) => setReqSessionId(e.target.value)}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                    >
                      <option value="">Latest session on {reqDate}</option>
                      {sessionsForReqDate.map((sess, idx) => (
                        <option key={sess.id} value={sess.id}>
                          Session {idx + 1}: {formatTime(sess.checkInAt, timezone)} – {sess.checkOutAt ? formatTime(sess.checkOutAt, timezone) : "Open"}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div className="grid gap-2.5 sm:grid-cols-2">
                  {(reqType === "MISSED_CHECK_IN" || reqType === "CORRECT_SESSION") && (
                    <label className="text-xs t-text-secondary">
                      Check-in time
                      <input
                        type="time"
                        required={reqType === "MISSED_CHECK_IN"}
                        value={reqCheckIn}
                        onChange={(e) => setReqCheckIn(e.target.value)}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      />
                    </label>
                  )}
                  {(reqType === "MISSED_CHECK_OUT" || reqType === "CORRECT_SESSION") && (
                    <label className="text-xs t-text-secondary">
                      Check-out time
                      <input
                        type="time"
                        required={reqType === "MISSED_CHECK_OUT"}
                        value={reqCheckOut}
                        onChange={(e) => setReqCheckOut(e.target.value)}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      />
                    </label>
                  )}
                </div>

                <label className="block text-xs t-text-secondary">
                  Reason
                  <textarea
                    required
                    minLength={3}
                    rows={2}
                    placeholder="Reason for correction…"
                    value={reqReason}
                    onChange={(e) => setReqReason(e.target.value)}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                  />
                </label>
                <button type="submit" disabled={reqSubmitting} className="work-item-create-button is-primary !min-h-[34px] !text-xs">
                  {reqSubmitting ? "Submitting…" : "Submit Request"}
                </button>
              </form>

              <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold t-text-primary">My Correction Requests</h2>
                  <select
                    aria-label="Filter correction status"
                    value={reqFilter}
                    onChange={(e) => setReqFilter(e.target.value)}
                    className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
                  >
                    <option value="ALL">All</option>
                    <option value="PENDING">Pending</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </div>

                {requests.length === 0 ? (
                  <p className="text-xs t-text-muted">No correction requests found.</p>
                ) : (
                  <ul className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {requests.map((item) => (
                      <li key={item.id} className="rounded-lg border t-border-subtle p-2.5 space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold t-text-primary">
                            {item.attendanceDate} · {item.correctionType.replaceAll("_", " ")}
                          </span>
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClass(item.status)}`}>
                            {item.status}
                          </span>
                        </div>
                        <p className="t-text-muted">{item.reason}</p>
                        {item.reviewNote && <p className="text-[var(--accent)]">Note: {item.reviewNote}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* LEAVE & HOLIDAYS TAB */}
          {tab === "leave" && (
            <div className="space-y-3.5">
              {balances && balances.configured === false && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                  Leave quotas have not been configured by your Manager yet. Once set in{" "}
                  <strong>Team Attendance → Leaves</strong> or <strong>Settings</strong>, your Sick, Monthly Casual, and auto-accrued Earned Leaves will appear here.
                </div>
              )}
              {balances && (
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xs font-semibold t-text-muted">Sick Leave</span>
                      <span className="text-lg font-bold t-text-primary">{balances.remaining.SICK} left</span>
                    </div>
                    <p className="mt-1 text-[11px] t-text-muted">
                      Manager Quota: {balances.quotas.SICK} · Used: {balances.used.SICK || 0} · Pending: {balances.pending.SICK || 0}
                    </p>
                  </div>
                  <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xs font-semibold t-text-muted">Casual Leave</span>
                      <span className="text-lg font-bold t-text-primary">{balances.remaining.CASUAL} left</span>
                    </div>
                    <p className="mt-1 text-[11px] t-text-muted">
                      This Month: {balances.quotas.CASUAL} ({balances.annualQuotas?.CASUAL ?? balances.quotas.CASUAL}/yr) · Used: {balances.used.CASUAL || 0} · Pending: {balances.pending.CASUAL || 0}
                    </p>
                    <p className="mt-0.5 text-[10px] t-text-muted">
                      Unused monthly leave moves to Earned Leave.
                    </p>
                  </div>
                  <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xs font-semibold t-text-muted">Earned Leave</span>
                      <span className="text-lg font-bold t-text-primary">{balances.remaining.EARNED} left</span>
                    </div>
                    <p className="mt-1 text-[11px] t-text-muted">
                      Unused Monthly: {balances.autoEarnedAccrued ?? 0}
                      {(balances.annualQuotas?.EARNED_BASE || 0) > 0 ? ` + Base: ${balances.annualQuotas?.EARNED_BASE}` : ""}
                      {" · "}Used: {balances.used.EARNED || 0} · Pending: {balances.pending.EARNED || 0}
                    </p>
                    <p className="mt-0.5 text-[10px] t-text-muted">
                      Auto-accumulated from {balances.earnedFromMonthsCount || 0} completed month(s)
                    </p>
                  </div>
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-2">
                <form onSubmit={(e) => void handleApplyLeave(e)} className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
                  <h2 className="text-sm font-semibold t-text-primary">Apply for Leave</h2>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <label className="text-xs t-text-secondary">
                      Start Date
                      <input
                        type="date"
                        required
                        value={leaveStart}
                        onChange={(e) => setLeaveStart(e.target.value)}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      />
                    </label>
                    <label className="text-xs t-text-secondary">
                      End Date
                      <input
                        type="date"
                        required
                        disabled={leaveDuration === "HALF_DAY"}
                        value={leaveDuration === "HALF_DAY" ? leaveStart : leaveEnd}
                        onChange={(e) => setLeaveEnd(e.target.value)}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary disabled:opacity-60"
                      />
                    </label>
                    <label className="text-xs t-text-secondary">
                      Type
                      <select
                        value={leaveType}
                        onChange={(e) => setLeaveType(e.target.value as typeof leaveType)}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      >
                        <option value="SICK">Sick Leave</option>
                        <option value="CASUAL">Casual Leave</option>
                        <option value="EARNED">Earned Leave</option>
                        <option value="PERSONAL">Personal Leave</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </label>
                    <label className="text-xs t-text-secondary">
                      Duration
                      <select
                        value={leaveDuration}
                        onChange={(e) => setLeaveDuration(e.target.value as typeof leaveDuration)}
                        className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                      >
                        <option value="FULL_DAY">Full day(s)</option>
                        <option value="HALF_DAY">Half day</option>
                      </select>
                    </label>
                  </div>
                  <p className="text-[11px] t-text-muted">
                    Billable working days (excluding weekends & holidays): <strong className="t-text-primary">{estimatedLeaveDays}</strong>
                  </p>
                  <textarea
                    required
                    minLength={3}
                    rows={2}
                    placeholder="Reason for leave…"
                    value={leaveReason}
                    onChange={(e) => setLeaveReason(e.target.value)}
                    className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                  />
                  {leaveImpactLoading ? (
                    <p className="text-[11px] t-text-muted">Checking task, meeting & team leave impact…</p>
                  ) : (
                    leaveImpact &&
                    (leaveImpact.tasksDue.length > 0 ||
                      leaveImpact.ticketsDue.length > 0 ||
                      leaveImpact.meetings.length > 0 ||
                      leaveImpact.departmentLeaves.length > 0) && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] space-y-1">
                        <p className="font-semibold text-amber-600 dark:text-amber-400">
                          Work Impact Preview ({leaveStart} to {leaveEnd})
                        </p>
                        {leaveImpact.tasksDue.length > 0 && (
                          <p className="t-text-primary">
                            • {leaveImpact.tasksDue.length} task(s) due:{" "}
                            {leaveImpact.tasksDue.slice(0, 2).map((t) => t.title).join(", ")}
                            {leaveImpact.tasksDue.length > 2 ? ` +${leaveImpact.tasksDue.length - 2} more` : ""}
                          </p>
                        )}
                        {leaveImpact.ticketsDue.length > 0 && (
                          <p className="t-text-primary">
                            • {leaveImpact.ticketsDue.length} ticket(s) due:{" "}
                            {leaveImpact.ticketsDue.slice(0, 2).map((t) => t.title).join(", ")}
                          </p>
                        )}
                        {leaveImpact.meetings.length > 0 && (
                          <p className="t-text-primary">
                            • {leaveImpact.meetings.length} meeting(s) scheduled:{" "}
                            {leaveImpact.meetings.slice(0, 2).map((m) => m.title).join(", ")}
                          </p>
                        )}
                        {leaveImpact.departmentLeaves.length > 0 && (
                          <p className="t-text-secondary">
                            • {leaveImpact.departmentLeaves.length} teammate(s) already on leave:{" "}
                            {leaveImpact.departmentLeaves.map((l) => l.name).join(", ")}
                          </p>
                        )}
                      </div>
                    )
                  )}
                  <button type="submit" disabled={leaveSubmitting || estimatedLeaveDays <= 0} className="work-item-create-button is-primary !min-h-[34px] !text-xs">
                    {leaveSubmitting ? "Submitting…" : "Submit Leave"}
                  </button>
                </form>

                <div className="space-y-3">
                  <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-2">
                    <h2 className="text-sm font-semibold t-text-primary">Leave History</h2>
                    {leaves.length === 0 ? (
                      <p className="text-xs t-text-muted">No leave requests yet.</p>
                    ) : (
                      <ul className="space-y-2 max-h-48 overflow-y-auto pr-1">
                        {leaves.map((lv) => (
                          <li key={lv.id} className="rounded-lg border t-border-subtle p-2.5 text-xs space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold t-text-primary">{lv.leaveType} · {lv.totalDays}d</span>
                              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClass(lv.status)}`}>{lv.status}</span>
                            </div>
                            <p className="t-text-secondary">{lv.startDate} → {lv.endDate}</p>
                            <p className="t-text-muted">{lv.reason}</p>
                            {lv.status === "PENDING" && (
                              <button type="button" onClick={() => void handleCancelLeave(lv.id)} className="text-red-500 underline">
                                Cancel
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-2">
                    <h2 className="text-sm font-semibold t-text-primary">Company Holidays ({allHolidays.length})</h2>
                    {allHolidays.length === 0 ? (
                      <p className="text-xs t-text-muted">No holidays configured yet.</p>
                    ) : (
                      <ul className="space-y-1 max-h-32 overflow-y-auto text-xs">
                        {allHolidays.map((h) => (
                          <li key={h.id} className="flex items-center justify-between border-b t-border-subtle py-1 last:border-0">
                            <span className="t-text-primary font-medium">{h.name}</span>
                            <span className="t-text-muted">{h.holidayDate} · {h.isOptional ? "Optional" : h.holidayType}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Calendar Day Detail Modal */}
      {modalDate && (
        <div className="work-item-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="attendance-day-modal-title">
          <div className="w-full max-w-md rounded-xl border t-border-subtle bg-[var(--modal-bg)] p-4 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h2 id="attendance-day-modal-title" className="text-sm font-semibold t-text-primary">
                {modalDate}
              </h2>
              <button type="button" onClick={() => setModalDate(null)} className="work-item-create-button !min-h-[28px] !px-2.5 !text-xs">
                Close
              </button>
            </div>

            {modalHoliday && (
              <p
                className={`rounded-lg border px-3 py-1.5 text-xs ${
                  modalHoliday.holidayType === "WEEKOFF"
                    ? "border-slate-500/30 bg-slate-500/15 text-slate-600 dark:text-slate-300"
                    : "border-teal-500/35 bg-teal-500/15 text-teal-700 dark:text-teal-300"
                }`}
              >
                {modalHoliday.holidayType === "WEEKOFF" ? "Week Off: " : "Holiday: "}
                {modalHoliday.name} ({modalHoliday.isOptional ? "Optional" : modalHoliday.holidayType})
              </p>
            )}
            {modalBirthdays.length > 0 && (
              <p className="rounded-lg border border-pink-500/30 bg-pink-500/15 px-3 py-1.5 text-xs text-pink-700 dark:text-pink-300">
                {modalBirthdays.map((b) => (b.isSelf ? "Happy Birthday! (Birthday Holiday)" : `${b.name}'s Birthday`)).join(", ")}
              </p>
            )}

            {modalRecord ? (
              <div className="space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {(() => {
                    const badge = resolveDisplayStatus(modalRecord.status, modalRecord.coverStatus);
                    return (
                      <span className={`rounded-full border px-2 py-0.5 font-semibold ${statusPillClass(badge.key)}`}>
                        {badge.label}
                      </span>
                    );
                  })()}
                  <span className="t-text-secondary">
                    Mode:{" "}
                    {modalRecord.workModesSummary && modalRecord.workModesSummary.includes("+")
                      ? modalRecord.workModesSummary
                      : workModeLabel(modalRecord.workMode || "WFO")}
                  </span>
                  {modalRecord.isEarlyOut && <span className="text-amber-500">Early Out</span>}
                  {modalRecord.isCompOffEligible && <span className="text-sky-500">Comp-Off Eligible</span>}
                </div>
                <p className="t-text-secondary">
                  In: <strong>{formatTime(modalRecord.firstCheckInAt, timezone)}</strong> · Out: <strong>{formatTime(modalRecord.lastCheckOutAt, timezone)}</strong>
                </p>
                <p className="t-text-secondary">
                  Net: <strong>{formatDuration(modalRecord.totalMinutes)}</strong> · Break: <strong>{formatDuration(modalRecord.breakMinutes || 0)}</strong> · Overtime: <strong>{formatDuration(modalRecord.overtimeMinutes || 0)}</strong>
                  {(modalRecord.deficitMinutes || 0) > 0 && (
                    <> · Short: <strong className="text-amber-500">{formatDuration(modalRecord.deficitMinutes)}</strong></>
                  )}
                </p>
                {(modalRecord.lateByMinutes || 0) > 0 && (
                  <p className="t-text-secondary">
                    Late By: <strong>{modalRecord.lateByMinutes}m</strong> · Covered: <strong>{modalRecord.lateCoveredMinutes || 0}m</strong>
                    {modalRecord.coverStatus === "COVERED" ? " (Full Cover)" : modalRecord.coverStatus === "PARTIAL" ? ` (Partial · ${modalRecord.deficitMinutes || 0}m short)` : ""}
                  </p>
                )}
                {modalRecord.sessions && modalRecord.sessions.length > 0 && (
                  <ul className="space-y-1 pt-1">
                    {modalRecord.sessions.map((s) => (
                      <li key={s.id} className="rounded border t-border-subtle px-2 py-1 t-text-secondary flex items-center justify-between gap-2">
                        <span>
                          {s.sessionType === "BREAK"
                            ? `Break (${s.breakLabel || "Short"})`
                            : `${workModeLabel(s.workMode || "WFO")} (${s.workMode || "WFO"})`}
                          : {formatTime(s.checkInAt, timezone)}–{s.checkOutAt ? formatTime(s.checkOutAt, timezone) : "Open"}
                        </span>
                        <strong className="t-text-primary">{formatDuration(s.durationMinutes)}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <p className="text-xs t-text-muted">No attendance recorded for this date.</p>
            )}

            <div className="border-t t-border-subtle pt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <p className="font-semibold t-text-primary">Work Done &amp; Deadlines ({modalDate})</p>
                {modalDayWork && (
                  <span className="text-[11px] t-text-muted">
                    {modalDayWork.completedCount} done · {modalDayWork.dueCount + modalDayWork.overdueCount} due
                  </span>
                )}
              </div>
              {modalRecord?.notes && (
                <div className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-2 space-y-0.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide t-text-muted">EOD Summary Note</p>
                  <p className="whitespace-pre-line text-xs t-text-primary">{modalRecord.notes}</p>
                </div>
              )}
              {modalDayWork && modalDayWork.items.length > 0 ? (
                <ul className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {modalDayWork.items.map((item) => {
                    const relBadge =
                      item.relation === "COMPLETED"
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-500"
                        : item.relation === "OVERDUE"
                          ? "border-red-500/40 bg-red-500/15 text-red-500"
                          : item.relation === "DUE"
                            ? "border-orange-500/50 bg-orange-500/20 text-orange-600 dark:text-orange-300"
                            : item.relation === "DEADLINE_MOVED"
                              ? "border-violet-500/45 bg-violet-500/15 text-violet-500"
                              : "border-sky-500/40 bg-sky-500/15 text-sky-500";
                    const relLabel =
                      item.relation === "COMPLETED"
                        ? item.isDeliveryDay || item.isDeadlineDay
                          ? "Delivered (Deadline)"
                          : "Completed"
                        : item.relation === "OVERDUE"
                          ? item.isOverdueCarry
                            ? `Overdue (${item.daysOverdue || 1}d past due)`
                            : `Deadline Overdue (${item.daysOverdue || 1}d)`
                          : item.relation === "DUE"
                            ? modalDate === calendarTodayDate
                              ? "Delivery Today"
                              : "Delivery Day"
                            : item.relation === "DEADLINE_MOVED"
                              ? `Extended to ${item.movedToDate || item.dueDate}`
                              : item.dayIndex && item.totalSpanDays && item.totalSpanDays > 1
                                ? `Working (Day ${item.dayIndex} of ${item.totalSpanDays})`
                                : "In Progress";
                    return (
                      <li key={`${item.type}-${item.id}-${item.relation}`} className="rounded-lg border t-border-subtle px-2.5 py-2 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="font-semibold t-text-primary">
                            <span className="mr-1.5 rounded border t-border-subtle px-1 py-0.5 text-[9px] uppercase t-text-muted">
                              {item.type}
                            </span>
                            {item.title}
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${relBadge}`}>
                              {relLabel}
                            </span>
                            {item.wasExtended && (
                              <span className="rounded-full border border-violet-500/45 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-700 dark:text-violet-300">
                                Extended
                              </span>
                            )}
                          </div>
                        </div>
                        <p className="text-[11px] t-text-muted">
                          {item.referenceId} · Status: {item.status} · Progress: {item.progress}%
                          {item.startDate && item.dueDate ? ` · Span: ${item.startDate} → ${item.dueDate}` : item.dueDate ? ` · Delivery: ${item.dueDate}` : ""}
                        </p>
                        {item.wasExtended && item.originalDueDate && (
                          <p className="text-[11px] text-violet-700 dark:text-violet-300">
                            Deadline extended from {item.originalDueDate} to {item.dueDate}
                            {item.extensionCount && item.extensionCount > 1 ? ` (${item.extensionCount}x)` : ""}
                            {item.extensionReason ? ` — "${item.extensionReason}"` : ""}
                          </p>
                        )}
                        {item.pendingExtensionTo && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-400">
                            Extension request pending to {item.pendingExtensionTo}
                            {item.pendingExtensionReason ? ` — "${item.pendingExtensionReason}"` : ""}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : !modalRecord?.notes ? (
                <p className="text-[11px] t-text-muted">No tasks due, worked, or completed on this date.</p>
              ) : null}
              {modalDayWork && modalDayWork.logs.length > 0 && (
                <ul className="space-y-1">
                  {modalDayWork.logs.map((log) => (
                    <li key={log.id} className="rounded border t-border-subtle px-2 py-1 text-[11px] t-text-secondary">
                      {log.description}
                      {log.clientName ? ` (${log.clientName})` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setReqDate(modalDate);
                setModalDate(null);
                setTab("requests");
              }}
              className="work-item-create-button !min-h-[32px] !text-xs"
            >
              Request Correction
            </button>

            {canManualOverride && (
              <form onSubmit={(e) => void handleManualUpdate(e)} className="border-t t-border-subtle pt-3 space-y-2">
                <p className="text-xs font-semibold t-text-primary">Manager Manual Update</p>
                <select
                  aria-label="Manual status"
                  value={manualStatus}
                  onChange={(e) => setManualStatus(e.target.value as AttendanceStatus)}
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
                  placeholder="Reason for manual update…"
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setModalDate(null)} className="work-item-dialog-cancel !min-h-[30px] !text-xs">
                    Cancel
                  </button>
                  <button type="submit" disabled={manualSaving} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
                    {manualSaving ? "Saving…" : "Save"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
      {eodOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border t-border-subtle t-bg-card p-4 space-y-3 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold t-text-primary">Check Out &amp; EOD Work Summary</h3>
              <button
                type="button"
                onClick={() => setEodOpen(false)}
                className="text-xs t-text-muted hover:t-text-primary"
              >
                ✕
              </button>
            </div>
            {eodStats && (
              <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
                <div className="rounded border t-border-subtle p-1.5">
                  <div className="font-semibold t-text-primary">{eodStats.dueTodayCount}</div>
                  <div className="t-text-muted">Due Today</div>
                </div>
                <div className="rounded border t-border-subtle p-1.5">
                  <div className="font-semibold text-amber-500">{eodStats.overdueCount}</div>
                  <div className="t-text-muted">Overdue</div>
                </div>
                <div className="rounded border t-border-subtle p-1.5">
                  <div className="font-semibold t-text-primary">{eodStats.openTicketsCount}</div>
                  <div className="t-text-muted">Tickets</div>
                </div>
                <div className="rounded border t-border-subtle p-1.5">
                  <div className="font-semibold t-text-primary">{eodStats.todaysMeetingsCount}</div>
                  <div className="t-text-muted">Meetings</div>
                </div>
              </div>
            )}
            <textarea
              rows={4}
              value={eodText}
              onChange={(e) => setEodText(e.target.value)}
              placeholder="Summarize what you worked on today…"
              className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-2 text-xs t-text-primary"
            />
            <label className="flex items-center gap-2 text-xs t-text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={eodPostToChat}
                onChange={(e) => setEodPostToChat(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              Post EOD update to Team Chat on Check Out
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEodOpen(false)}
                className="work-item-create-button !min-h-[32px] !text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={punchBusy}
                onClick={() => void confirmCheckOutWithEod()}
                className="work-item-create-button !min-h-[32px] !text-xs !border-red-500/40 !bg-red-600 !text-white"
              >
                {punchBusy ? "Checking out…" : "Confirm Check Out"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );

  function runActionBreakStart() {
    return runPunch("/attendance/break/start", { breakLabel });
  }
}
