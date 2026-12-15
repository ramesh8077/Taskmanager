"use client";

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";

interface WorkspaceSettingsData {
  departments: string[];
  positions: string[];
  reportingPositions: Record<string, string[]>;
  roles: { id: number; name: string; isActive: boolean; permissions: { name: string; description: string }[] }[];
}

interface AttendanceRules {
  officeStartTime: string;
  officeEndTime: string;
  lateGraceMinutes: number;
  dailyHoursCap: number;
  timezone: string;
  workingDays: string;
  sickLeaveQuota: number;
  casualLeaveQuota: number;
  earnedLeaveQuota: number;
  lateToHalfDayThreshold: number;
  allowLateCover?: boolean;
  maxLateCoverMinutes?: number;
  coverMinutePoolEnabled?: boolean;
  allowedOfficeIps: string | null;
  missedCheckoutReminderMinutes: number;
  secondFourthSaturdayOff: boolean;
  birthdayHolidayEnabled: boolean;
  geoFencingEnabled: boolean;
  geoFenceEnforcement: "FLAG" | "BLOCK";
  officeLatitude: number | null;
  officeLongitude: number | null;
  officeRadiusMeters: number;
  ipRestrictionEnabled: boolean;
  ipRestrictionMode: "FLAG" | "BLOCK";
  allowedWifiSsids: string | null;
  selfieRequiredOnCheckIn: boolean;
  selfieRequiredMode: "ALL" | "WFO_ONLY" | "FIELD_ONLY" | "OUTSIDE_FENCE";
  faceVerificationEnabled: boolean;
  hrDigestEnabled: boolean;
  hrDigestTime: string;
  hrDigestEmails: string | null;
  hrDigestWhatsappNumbers: string | null;
  emailNotificationsEnabled: boolean;
  whatsappNotificationsEnabled: boolean;
  pfWageCeiling: number;
  esicWageCeiling: number;
  defaultPtState: string;
}

const WEEKDAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;

