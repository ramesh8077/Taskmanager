"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";

interface DigestPreview {
  date: string;
  timezone: string;
  isWorkingDay: boolean;
  summary: {
    totalActive: number;
    totalPresent: number;
    onTime: number;
    late: number;
    halfDay: number;
    onLeave: number;
    absentWithoutNotice: number;
  };
  headline: string;
  textMessage: string;
  departments: {
    department: string;
    total: number;
    present: number;
    late: number;
    onLeave: number;
    absentWithoutNotice: number;
  }[];
}

interface NotificationLogItem {
  id: number;
  channel: "IN_APP" | "EMAIL" | "WHATSAPP";
  eventType: string;
  recipient: string;
  subject: string | null;
  message: string;
  status: "SENT" | "SIMULATED" | "FAILED" | "SKIPPED";
  errorMessage: string | null;
  createdAt: string;
  user?: { id: number; name: string; department: string } | null;
}

export default function HrDigestAndAlertsPanel() {
  const { user } = useAuth();
  const [digest, setDigest] = useState<DigestPreview | null>(null);
  const [logs, setLogs] = useState<NotificationLogItem[]>([]);
  const [channelFilter, setChannelFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const canManageDigest = can(user, "digest:manage") || can(user, "attendance:settings:manage");

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [digestRes, logsRes] = await Promise.all([
        API.get<{ success: boolean; data: DigestPreview }>("/attendance/hr-digest/preview"),
        canManageDigest
          ? API.get<{ success: boolean; data: { logs: NotificationLogItem[] } }>(
              "/attendance/notifications/logs",
              { params: { channel: channelFilter } }
            )
          : Promise.resolve({ data: { data: { logs: [] } } }),
      ]);
      setDigest(digestRes.data.data);
      setLogs(logsRes.data.data.logs || []);
    } catch {
      toast.error("Unable to load HR digest preview.");
    } finally {
      setLoading(false);
    }
  }, [canManageDigest, channelFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  async function handleSendDigest() {
    setSending(true);
    try {
      const res = await API.post<{ success: boolean; message: string }>("/attendance/hr-digest/send", {});
      toast.success(res.data.message);
      await loadData();
    } catch {
      toast.error("Failed to dispatch daily HR digest.");
    } finally {
      setSending(false);
    }
  }

  async function handleRunAlerts() {
    setSending(true);
    try {
      const res = await API.post<{ success: boolean; message: string }>("/attendance/notifications/run-alerts", {});
      toast.success(res.data.message);
      await loadData();
    } catch {
      toast.error("Failed to run automated alerts.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-3.5">
      {loading ? (
        <p className="text-xs t-text-muted p-4">Loading daily HR digest &amp; alert logs…</p>
      ) : (
        <>
          {digest && (
            <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold t-text-primary">
                    Automated Daily HR Digest (10:30 AM · {digest.date})
                  </h2>
                  <p className="text-xs font-medium text-[var(--accent)] mt-0.5">
                    {digest.headline}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(digest.textMessage)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="work-item-create-button !min-h-[30px] !text-xs"
                  >
                    Share on WhatsApp
                  </a>
                  {canManageDigest && (
                    <>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => void handleRunAlerts()}
                        className="work-item-create-button !min-h-[30px] !text-xs"
                      >
                        Run Pending Leave &amp; Check-Out Alerts
                      </button>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => void handleSendDigest()}
                        className="work-item-create-button is-primary !min-h-[30px] !text-xs"
                      >
                        {sending ? "Sending…" : "Send Digest Now"}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-4">
                <div className="rounded-lg border t-border-subtle p-2.5">
                  <p className="text-[10px] t-text-muted">Total Present</p>
                  <p className="text-base font-bold text-emerald-500">{digest.summary.totalPresent}</p>
                </div>
                <div className="rounded-lg border t-border-subtle p-2.5">
                  <p className="text-[10px] t-text-muted">Late Arrivals</p>
                  <p className="text-base font-bold text-amber-500">{digest.summary.late}</p>
                </div>
                <div className="rounded-lg border t-border-subtle p-2.5">
                  <p className="text-[10px] t-text-muted">On Approved Leave</p>
                  <p className="text-base font-bold text-violet-500">{digest.summary.onLeave}</p>
                </div>
                <div className="rounded-lg border t-border-subtle p-2.5">
                  <p className="text-[10px] t-text-muted">Absent Without Notice</p>
                  <p className="text-base font-bold text-red-500">{digest.summary.absentWithoutNotice}</p>
                </div>
              </div>

              <pre className="rounded-lg border t-border-subtle bg-[var(--surface-input)] p-3 text-xs t-text-secondary whitespace-pre-wrap font-sans">
                {digest.textMessage}
              </pre>
            </div>
          )}

          {canManageDigest && (
            <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold t-text-primary">
                    Automated Multi-Channel Alert Audit Logs
                  </h2>
                  <p className="text-[11px] t-text-muted">
                    Tracks Late Arrival, Missing Check-Out, Pending Leave, Shift Change, and Daily HR Digest dispatches across In-App, Email, and WhatsApp.
                  </p>
                </div>
                <select
                  aria-label="Filter alert channel"
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                  className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
                >
                  <option value="ALL">All Channels</option>
                  <option value="IN_APP">In-App</option>
                  <option value="EMAIL">Email</option>
                  <option value="WHATSAPP">WhatsApp</option>
                </select>
              </div>

              <div className="overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b t-border-subtle t-text-muted">
                      <th className="py-2 pr-3">Time</th>
                      <th className="py-2 pr-3">Channel</th>
                      <th className="py-2 pr-3">Event</th>
                      <th className="py-2 pr-3">Recipient</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {logs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-5 text-center t-text-muted">
                          No automated alert dispatches logged yet.
                        </td>
                      </tr>
                    ) : (
                      logs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-2 pr-3 text-[11px] t-text-muted whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2 pr-3 font-semibold t-text-primary">{log.channel}</td>
                          <td className="py-2 pr-3 t-text-secondary">{log.eventType}</td>
                          <td className="py-2 pr-3 t-text-secondary">{log.recipient}</td>
                          <td className="py-2 pr-3">
                            <span
                              title={log.errorMessage || ""}
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                log.status === "SENT"
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                                  : log.status === "SIMULATED"
                                    ? "border-sky-500/40 bg-sky-500/10 text-sky-500"
                                    : "border-red-500/40 bg-red-500/10 text-red-500"
                              }`}
                            >
                              {log.status}
                            </span>
                          </td>
                          <td className="py-2 t-text-secondary max-w-md truncate" title={log.message}>
                            {log.message}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
