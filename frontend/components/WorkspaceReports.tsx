"use client";

import { useCallback, useEffect, useState } from "react";
import API from "@/lib/axios";

interface EmailLogItem {
  id: number;
  userId: number | null;
  eventType: string;
  recipient: string;
  subject: string | null;
  message?: string | null;
  status: "SENT" | "FAILED" | "SIMULATED" | "SKIPPED";
  errorMessage: string | null;
  metadata: string | null;
  createdAt: string;
}

interface EmailLogsResponse {
  counts: { SENT: number; FAILED: number; SIMULATED: number; SKIPPED: number };
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  logs: EmailLogItem[];
}

function htmlFromMetadata(metadata: string | null): string | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as { html?: string };
    return typeof parsed.html === "string" && parsed.html.trim() ? parsed.html : null;
  } catch {
    return null;
  }
}

function formatMetadata(metadata: string | null): string | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && "html" in parsed) {
      const rest = { ...parsed };
      delete rest.html;
      return Object.keys(rest).length ? JSON.stringify(rest, null, 2) : null;
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return metadata;
  }
}

function senderFromMetadata(metadata: string | null): string {
  if (!metadata) return "System (Default SMTP)";
  try {
    const parsed = JSON.parse(metadata) as { from?: string };
    return parsed.from || "System (Default SMTP)";
  } catch {
    return "System (Default SMTP)";
  }
}