export default function WorkspaceSettings() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<WorkspaceSettingsData | null>(null);
  const [attendanceRules, setAttendanceRules] = useState<AttendanceRules | null>(null);
  const [savingRules, setSavingRules] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const canManageAttendanceRules = can(user, "attendance:settings:manage");

  async function load(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const [settingsRes, attendanceRes] = await Promise.all([
        API.get<{ success: boolean; data: WorkspaceSettingsData; message?: string }>("/settings", { signal }),
        API.get<{ success: boolean; data: { settings: AttendanceRules } }>("/attendance/settings", { signal }),
      ]);
      setSettings(settingsRes.data.data);
      setAttendanceRules(attendanceRes.data.data.settings);
    } catch (requestError) {
      if (signal?.aborted) return;
      setError((requestError as { response?: { data?: { message?: string } } }).response?.data?.message || "Could not load workspace settings.");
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

  function toggleWorkingDay(dayNum: number) {
    if (!attendanceRules) return;
    const set = new Set(attendanceRules.workingDays.split(",").filter(Boolean).map(Number));
    if (set.has(dayNum)) {
      if (set.size <= 1) return;
      set.delete(dayNum);
    } else {
      set.add(dayNum);
    }
    const next = Array.from(set).sort((a, b) => a - b).join(",");
    setAttendanceRules({ ...attendanceRules, workingDays: next });
  }

  async function saveAttendanceRules(event: React.FormEvent) {
    event.preventDefault();
    if (!attendanceRules) return;
    setSavingRules(true);
    try {
      const { data } = await API.put<{ success: boolean; data: { settings: AttendanceRules } }>(
        "/attendance/settings",
        attendanceRules
      );
      setAttendanceRules(data.data.settings);
      toast.success("Office attendance rules saved.");
    } catch (requestError) {
      toast.error((requestError as { response?: { data?: { message?: string } } }).response?.data?.message || "Failed to save attendance rules.");
    } finally {
      setSavingRules(false);
    }
  }

  return (
    <div className="space-y-5">
      <div><h1 className="dashboard-page-title">Settings</h1><p className="dashboard-page-subtitle">Workspace departments, reporting hierarchy, office attendance rules, and database-backed role permissions.</p></div>
      {error ? <div className="rounded-xl border border-red-500/30 p-4 text-sm text-red-500" role="alert">{error} <button className="ml-2 underline" onClick={() => void load()} type="button">Retry</button></div> : loading ? <p className="p-6 text-sm t-text-muted" role="status">Loading workspace settings…</p> : settings && (
        <>
          {canManageAttendanceRules && attendanceRules && (
            <form onSubmit={(e) => void saveAttendanceRules(e)} className="rounded-xl border t-border-subtle t-bg-card p-5 space-y-4">
              <div>
                <h2 className="text-lg font-semibold t-text-primary">Attendance & Office Rules</h2>
                <p className="text-xs t-text-muted">Configure shift hours, late grace window, daily hour cap, working days, and annual leave quotas.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-xs font-medium t-text-secondary">
                  Office Start Time
                  <input
                    type="time"
                    value={attendanceRules.officeStartTime}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, officeStartTime: e.target.value })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Office End Time
                  <input
                    type="time"
                    value={attendanceRules.officeEndTime}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, officeEndTime: e.target.value })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Late Grace (Minutes)
                  <input
                    type="number"
                    min={0}
                    max={180}
                    value={attendanceRules.lateGraceMinutes}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, lateGraceMinutes: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Daily Hours Cap
                  <input
                    type="number"
                    min={1}
                    max={24}
                    step={0.5}
                    value={attendanceRules.dailyHoursCap}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, dailyHoursCap: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Timezone
                  <input
                    type="text"
                    value={attendanceRules.timezone}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, timezone: e.target.value })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Sick Leave Quota
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={attendanceRules.sickLeaveQuota}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, sickLeaveQuota: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Casual Leave Quota (Yearly)
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={attendanceRules.casualLeaveQuota}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, casualLeaveQuota: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                  <span className="mt-1 block text-[10px] t-text-muted">
                    {Number((Number(attendanceRules.casualLeaveQuota || 0) / 12).toFixed(2))} / month (unused rolls into Earned Leave)
                  </span>
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Earned Leave Base (Optional)
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={attendanceRules.earnedLeaveQuota}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, earnedLeaveQuota: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                  <span className="mt-1 block text-[10px] t-text-muted">
                    Unused monthly Casual Leaves auto-add here
                  </span>
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Late → Half-Day Threshold (0 = off)
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={attendanceRules.lateToHalfDayThreshold ?? 0}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, lateToHalfDayThreshold: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Max Late Cover Limit (mins, 0 = unlimited)
                  <input
                    type="number"
                    min={0}
                    max={360}
                    value={attendanceRules.maxLateCoverMinutes ?? 120}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, maxLateCoverMinutes: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary">
                  Missed Check-Out Reminder (mins)
                  <input
                    type="number"
                    min={15}
                    max={480}
                    value={attendanceRules.missedCheckoutReminderMinutes ?? 60}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, missedCheckoutReminderMinutes: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
                <label className="text-xs font-medium t-text-secondary sm:col-span-2">
                  Allowed Office IPs (comma-separated, optional)
                  <input
                    type="text"
                    placeholder="e.g. 203.0.113.10, 192.168.1.*"
                    value={attendanceRules.allowedOfficeIps || ""}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, allowedOfficeIps: e.target.value })}
                    className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-2 text-sm t-text-primary"
                  />
                </label>
              </div>
              <div>
                <p className="text-xs font-medium t-text-secondary mb-2">Working Days</p>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAYS.map(([dayNum, label]) => {
                    const active = attendanceRules.workingDays.split(",").map(Number).includes(dayNum);
                    return (
                      <button
                        key={dayNum}
                        type="button"
                        onClick={() => toggleWorkingDay(dayNum)}
                        className={`work-item-create-button !min-h-[32px] !px-3 !text-xs ${active ? "is-primary" : ""}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-xs font-medium t-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attendanceRules.secondFourthSaturdayOff ?? true}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, secondFourthSaturdayOff: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  2nd &amp; 4th Saturday Off (Every Month)
                </label>
                <label className="flex items-center gap-2 text-xs font-medium t-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attendanceRules.birthdayHolidayEnabled ?? true}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, birthdayHolidayEnabled: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  Employee Birthday Holiday
                </label>
                <label className="flex items-center gap-2 text-xs font-medium t-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attendanceRules.allowLateCover ?? true}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, allowLateCover: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  Allow Late-Sitting / WFH Cover-Up
                </label>
                <label className="flex items-center gap-2 text-xs font-medium t-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attendanceRules.coverMinutePoolEnabled ?? true}
                    onChange={(e) => setAttendanceRules({ ...attendanceRules, coverMinutePoolEnabled: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  Monthly Minute Pool (Extra OT offsets Partial Short)
                </label>
              </div>

              <div className="border-t t-border-subtle pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold t-text-primary">Geo-Fencing, Wi-Fi/IP &amp; Selfie Security</h3>
                  <button
                    type="button"
                    onClick={() => {
                      if (!navigator.geolocation) return toast.error("Geolocation unsupported.");
                      navigator.geolocation.getCurrentPosition(
                        (pos) => {
                          setAttendanceRules({
                            ...attendanceRules,
                            officeLatitude: Number(pos.coords.latitude.toFixed(6)),
                            officeLongitude: Number(pos.coords.longitude.toFixed(6)),
                          });
                          toast.success("Office coordinates filled from current GPS.");
                        },
                        () => toast.error("Could not fetch GPS coordinates.")
                      );
                    }}
                    className="work-item-create-button !min-h-[28px] !text-xs"
                  >
                    Use My Office GPS
                  </button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary">
                    <input
                      type="checkbox"
                      checked={Boolean(attendanceRules.geoFencingEnabled)}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, geoFencingEnabled: e.target.checked })}
                    />
                    Enable Geo-Fencing
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Geo-Fence Mode
                    <select
                      value={attendanceRules.geoFenceEnforcement || "FLAG"}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, geoFenceEnforcement: e.target.value as "FLAG" | "BLOCK" })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    >
                      <option value="FLAG">Allow &amp; Flag Outside Fence</option>
                      <option value="BLOCK">Block Outside Fence</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Primary Office Latitude
                    <input
                      type="number"
                      step="any"
                      value={attendanceRules.officeLatitude ?? ""}
                      onChange={(e) =>
                        setAttendanceRules({ ...attendanceRules, officeLatitude: e.target.value === "" ? null : Number(e.target.value) })
                      }
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Primary Office Longitude
                    <input
                      type="number"
                      step="any"
                      value={attendanceRules.officeLongitude ?? ""}
                      onChange={(e) =>
                        setAttendanceRules({ ...attendanceRules, officeLongitude: e.target.value === "" ? null : Number(e.target.value) })
                      }
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Office Radius (meters)
                    <input
                      type="number"
                      min={10}
                      max={50000}
                      value={attendanceRules.officeRadiusMeters ?? 200}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, officeRadiusMeters: Number(e.target.value) })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary">
                    <input
                      type="checkbox"
                      checked={Boolean(attendanceRules.ipRestrictionEnabled)}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, ipRestrictionEnabled: e.target.checked })}
                    />
                    Enforce Office IP / Wi-Fi
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    IP Restriction Mode
                    <select
                      value={attendanceRules.ipRestrictionMode || "FLAG"}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, ipRestrictionMode: e.target.value as "FLAG" | "BLOCK" })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    >
                      <option value="FLAG">Allow &amp; Flag</option>
                      <option value="BLOCK">Block WFO Outside IP</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Allowed Office Wi-Fi SSIDs
                    <input
                      type="text"
                      placeholder="Corp-WiFi, Corp-5G"
                      value={attendanceRules.allowedWifiSsids || ""}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, allowedWifiSsids: e.target.value })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary">
                    <input
                      type="checkbox"
                      checked={Boolean(attendanceRules.selfieRequiredOnCheckIn)}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, selfieRequiredOnCheckIn: e.target.checked })}
                    />
                    Require Live Selfie on Check-In
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Selfie Required For
                    <select
                      value={attendanceRules.selfieRequiredMode || "ALL"}
                      onChange={(e) =>
                        setAttendanceRules({
                          ...attendanceRules,
                          selfieRequiredMode: e.target.value as AttendanceRules["selfieRequiredMode"],
                        })
                      }
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    >
                      <option value="ALL">All Check-Ins</option>
                      <option value="WFO_ONLY">Office (WFO) Only</option>
                      <option value="FIELD_ONLY">Field Duty Only</option>
                      <option value="OUTSIDE_FENCE">Only Outside Geo-Fence</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={Boolean(attendanceRules.faceVerificationEnabled)}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, faceVerificationEnabled: e.target.checked })}
                    />
                    Enable Automated Face Detection &amp; Proxy Flagging
                  </label>
                </div>
              </div>

              <div className="border-t t-border-subtle pt-4 space-y-3">
                <h3 className="text-sm font-semibold t-text-primary">Automated HR Digest, Alerts &amp; Statutory Payroll</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary">
                    <input
                      type="checkbox"
                      checked={attendanceRules.hrDigestEnabled ?? true}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, hrDigestEnabled: e.target.checked })}
                    />
                    Daily HR Digest Enabled
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Daily Digest Time
                    <input
                      type="time"
                      value={attendanceRules.hrDigestTime || "10:30"}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, hrDigestTime: e.target.value })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary">
                    <input
                      type="checkbox"
                      checked={attendanceRules.emailNotificationsEnabled ?? true}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, emailNotificationsEnabled: e.target.checked })}
                    />
                    Email Alerts Active
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium t-text-secondary">
                    <input
                      type="checkbox"
                      checked={Boolean(attendanceRules.whatsappNotificationsEnabled)}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, whatsappNotificationsEnabled: e.target.checked })}
                    />
                    WhatsApp Alerts Active
                  </label>
                  <label className="text-xs font-medium t-text-secondary sm:col-span-2">
                    Extra HR Digest Emails (comma-separated)
                    <input
                      type="text"
                      placeholder="hr@company.com, ops-head@company.com"
                      value={attendanceRules.hrDigestEmails || ""}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, hrDigestEmails: e.target.value })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs font-medium t-text-secondary sm:col-span-2">
                    Extra HR Digest WhatsApp Numbers
                    <input
                      type="text"
                      placeholder="+919876543210, +919811112222"
                      value={attendanceRules.hrDigestWhatsappNumbers || ""}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, hrDigestWhatsappNumbers: e.target.value })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    EPF Wage Ceiling (₹)
                    <input
                      type="number"
                      min={0}
                      value={attendanceRules.pfWageCeiling ?? 15000}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, pfWageCeiling: Number(e.target.value) })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    ESIC Wage Ceiling (₹)
                    <input
                      type="number"
                      min={0}
                      value={attendanceRules.esicWageCeiling ?? 21000}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, esicWageCeiling: Number(e.target.value) })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    />
                  </label>
                  <label className="text-xs font-medium t-text-secondary">
                    Default PT State
                    <select
                      value={attendanceRules.defaultPtState || "MH"}
                      onChange={(e) => setAttendanceRules({ ...attendanceRules, defaultPtState: e.target.value })}
                      className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
                    >
                      <option value="MH">Maharashtra (MH)</option>
                      <option value="KA">Karnataka (KA)</option>
                      <option value="GJ">Gujarat (GJ)</option>
                      <option value="TN">Tamil Nadu (TN)</option>
                      <option value="WB">West Bengal (WB)</option>
                      <option value="TS">Telangana (TS)</option>
                      <option value="AP">Andhra Pradesh (AP)</option>
                      <option value="DL">Delhi (DL)</option>
                    </select>
                  </label>
                </div>
              </div>
              <button type="submit" disabled={savingRules} className="work-item-create-button is-primary">
                {savingRules ? "Saving…" : "Save Office Rules"}
              </button>
            </form>
          )}
          <section className="rounded-xl border t-border-subtle t-bg-card p-5"><h2 className="text-lg font-semibold t-text-primary">Departments</h2><div className="mt-3 flex flex-wrap gap-2">{settings.departments.map((department) => <span className="rounded-full border t-border-subtle px-3 py-1 text-sm t-text-secondary" key={department}>{department}</span>)}</div></section>
          <section className="rounded-xl border t-border-subtle t-bg-card p-5"><h2 className="text-lg font-semibold t-text-primary">Reporting hierarchy</h2><div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{settings.positions.map((position) => <div className="rounded-lg border t-border-subtle p-3" key={position}><p className="font-semibold t-text-primary">{position.replaceAll("_", " ")}</p><p className="mt-1 text-sm t-text-muted">May report to: {(settings.reportingPositions[position] || []).map((parent) => parent.replaceAll("_", " ")).join(", ") || "No parent role"}</p></div>)}</div></section>
          <section className="space-y-3"><h2 className="text-lg font-semibold t-text-primary">Role permissions</h2>{settings.roles.map((role) => <details className="rounded-xl border t-border-subtle t-bg-card p-4" key={role.id}><summary className="cursor-pointer font-semibold t-text-primary">{role.name.replaceAll("_", " ")} · {role.isActive ? "Active" : "Disabled"} · {role.permissions.length} permissions</summary><ul className="mt-4 grid gap-2 sm:grid-cols-2">{role.permissions.map((permission) => <li className="rounded-lg bg-slate-500/5 p-3" key={permission.name}><code className="text-xs t-text-primary">{permission.name}</code><p className="mt-1 text-xs t-text-muted">{permission.description}</p></li>)}</ul></details>)}</section>
        </>
      )}
    </div>
  );
}
