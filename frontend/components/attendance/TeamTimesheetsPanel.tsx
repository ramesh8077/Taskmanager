"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";

interface TimesheetEntryItem {
  id: number;
  userId: number;
  workDate: string;
  clientName: string | null;
  workDescription: string;
  hours: number;
  isBillable: boolean;
  hourlyRate: number;
  billableAmount: number;
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
  reviewNote: string | null;
  user?: { id: number; name: string; department: string; employeeId: string };
  project?: { id: number; title: string; clientName: string | null };
  task?: { id: number; title: string };
}

interface BillingSummary {
  month: string;
  totals: {
    totalHours: number;
    billableHours: number;
    nonBillableHours: number;
    utilizationPercent: number;
    totalBillableAmount: number;
  };
  byProject: { projectId: number | null; projectTitle: string; clientName: string; totalHours: number; billableHours: number; billableAmount: number }[];
  byClient: { clientName: string; totalHours: number; billableHours: number; billableAmount: number }[];
  byMember: { userId: number; name: string; department: string; totalHours: number; billableHours: number; billableAmount: number }[];
}

export default function TeamTimesheetsPanel({ month }: { month: string }) {
  const { user } = useAuth();
  const [entries, setEntries] = useState<TimesheetEntryItem[]>([]);
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  const canApprove = can(user, "timesheet:approve");
  const scope = can(user, "timesheet:view:any") ? "all" : "team";

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, sumRes] = await Promise.all([
        API.get<{ success: boolean; data: { entries: TimesheetEntryItem[] } }>("/timesheets", {
          params: { month, scope, status: statusFilter },
        }),
        API.get<{ success: boolean; data: BillingSummary }>("/timesheets/summary", {
          params: { month, scope },
        }),
      ]);
      setEntries(listRes.data.data.entries || []);
      setSummary(sumRes.data.data);
    } catch {
      toast.error("Unable to load team timesheets & billing summary.");
    } finally {
      setLoading(false);
    }
  }, [month, scope, statusFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  async function handleReview(id: number, decision: "APPROVED" | "REJECTED") {
    setBusyId(id);
    try {
      await API.put(`/timesheets/${id}/review`, { decision });
      toast.success(`Timesheet ${decision.toLowerCase()}.`);
      await loadData();
    } catch {
      toast.error("Could not update timesheet status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleExport() {
    try {
      const resp = await API.get("/timesheets/export", {
        params: { month, scope },
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(new Blob([resp.data]));
      const link = document.createElement("a");
      link.href = url;
      link.download = `timesheets-billing-${month}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error("Unable to export timesheets CSV.");
    }
  }

  return (
    <div className="space-y-3.5">
      <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold t-text-primary">
              Project &amp; Client Timesheets · Billing &amp; Productivity ({month})
            </h2>
            <p className="text-[11px] t-text-muted">
              Track billable client hours, project utilization, and approve team timesheet logs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Filter timesheet status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1 text-xs t-text-primary"
            >
              <option value="ALL">All Statuses</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
            </select>
            <button type="button" onClick={() => void handleExport()} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
              Export Billing CSV
            </button>
          </div>
        </div>

        {summary && (
          <div className="grid gap-2 sm:grid-cols-4">
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Total Logged Hours</p>
              <p className="text-base font-bold t-text-primary">{summary.totals.totalHours}h</p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Billable vs Non-Billable</p>
              <p className="text-base font-bold text-emerald-500">
                {summary.totals.billableHours}h <span className="text-xs t-text-muted font-normal">/ {summary.totals.nonBillableHours}h</span>
              </p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Billable Utilization</p>
              <p className="text-base font-bold text-[var(--accent)]">{summary.totals.utilizationPercent}%</p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Billable Revenue</p>
              <p className="text-base font-bold t-text-primary">₹{summary.totals.totalBillableAmount.toLocaleString("en-IN")}</p>
            </div>
          </div>
        )}

        {summary && (summary.byProject.length > 0 || summary.byClient.length > 0) && (
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-lg border t-border-subtle p-3 space-y-2">
              <h3 className="text-xs font-semibold t-text-primary">Project Breakdown</h3>
              <div className="space-y-1 text-xs max-h-40 overflow-y-auto">
                {summary.byProject.map((p, idx) => (
                  <div key={`${p.projectId}-${idx}`} className="flex items-center justify-between border-b t-border-subtle py-1 last:border-0">
                    <span>
                      <strong className="t-text-primary">{p.projectTitle}</strong>{" "}
                      <span className="text-[10px] t-text-muted">({p.clientName})</span>
                    </span>
                    <span className="t-text-secondary">
                      {p.billableHours}h / {p.totalHours}h · <strong>₹{p.billableAmount.toLocaleString("en-IN")}</strong>
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-lg border t-border-subtle p-3 space-y-2">
              <h3 className="text-xs font-semibold t-text-primary">Client Breakdown</h3>
              <div className="space-y-1 text-xs max-h-40 overflow-y-auto">
                {summary.byClient.map((c) => (
                  <div key={c.clientName} className="flex items-center justify-between border-b t-border-subtle py-1 last:border-0">
                    <strong className="t-text-primary">{c.clientName}</strong>
                    <span className="t-text-secondary">
                      {c.billableHours}h billable / {c.totalHours}h · <strong>₹{c.billableAmount.toLocaleString("en-IN")}</strong>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {loading ? (
          <p className="text-xs t-text-muted py-4">Loading timesheets…</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b t-border-subtle t-text-muted">
                  <th className="py-2 pr-3">Date &amp; Member</th>
                  <th className="py-2 pr-3">Client / Project / Task</th>
                  <th className="py-2 pr-3">Work Description</th>
                  <th className="py-2 pr-3">Hours &amp; Billing</th>
                  <th className="py-2 pr-3">Status</th>
                  {canApprove && <th className="py-2">Review</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {entries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-5 text-center t-text-muted">
                      No timesheet entries logged for this filter.
                    </td>
                  </tr>
                ) : (
                  entries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="py-2 pr-3">
                        <p className="font-semibold t-text-primary">{entry.workDate}</p>
                        <p className="text-[10px] t-text-muted">{entry.user?.name || "Member"}</p>
                      </td>
                      <td className="py-2 pr-3">
                        <p className="font-medium t-text-primary">{entry.project?.title || "General"}</p>
                        <p className="text-[10px] t-text-muted">
                          Client: {entry.clientName || entry.project?.clientName || "Internal"}
                          {entry.task ? ` · Task: ${entry.task.title}` : ""}
                        </p>
                      </td>
                      <td className="py-2 pr-3 t-text-secondary max-w-xs">{entry.workDescription}</td>
                      <td className="py-2 pr-3 t-text-secondary">
                        <strong>{entry.hours}h</strong> ·{" "}
                        {entry.isBillable ? `Billable (₹${entry.billableAmount})` : "Non-billable"}
                      </td>
                      <td className="py-2 pr-3">
                        <span className="rounded-full border t-border-subtle px-2 py-0.5 text-[10px] font-semibold t-text-primary">
                          {entry.status}
                        </span>
                      </td>
                      {canApprove && (
                        <td className="py-2">
                          {entry.status === "SUBMITTED" ? (
                            <div className="flex gap-1">
                              <button
                                type="button"
                                disabled={busyId === entry.id}
                                onClick={() => void handleReview(entry.id, "APPROVED")}
                                className="work-item-create-button is-primary !min-h-[26px] !px-2 !text-[10px]"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busyId === entry.id}
                                onClick={() => void handleReview(entry.id, "REJECTED")}
                                className="work-item-create-button !min-h-[26px] !px-2 !text-[10px] !border-red-500/40 !text-red-500"
                              >
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-[10px] t-text-muted">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