function formatLogTime(value: string): string {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(dt);
}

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
  const [emailLogsData, setEmailLogsData] = useState<EmailLogsResponse | null>(null);
  const [logsLoading, setLogsLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [logPage, setLogPage] = useState<number>(1);
  const [logPageSize, setLogPageSize] = useState<number>(10);
  const [selectedLog, setSelectedLog] = useState<EmailLogItem | null>(null);
  const [detailViewMode, setDetailViewMode] = useState<"html" | "text">("html");
  const [previewType, setPreviewType] = useState<"todo" | "eod" | "monthly">("todo");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewReport, setPreviewReport] = useState<{ type: string; subject: string; html: string; text: string } | null>(null);
  const [sendingType, setSendingType] = useState<string | null>(null);
  const [sendFeedback, setSendFeedback] = useState<string>("");

  const loadEmailLogs = useCallback(async (filter = statusFilter, page = logPage, pageSize = logPageSize, signal?: AbortSignal) => {
    setLogsLoading(true);
    try {
      const params: Record<string, string | number> = { page, pageSize };
      if (filter !== "ALL") params.status = filter;
      const response = await API.get<{ success: boolean; data: EmailLogsResponse }>("/reports/email/logs", { params, signal });
      setEmailLogsData(response.data.data);
    } catch {
      // Keep base reports visible even if email logs fail.
    } finally {
      if (!signal?.aborted) setLogsLoading(false);
    }
  }, [statusFilter, logPage, logPageSize]);

  async function openTemplatePreview(type = previewType) {
    setPreviewLoading(true);
    setSendFeedback("");
    try {
      const response = await API.get<{
        success: boolean;
        data: { type: string; subject: string; html: string; text: string };
      }>("/reports/email/preview", { params: { type } });
      setPreviewReport(response.data.data);
    } catch (requestError) {
      setSendFeedback((requestError as { response?: { data?: { message?: string } } }).response?.data?.message || `Failed to load ${type} email preview.`);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function triggerReportMail(type: "todo" | "eod" | "monthly") {
    setSendingType(type);
    setSendFeedback("");
    try {
      const response = await API.post<{ success: boolean; message?: string }>("/reports/email/send", { type, force: true });
      setSendFeedback(response.data?.message || `Work report (${type}) sent.`);
      setLogPage(1);
      await loadEmailLogs(statusFilter, 1, logPageSize);
    } catch (requestError) {
      setSendFeedback((requestError as { response?: { data?: { message?: string } } }).response?.data?.message || `Failed to send ${type} report.`);
    } finally {
      setSendingType(null);
    }
  }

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

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadEmailLogs(statusFilter, logPage, logPageSize, controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadEmailLogs, statusFilter, logPage, logPageSize]);

  useEffect(() => {
    if (!selectedLog && !previewReport) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedLog(null);
        setPreviewReport(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedLog, previewReport]);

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

          <section className="overflow-x-auto rounded-xl border t-border-subtle t-bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
              <div>
                <h2 className="text-lg font-semibold t-text-primary">Automated Report &amp; Email Delivery Logs</h2>
                <p className="text-xs t-text-muted">
                  Sent: <strong>{emailLogsData?.counts.SENT ?? 0}</strong> · Failed: <strong>{emailLogsData?.counts.FAILED ?? 0}</strong> · Simulated: <strong>{emailLogsData?.counts.SIMULATED ?? 0}</strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select template type to preview"
                  value={previewType}
                  onChange={(event) => setPreviewType(event.target.value as "todo" | "eod" | "monthly")}
                  className="rounded-lg border t-border-subtle t-bg-card px-2.5 py-1.5 text-xs t-text-primary"
                >
                  <option value="todo">To-Do Template</option>
                  <option value="eod">EOD Template</option>
                  <option value="monthly">Monthly Template</option>
                </select>
                <button
                  type="button"
                  disabled={previewLoading}
                  onClick={() => void openTemplatePreview(previewType)}
                  className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-semibold text-indigo-400 hover:bg-indigo-500/20 disabled:opacity-50 cursor-pointer"
                >
                  {previewLoading ? "Loading…" : "Preview Template"}
                </button>
                <select
                  aria-label="Filter email status"
                  value={statusFilter}
                  onChange={(event) => { setStatusFilter(event.target.value); setLogPage(1); }}
                  className="rounded-lg border t-border-subtle t-bg-card px-2.5 py-1.5 text-xs t-text-primary"
                >
                  <option value="ALL">All statuses</option>
                  <option value="SENT">Sent only</option>
                  <option value="FAILED">Failed only</option>
                  <option value="SIMULATED">Simulated only</option>
                </select>
                {(["todo", "eod", "monthly"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    disabled={sendingType !== null}
                    onClick={() => void triggerReportMail(type)}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {sendingType === type ? "Sending…" : `Send ${type.toUpperCase()}`}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => void loadEmailLogs(statusFilter, logPage, logPageSize)}
                  className="rounded-lg border t-border-subtle px-3 py-1.5 text-xs font-semibold t-text-primary hover:opacity-80"
                >
                  Refresh
                </button>
              </div>
            </div>
            {sendFeedback && (
              <p className="border-t t-border-subtle px-4 py-2 text-xs font-medium text-emerald-500">{sendFeedback}</p>
            )}
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className="border-y t-border-subtle text-xs uppercase t-text-muted">
                <tr>
                  {["Time", "Event", "From", "Recipient", "Subject", "Status", "Error / Note", "Action"].map((label) => (
                    <th className="px-4 py-3 font-semibold" key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y t-border-subtle">
                {(emailLogsData?.logs || []).map((log) => (
                  <tr className="t-text-primary" key={log.id}>
                    <td className="px-4 py-3 whitespace-nowrap text-xs">{formatLogTime(log.createdAt)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-xs font-medium">{log.eventType}</td>
                    <td className="px-4 py-3 text-xs">{senderFromMetadata(log.metadata)}</td>
                    <td className="px-4 py-3 text-xs">{log.recipient}</td>
                    <td className="px-4 py-3 text-xs max-w-[240px] truncate" title={log.subject || ""}>{log.subject || "—"}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          log.status === "SENT"
                            ? "bg-emerald-500/15 text-emerald-500"
                            : log.status === "FAILED"
                              ? "bg-red-500/15 text-red-500"
                              : "bg-amber-500/15 text-amber-500"
                        }`}
                      >
                        {log.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs max-w-[220px] truncate text-red-400" title={log.errorMessage || ""}>
                      {log.errorMessage || "—"}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedLog(log);
                          setDetailViewMode(htmlFromMetadata(log.metadata) ? "html" : "text");
                        }}
                        className="rounded-lg border t-border-subtle px-2.5 py-1 text-xs font-semibold t-text-primary hover:bg-indigo-600 hover:text-white hover:border-indigo-600 transition-colors cursor-pointer"
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
                {!logsLoading && !(emailLogsData?.logs.length) && (
                  <tr>
                    <td className="px-4 py-8 text-center t-text-muted" colSpan={8}>
                      No email delivery logs found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            <div className="work-items-pagination px-4 py-3 border-t t-border-subtle">
              <label>
                Rows per page
                <select
                  value={logPageSize}
                  onChange={(event) => { setLogPageSize(Number(event.target.value)); setLogPage(1); }}
                >
                  {[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
              <span>Page {logPage} of {emailLogsData?.totalPages ?? 1} ({emailLogsData?.total ?? 0} total)</span>
              <button type="button" disabled={logPage <= 1 || logsLoading} onClick={() => setLogPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" disabled={logPage >= (emailLogsData?.totalPages ?? 1) || logsLoading} onClick={() => setLogPage((p) => p + 1)}>Next</button>
            </div>
          </section>

          {selectedLog && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
              role="dialog"
              aria-modal="true"
              aria-label="Email delivery details"
              onClick={(event) => { if (event.target === event.currentTarget) setSelectedLog(null); }}
            >
              <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl border t-border-subtle t-bg-card p-6 shadow-2xl space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider t-text-muted">Email Log #{selectedLog.id} · {selectedLog.eventType}</p>
                    <h3 className="mt-1 text-lg font-bold t-text-primary">{selectedLog.subject || "No subject"}</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedLog(null)}
                    aria-label="Close email details"
                    className="rounded-lg border t-border-subtle px-2.5 py-1 text-sm font-semibold t-text-primary hover:opacity-80 cursor-pointer"
                  >
                    ×
                  </button>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 rounded-xl border t-border-subtle p-4 text-xs">
                  <div><span className="t-text-muted">Status:</span> <strong className="t-text-primary">{selectedLog.status}</strong></div>
                  <div><span className="t-text-muted">Time:</span> <strong className="t-text-primary">{formatLogTime(selectedLog.createdAt)}</strong></div>
                  <div><span className="t-text-muted">From:</span> <strong className="t-text-primary">{senderFromMetadata(selectedLog.metadata)}</strong></div>
                  <div><span className="t-text-muted">To:</span> <strong className="t-text-primary">{selectedLog.recipient}</strong></div>
                </div>

                {selectedLog.errorMessage && (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
                    <strong className="block mb-1">Error Message</strong>
                    <pre className="whitespace-pre-wrap break-words font-sans">{selectedLog.errorMessage}</pre>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <h4 className="text-xs font-semibold uppercase t-text-muted">Email Content</h4>
                    {htmlFromMetadata(selectedLog.metadata) && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDetailViewMode("html")}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${detailViewMode === "html" ? "bg-indigo-600 text-white" : "border t-border-subtle t-text-muted"}`}
                        >
                          HTML Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailViewMode("text")}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${detailViewMode === "text" ? "bg-indigo-600 text-white" : "border t-border-subtle t-text-muted"}`}
                        >
                          Plain Text
                        </button>
                      </div>
                    )}
                  </div>
                  {detailViewMode === "html" && htmlFromMetadata(selectedLog.metadata) ? (
                    <iframe
                      title="Email HTML preview"
                      sandbox=""
                      srcDoc={htmlFromMetadata(selectedLog.metadata) || ""}
                      className="w-full h-[420px] rounded-xl border t-border-subtle bg-white"
                    />
                  ) : (
                    <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border t-border-subtle p-3 text-xs t-text-primary font-sans">
                      {selectedLog.message || "No message body recorded."}
                    </pre>
                  )}
                </div>

                {formatMetadata(selectedLog.metadata) && (
                  <div>
                    <h4 className="text-xs font-semibold uppercase t-text-muted mb-1.5">Metadata</h4>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border t-border-subtle p-3 text-xs t-text-muted">
                      {formatMetadata(selectedLog.metadata)}
                    </pre>
                  </div>
                )}

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => setSelectedLog(null)}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}

          {previewReport && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
              role="dialog"
              aria-modal="true"
              aria-label="Live email template preview"
              onClick={(event) => { if (event.target === event.currentTarget) setPreviewReport(null); }}
            >
              <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border t-border-subtle t-bg-card p-6 shadow-2xl space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-indigo-400">Live Dynamic Email Template Preview · {previewReport.type.toUpperCase()}</p>
                    <h3 className="mt-1 text-base font-bold t-text-primary">{previewReport.subject}</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewReport(null)}
                    aria-label="Close template preview"
                    className="rounded-lg border t-border-subtle px-2.5 py-1 text-sm font-semibold t-text-primary hover:opacity-80 cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                <iframe
                  title="Live email template preview"
                  sandbox=""
                  srcDoc={previewReport.html}
                  className="w-full h-[65vh] rounded-xl border t-border-subtle bg-white"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPreviewReport(null)}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
