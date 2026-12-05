"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";

interface ProjectOption {
  id: number;
  title: string;
  clientName?: string | null;
  defaultHourlyRate?: number;
  isBillable?: boolean;
}

interface TaskOption {
  id: number;
  title: string;
  projectId?: number | null;
}

interface TimesheetEntry {
  id: number;
  workDate: string;
  projectId: number | null;
  taskId: number | null;
  clientName: string | null;
  workDescription: string;
  hours: number;
  isBillable: boolean;
  hourlyRate: number;
  billableAmount: number;
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
  reviewNote: string | null;
  project?: { id: number; title: string; clientName: string | null } | null;
  task?: { id: number; title: string } | null;
}

interface ReconciliationRow {
  date: string;
  attendanceHours: number;
  mappedHours: number;
  unmappedHours: number;
}

export default function EmployeeTimesheetsTab({ month }: { month: string }) {
  const [entries, setEntries] = useState<TimesheetEntry[]>([]);
  const [reconciliation, setReconciliation] = useState<ReconciliationRow[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [tasks, setTasks] = useState<TaskOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [workDate, setWorkDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [projectId, setProjectId] = useState("");
  const [taskId, setTaskId] = useState("");
  const [clientName, setClientName] = useState("");
  const [hours, setHours] = useState("2");
  const [isBillable, setIsBillable] = useState(true);
  const [hourlyRate, setHourlyRate] = useState("0");
  const [workDescription, setWorkDescription] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [tsRes, projRes, taskRes] = await Promise.all([
        API.get<{
          success: boolean;
          data: { entries: TimesheetEntry[]; reconciliation: ReconciliationRow[] };
        }>("/timesheets", { params: { month, scope: "own" } }),
        API.get<{ success: boolean; data: { projects: ProjectOption[] } }>("/projects").catch(() => ({
          data: { data: { projects: [] } },
        })),
        API.get<{ success: boolean; data: { tasks: TaskOption[] } }>("/tasks", {
          params: { assignedToMe: "true", pageSize: 50 },
        }).catch(() => ({ data: { data: { tasks: [] } } })),
      ]);
      setEntries(tsRes.data.data.entries || []);
      setReconciliation(tsRes.data.data.reconciliation || []);
      setProjects(projRes.data.data?.projects || []);
      setTasks(taskRes.data.data?.tasks || []);
    } catch {
      toast.error("Unable to load your timesheets.");
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAll();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAll]);

  function handleProjectChange(nextId: string) {
    setProjectId(nextId);
    const match = projects.find((p) => String(p.id) === nextId);
    if (match) {
      if (match.clientName) setClientName(match.clientName);
      if (match.defaultHourlyRate !== undefined) setHourlyRate(String(match.defaultHourlyRate));
      if (match.isBillable !== undefined) setIsBillable(Boolean(match.isBillable));
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await API.post("/timesheets", {
        workDate,
        projectId: projectId ? Number(projectId) : null,
        taskId: taskId ? Number(taskId) : null,
        clientName: clientName.trim() || null,
        workDescription: workDescription.trim(),
        hours: Number(hours),
        isBillable,
        hourlyRate: Number(hourlyRate || 0),
        status: "SUBMITTED",
      });
      toast.success("Timesheet entry logged & submitted.");
      setWorkDescription("");
      await loadAll();
    } catch (error) {
      const msg =
        (error as { response?: { data?: { message?: string } } }).response?.data?.message ||
        "Could not log timesheet.";
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(id: number) {
    try {
      await API.delete(`/timesheets/${id}`);
      toast.success("Timesheet entry deleted.");
      await loadAll();
    } catch {
      toast.error("Could not delete entry.");
    }
  }

  const todayRecon = useMemo(
    () => reconciliation.find((r) => r.date === workDate) || null,
    [reconciliation, workDate]
  );

  const monthTotals = useMemo(() => {
    const total = entries.reduce((sum, e) => sum + Number(e.hours || 0), 0);
    const billable = entries.filter((e) => e.isBillable).reduce((sum, e) => sum + Number(e.hours || 0), 0);
    const revenue = entries.reduce((sum, e) => sum + Number(e.billableAmount || 0), 0);
    return {
      total: Number(total.toFixed(2)),
      billable: Number(billable.toFixed(2)),
      revenue: Number(revenue.toFixed(2)),
    };
  }, [entries]);

  return (
    <div className="space-y-3.5">
      <div className="grid gap-2.5 sm:grid-cols-3">
        <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
          <p className="text-xs t-text-muted">Logged This Month ({month})</p>
          <p className="mt-1 text-xl font-bold t-text-primary">{monthTotals.total}h</p>
        </div>
        <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
          <p className="text-xs t-text-muted">Billable Hours</p>
          <p className="mt-1 text-xl font-bold text-emerald-500">{monthTotals.billable}h</p>
        </div>
        <div className="rounded-xl border t-border-subtle t-bg-card p-3.5">
          <p className="text-xs t-text-muted">Billable Value</p>
          <p className="mt-1 text-xl font-bold text-[var(--accent)]">₹{monthTotals.revenue.toLocaleString("en-IN")}</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <form onSubmit={(e) => void handleSubmit(e)} className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold t-text-primary">Log Project / Client Hours</h2>
            {todayRecon && (
              <span className="text-[11px] t-text-muted">
                Attendance: <strong>{todayRecon.attendanceHours}h</strong> · Mapped: <strong>{todayRecon.mappedHours}h</strong> · Unmapped:{" "}
                <strong className={todayRecon.unmappedHours > 0 ? "text-amber-500" : "text-emerald-500"}>
                  {todayRecon.unmappedHours}h
                </strong>
              </span>
            )}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="text-xs t-text-secondary">
              Work Date
              <input
                type="date"
                required
                value={workDate}
                onChange={(e) => setWorkDate(e.target.value)}
                className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
              />
            </label>
            <label className="text-xs t-text-secondary">
              Hours Worked
              <input
                type="number"
                required
                min={0.25}
                max={24}
                step={0.25}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
                className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
              />
            </label>
            <label className="text-xs t-text-secondary">
              Project
              <select
                value={projectId}
                onChange={(e) => handleProjectChange(e.target.value)}
                className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
              >
                <option value="">General / No Project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                    {p.clientName ? ` (${p.clientName})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs t-text-secondary">
              Task (Optional)
              <select
                value={taskId}
                onChange={(e) => setTaskId(e.target.value)}
                className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
              >
                <option value="">None</option>
                {tasks
                  .filter((t) => !projectId || !t.projectId || String(t.projectId) === projectId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </select>
            </label>
            <label className="text-xs t-text-secondary">
              Client Name
              <input
                type="text"
                placeholder="e.g. Acme Corp / Internal"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
              />
            </label>
            <label className="text-xs t-text-secondary">
              Hourly Rate (₹)
              <input
                type="number"
                min={0}
                step={50}
                value={hourlyRate}
                onChange={(e) => setHourlyRate(e.target.value)}
                className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 text-xs t-text-secondary">
            <input
              type="checkbox"
              checked={isBillable}
              onChange={(e) => setIsBillable(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            Billable Client Work
          </label>

          <textarea
            required
            minLength={3}
            rows={2}
            placeholder="Describe work completed for this project / client…"
            value={workDescription}
            onChange={(e) => setWorkDescription(e.target.value)}
            className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 text-xs t-text-primary"
          />

          <button
            type="submit"
            disabled={submitting}
            className="work-item-create-button is-primary !min-h-[34px] !text-xs"
          >
            {submitting ? "Saving…" : "Log & Submit Time"}
          </button>
        </form>

        <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-2.5">
          <h2 className="text-sm font-semibold t-text-primary">
            My Timesheet Logs ({entries.length})
          </h2>
          {loading ? (
            <p className="text-xs t-text-muted">Loading entries…</p>
          ) : entries.length === 0 ? (
            <p className="text-xs t-text-muted py-4">No project hours logged for {month} yet.</p>
          ) : (
            <ul className="space-y-2 max-h-80 overflow-y-auto pr-1 text-xs">
              {entries.map((e) => (
                <li key={e.id} className="rounded-lg border t-border-subtle p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold t-text-primary">
                      {e.workDate} · {e.hours}h · {e.project?.title || "General"}
                    </span>
                    <span className="rounded-full border t-border-subtle px-2 py-0.5 text-[10px] font-semibold t-text-primary">
                      {e.status}
                    </span>
                  </div>
                  <p className="text-[11px] t-text-muted">
                    Client: {e.clientName || e.project?.clientName || "Internal"}
                    {e.task ? ` · Task: ${e.task.title}` : ""}
                    {e.isBillable ? ` · Billable (₹${e.billableAmount})` : " · Non-billable"}
                  </p>
                  <p className="t-text-secondary">{e.workDescription}</p>
                  {e.status !== "APPROVED" && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(e.id)}
                      className="text-[11px] text-red-500 underline"
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
