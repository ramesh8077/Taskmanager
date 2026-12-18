"use client";

import { useCallback, useEffect, useState } from "react";
import API from "@/lib/axios";

interface MySummary {
  tasks: number;
  openTasks: number;
  completedTasks: number;
  tickets: number;
  openTickets: number;
  resolvedTickets: number;
}

interface WorkReportData {
  type: string;
  periodKey: string;
  subject: string;
  html: string;
  text: string;
}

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

function formatLogTime(value: string): string {
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(dt);
}

/** Personal work report & sent email log view for Sub Managers, Team Leads, Employees, and Interns. */
export default function MyReportsWorkspace() {
  const [reportType, setReportType] = useState<"todo" | "eod" | "monthly">("todo");
  const [summary, setSummary] = useState<MySummary | null>(null);
  const [report, setReport] = useState<WorkReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [viewMode, setViewMode] = useState<"html" | "text">("html");

  const [emailLogsData, setEmailLogsData] = useState<EmailLogsResponse | null>(null);
  const [logsLoading, setLogsLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [logPage, setLogPage] = useState<number>(1);
  const [logPageSize, setLogPageSize] = useState<number>(10);
  const [selectedLog, setSelectedLog] = useState<EmailLogItem | null>(null);
  const [detailViewMode, setDetailViewMode] = useState<"html" | "text">("html");

  const loadMyReport = useCallback(async (type = reportType, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const response = await API.get<{
        success: boolean;
        data: { summary: MySummary; report: WorkReportData };
        message?: string;
      }>("/reports/my", { params: { type }, signal });
      setSummary(response.data.data.summary);
      setReport(response.data.data.report);
    } catch (requestError) {
      if (signal?.aborted) return;
      setError((requestError as { response?: { data?: { message?: string } } }).response?.data?.message || "Could not load your report.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [reportType]);

  const loadMyEmailLogs = useCallback(async (filter = statusFilter, page = logPage, pageSize = logPageSize, signal?: AbortSignal) => {
    setLogsLoading(true);
    try {
      const params: Record<string, string | number> = { page, pageSize };
      if (filter !== "ALL") params.status = filter;
      const response = await API.get<{ success: boolean; data: EmailLogsResponse }>("/reports/my/email-logs", { params, signal });
      setEmailLogsData(response.data.data);
    } catch {
      // Keep base report visible even if logs fail.
    } finally {
      if (!signal?.aborted) setLogsLoading(false);
    }
  }, [statusFilter, logPage, logPageSize]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadMyReport(reportType, controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadMyReport, reportType]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadMyEmailLogs(statusFilter, logPage, logPageSize, controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadMyEmailLogs, statusFilter, logPage, logPageSize]);

  useEffect(() => {
    if (!selectedLog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedLog(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedLog]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="dashboard-page-title">My Reports</h1>
        <p className="dashboard-page-subtitle">Your personal To-Do, Day-End (EOD), and Monthly work reports and sent email history.</p>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-500/30 p-4 text-sm text-red-500" role="alert">
          {error} <button className="ml-2 underline" onClick={() => void loadMyReport(reportType)} type="button">Retry</button>
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: "My total tasks", value: summary?.tasks },
              { label: "My open tasks", value: summary?.openTasks },
              { label: "My completed tasks", value: summary?.completedTasks },
              { label: "Task completion", value: summary?.tasks ? `${Math.round((summary.completedTasks / summary.tasks) * 100)}%` : "0%" },
              { label: "My total tickets", value: summary?.tickets },
              { label: "My open tickets", value: summary?.openTickets },
              { label: "My resolved tickets", value: summary?.resolvedTickets },
              { label: "Emails sent", value: emailLogsData?.counts.SENT ?? 0 },
            ].map((stat) => (
              <div className="rounded-xl border t-border-subtle t-bg-card p-4" key={stat.label}>
                <p className="text-xs t-text-muted">{stat.label}</p>
                <p className="mt-1 text-2xl font-bold t-text-primary">{loading ? "—" : stat.value}</p>
              </div>
            ))}
          </div>

          <section className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold t-text-primary">My Work Report Preview</h2>
                <p className="text-xs t-text-muted">{report?.subject || "Loading report…"}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(["todo", "eod", "monthly"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setReportType(type)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      reportType === type
                        ? "bg-indigo-600 text-white"
                        : "border t-border-subtle t-text-primary hover:opacity-80"
                    }`}
                  >
                    {type === "todo" ? "Morning To-Do" : type === "eod" ? "EOD Report" : "Monthly Report"}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setViewMode((m) => (m === "html" ? "text" : "html"))}
                  className="rounded-lg border t-border-subtle px-3 py-1.5 text-xs font-semibold t-text-primary hover:opacity-80 cursor-pointer"
                >
                  {viewMode === "html" ? "Plain Text" : "HTML View"}
                </button>
              </div>
            </div>

            {loading ? (
              <p className="py-10 text-center text-sm t-text-muted">Loading your report…</p>
            ) : report ? (
              viewMode === "html" ? (
                <iframe
                  title="My work report preview"
                  sandbox=""
                  srcDoc={report.html}
                  className="w-full h-[540px] rounded-xl border t-border-subtle bg-white"
                />
              ) : (
                <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border t-border-subtle p-4 text-xs t-text-primary font-sans">
                  {report.text}
                </pre>
              )
            ) : null}
          </section>

          <section className="overflow-x-auto rounded-xl border t-border-subtle t-bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
              <div>
                <h2 className="text-lg font-semibold t-text-primary">My Sent Report Emails</h2>
                <p className="text-xs t-text-muted">
                  Sent: <strong>{emailLogsData?.counts.SENT ?? 0}</strong> · Failed: <strong>{emailLogsData?.counts.FAILED ?? 0}</strong> · Simulated: <strong>{emailLogsData?.counts.SIMULATED ?? 0}</strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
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
                <button
                  type="button"
                  onClick={() => void loadMyEmailLogs(statusFilter, logPage, logPageSize)}
                  className="rounded-lg border t-border-subtle px-3 py-1.5 text-xs font-semibold t-text-primary hover:opacity-80 cursor-pointer"
                >
                  Refresh
                </button>
              </div>
            </div>

            <table className="w-full min-w-[840px] text-left text-sm">
              <thead className="border-y t-border-subtle text-xs uppercase t-text-muted">
                <tr>
                  {["Time", "Event", "To", "Subject", "Status", "Error / Note", "Action"].map((label) => (
                    <th className="px-4 py-3 font-semibold" key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y t-border-subtle">
                {(emailLogsData?.logs || []).map((log) => (
                  <tr className="t-text-primary" key={log.id}>
                    <td className="px-4 py-3 whitespace-nowrap text-xs">{formatLogTime(log.createdAt)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-xs font-medium">{log.eventType}</td>
                    <td className="px-4 py-3 text-xs">{log.recipient}</td>
                    <td className="px-4 py-3 text-xs max-w-[260px] truncate" title={log.subject || ""}>{log.subject || "—"}</td>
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
                    <td className="px-4 py-3 text-xs max-w-[200px] truncate text-red-400" title={log.errorMessage || ""}>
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
                    <td className="px-4 py-8 text-center t-text-muted" colSpan={7}>
                      No sent report emails found yet.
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
              aria-label="My email delivery details"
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
                      title="My email HTML preview"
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
        </>
      )}
    </div>
  );
}
