"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";
import type { Position } from "@/lib/navConfig";
import WorkItemDetails from "@/components/WorkItemDetails";
import type { WorkItem } from "@/components/WorkItemsTable";

interface MemberWorkload {
  activeTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  overdueTasks: number;
  openTickets: number;
  totalActiveWork: number;
  totalOverdueWork: number;
  loadLevel: "LIGHT" | "MODERATE" | "HEAVY";
}

interface ProjectMember {
  id: number;
  name: string;
  email: string;
  department: string;
  position: string;
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  overdueTasks: number;
  totalTickets: number;
  openTickets: number;
  overdueTickets: number;
  attendanceToday?: {
    status: string;
    workMode: string;
    isCheckedIn: boolean;
    isOnBreak: boolean;
    label: string;
  } | null;
  workload?: MemberWorkload | null;
}

interface ProjectTaskRow {
  id: number;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  progress: number;
  startDate?: string | null;
  dueDate: string | null;
  completedAt?: string | null;
  createdAt: string;
  assignee?: {
    id: number;
    name: string;
    email?: string;
    department: string;
    position: Position;
  } | null;
}

interface ProjectTicketRow {
  id: number;
  ticketId?: string | null;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  progress?: number;
  startDate?: string | null;
  deadline?: string | null;
  createdAt: string;
  assignee?: {
    id: number;
    name: string;
    email?: string;
    department: string;
    position: Position;
  } | null;
  creator?: {
    id: number;
    name: string;
    position?: Position;
  } | null;
}

interface UpcomingDelivery {
  type: "task" | "ticket";
  id: number;
  referenceId: string;
  title: string;
  status: string;
  priority: string;
  progress: number;
  startDate: string | null;
  dueDate: string;
  assignee: ProjectTaskRow["assignee"];
  isOverdue: boolean;
  isDueToday: boolean;
  daysRemaining: number;
  daysOverdue: number;
}

interface ProjectDetailData {
  id: number;
  title: string;
  description: string;
  department: string | null;
  createdAt: string;
  creator?: { id: number; name: string; email?: string } | null;
  tasks: ProjectTaskRow[];
  tickets?: ProjectTicketRow[];
  teamMembers?: ProjectMember[];
  upcomingDeliveries?: UpcomingDelivery[];
  stats: {
    totalTasks: number;
    inProgressTasks: number;
    pendingTasks: number;
    completedTasks: number;
    blockedTasks: number;
    totalTickets: number;
    openTickets: number;
    completionRate: number;
  };
  overview?: {
    totalWorkItems: number;
    completedWorkItems: number;
    overallCompletionRate: number;
    completedTickets: number;
    overdueTasks: number;
    overdueTickets: number;
    teamCount: number;
  };
}

type WorkFilter = "active" | "all" | "tasks" | "tickets" | "done";

function formatShortDate(value: string | null | undefined) {
  if (!value) return "No deadline";
  return new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString();
}

function isDoneStatus(type: "task" | "ticket", status: string) {
  if (type === "task") return ["Completed", "DONE"].includes(status);
  return ["Resolved", "Closed", "DONE"].includes(status);
}

function isProcessingStatus(status: string) {
  return ["In-Progress", "IN_PROGRESS", "IN_REVIEW"].includes(status);
}

function statusPillClass(type: "task" | "ticket", status: string) {
  if (isDoneStatus(type, status)) {
    return "border-emerald-400 bg-emerald-100 text-emerald-900 dark:border-emerald-500/45 dark:bg-emerald-950/60 dark:text-emerald-200";
  }
  if (isProcessingStatus(status)) {
    return "border-sky-400 bg-sky-100 text-sky-900 dark:border-sky-500/45 dark:bg-sky-950/60 dark:text-sky-200";
  }
  if (status === "BLOCKED") {
    return "border-red-400 bg-red-100 text-red-900 dark:border-red-500/45 dark:bg-red-950/60 dark:text-red-200";
  }
  return "border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-500/45 dark:bg-amber-950/60 dark:text-amber-200";
}

function presenceTone(label?: string | null) {
  if (!label) return "border t-border-subtle t-text-muted";
  if (label.startsWith("Working")) {
    return "border-emerald-400 bg-emerald-100 text-emerald-900 dark:border-emerald-500/45 dark:bg-emerald-950/60 dark:text-emerald-200";
  }
  if (label === "On Break" || label.startsWith("Late")) {
    return "border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-500/45 dark:bg-amber-950/60 dark:text-amber-200";
  }
  if (label === "On Leave") {
    return "border-violet-400 bg-violet-100 text-violet-900 dark:border-violet-500/45 dark:bg-violet-950/60 dark:text-violet-200";
  }
  return "border-slate-300 bg-slate-100 text-slate-800 dark:border-slate-600/50 dark:bg-slate-800/60 dark:text-slate-200";
}

export default function ProjectDetailsWorkspace({ projectId }: { projectId: string }) {
  const { user } = useAuth();
  const [project, setProject] = useState<ProjectDetailData | null>(null);
  const [assignableUsers, setAssignableUsers] = useState<NonNullable<WorkItem["assignedTo"]>[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<WorkFilter>("active");
  const [search, setSearch] = useState("");
  const [selectedItem, setSelectedItem] = useState<WorkItem | null>(null);
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const [savingDesc, setSavingDesc] = useState(false);

  const canViewMemberProfile = can(user, "user:view:any") || can(user, "user:view:team");

  const loadProject = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      else setLoading(true);
      setError("");
      try {
        const [projRes, memRes] = await Promise.all([
          API.get<{ success: boolean; data: { project: ProjectDetailData } }>(`/projects/${projectId}`),
          API.get<{ data: { members: NonNullable<WorkItem["assignedTo"]>[] } }>("/users/members").catch(() => null),
        ]);
        const nextProject = projRes.data.data.project;
        setProject(nextProject);
        setDescDraft(nextProject.description || "");
        if (memRes?.data?.data?.members) {
          setAssignableUsers(memRes.data.data.members);
        }
      } catch (err) {
        setError(
          (err as { response?: { data?: { message?: string } } }).response?.data?.message ||
            "Could not load project details."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [projectId]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadProject(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadProject]);

  const combinedItems = useMemo<WorkItem[]>(() => {
    if (!project) return [];
    const taskItems: WorkItem[] = (project.tasks || []).map((t) => ({
      type: "task",
      id: t.id,
      referenceId: `TASK-${t.id}`,
      title: t.title,
      description: t.description,
      assignedTo: t.assignee
        ? {
            id: t.assignee.id,
            name: t.assignee.name,
            department: t.assignee.department,
            position: t.assignee.position,
          }
        : null,
      createdBy: null,
      createdAt: t.createdAt,
      department: project.department || "—",
      projectId: project.id,
      project: { id: project.id, title: project.title, department: project.department },
      priority: t.priority,
      rawPriority: t.priority,
      deadline: t.dueDate,
      startDate: t.startDate || null,
      status: t.status,
      rawStatus: t.status,
      progress: t.status === "Completed" || t.status === "DONE" ? 100 : Number(t.progress || 0),
    }));

    const ticketItems: WorkItem[] = (project.tickets || []).map((k) => ({
      type: "ticket",
      id: k.id,
      referenceId: k.ticketId || `TCK-${k.id}`,
      title: k.title,
      description: k.description,
      assignedTo: k.assignee
        ? {
            id: k.assignee.id,
            name: k.assignee.name,
            department: k.assignee.department,
            position: k.assignee.position,
          }
        : null,
      createdBy: k.creator
        ? { id: k.creator.id, name: k.creator.name, position: k.creator.position || "EMPLOYEE" }
        : null,
      createdAt: k.createdAt,
      department: project.department || "—",
      projectId: project.id,
      project: { id: project.id, title: project.title, department: project.department },
      priority: k.priority,
      rawPriority: k.priority,
      deadline: k.deadline || null,
      startDate: k.startDate || null,
      status: k.status,
      rawStatus: k.status,
      progress: isDoneStatus("ticket", k.status) ? 100 : Number(k.progress || 0),
    }));

    return [...taskItems, ...ticketItems];
  }, [project]);

  const itemByKey = useMemo(() => {
    const map = new Map<string, WorkItem>();
    for (const item of combinedItems) {
      map.set(`${item.type}:${item.id}`, item);
    }
    return map;
  }, [combinedItems]);

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = combinedItems.filter((item) => {
      const done = isDoneStatus(item.type, item.rawStatus);
      if (filter === "active" && done) return false;
      if (filter === "tasks" && item.type !== "task") return false;
      if (filter === "tickets" && item.type !== "ticket") return false;
      if (filter === "done" && !done) return false;
      if (!query) return true;
      return [item.title, item.referenceId, item.assignedTo?.name, item.status, item.priority]
        .some((v) => v?.toLowerCase().includes(query));
    });

    if (filter === "active") {
      list.sort((a, b) => {
        const aProc = isProcessingStatus(a.rawStatus) ? 0 : 1;
        const bProc = isProcessingStatus(b.rawStatus) ? 0 : 1;
        if (aProc !== bProc) return aProc - bProc;
        return (a.deadline || "9999-12-31").localeCompare(b.deadline || "9999-12-31");
      });
    }
    return list;
  }, [combinedItems, filter, search]);

  async function saveDescription() {
    if (!project) return;
    const trimmed = descDraft.trim();
    if (!trimmed) {
      toast.error("Project description cannot be empty.");
      return;
    }
    setSavingDesc(true);
    try {
      await API.put(`/projects/${project.id}/description`, { description: trimmed });
      setProject((prev) => (prev ? { ...prev, description: trimmed } : prev));
      setEditingDesc(false);
      toast.success("Project description updated.");
    } catch (err) {
      toast.error(
        (err as { response?: { data?: { message?: string } } }).response?.data?.message ||
          "Could not save project description."
      );
    } finally {
      setSavingDesc(false);
    }
  }

  if (loading) {
    return (
      <div className="dashboard-page">
        <p className="p-6 text-sm t-text-muted" role="status">Loading project workspace…</p>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="dashboard-page space-y-3">
        <Link href="/dashboard/projects" className="text-xs font-semibold text-indigo-500 hover:underline">
          ← Back to Projects
        </Link>
        <div className="rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-sm text-red-600 dark:text-red-300" role="alert">
          {error || "Project not found."}
        </div>
      </div>
    );
  }

  const canEditDescription =
    user?.position === "MANAGER" || Number(project.creator?.id) === Number(user?.id);
  const overallPct = project.overview?.overallCompletionRate ?? project.stats.completionRate;
  const totalItems = project.overview?.totalWorkItems ?? project.stats.totalTasks + project.stats.totalTickets;
  const completedItems = project.overview?.completedWorkItems ?? project.stats.completedTasks;
  const totalOverdue =
    (project.overview?.overdueTasks ?? 0) + (project.overview?.overdueTickets ?? 0);
  const teamMembers = project.teamMembers || [];
  const upcomingDeliveries = project.upcomingDeliveries || [];

  return (
    <section className="dashboard-page !gap-4">
      {/* Top Breadcrumb + Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Link href="/dashboard/projects" className="text-xs font-semibold text-indigo-500 hover:underline">
            ← Back to Projects
          </Link>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <span className="rounded-full border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-500">
              {project.department || "Workspace"}
            </span>
            <span className="text-xs t-text-muted">
              Created by {project.creator?.name || "Unknown"} · {formatShortDate(project.createdAt)}
            </span>
          </div>
          <h1 className="dashboard-page-title">{project.title}</h1>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void loadProject(true)}
          className="work-item-create-button !min-h-[34px] !text-xs"
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {/* Description + Overall Progress Card */}
      <div className="rounded-xl border t-border-subtle t-bg-card p-5 space-y-4">
        {editingDesc ? (
          <div className="space-y-2">
            <textarea
              aria-label="Project description"
              rows={3}
              value={descDraft}
              disabled={savingDesc}
              onChange={(e) => setDescDraft(e.target.value)}
              className="w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] p-2.5 text-sm t-text-primary"
            />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={savingDesc}
                onClick={() => void saveDescription()}
                className="work-item-create-button is-primary !min-h-[32px] !text-xs"
              >
                {savingDesc ? "Saving…" : "Save description"}
              </button>
              <button
                type="button"
                disabled={savingDesc}
                onClick={() => {
                  setEditingDesc(false);
                  setDescDraft(project.description || "");
                }}
                className="work-item-dialog-cancel !min-h-[32px] !text-xs"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-start justify-between gap-3">
            <p className="whitespace-pre-line text-sm t-text-secondary">{project.description}</p>
            {canEditDescription && (
              <button
                type="button"
                onClick={() => setEditingDesc(true)}
                className="shrink-0 text-xs font-semibold text-indigo-500 hover:underline"
              >
                Edit
              </button>
            )}
          </div>
        )}

        <div className="space-y-1.5 border-t t-border-subtle pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold t-text-primary">
              Overall Project Completion: {overallPct}% ({completedItems}/{totalItems} work items finished)
            </span>
            <div className="flex flex-wrap gap-1.5">
              <span className="rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-900 dark:bg-sky-950/60 dark:text-sky-200">
                {project.stats.inProgressTasks} Processing
              </span>
              <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                {project.stats.pendingTasks} Pending
              </span>
              <span className="rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
                {project.stats.completedTasks} Tasks Done
              </span>
              {totalOverdue > 0 && (
                <span className="rounded bg-red-100 px-2 py-0.5 font-semibold text-red-900 dark:bg-red-950/60 dark:text-red-200">
                  {totalOverdue} Overdue
                </span>
              )}
            </div>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-500/15">
            <div
              className="h-full bg-emerald-500 transition-all"
              style={{ width: `${overallPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border t-border-subtle t-bg-card p-4">
          <p className="text-xs t-text-muted">Tasks</p>
          <p className="mt-1 text-2xl font-bold t-text-primary">{project.stats.totalTasks}</p>
          <p className="mt-0.5 text-[11px] t-text-muted">
            {project.stats.completedTasks} done · {project.stats.totalTasks - project.stats.completedTasks} active
          </p>
        </div>
        <div className="rounded-xl border t-border-subtle t-bg-card p-4">
          <p className="text-xs t-text-muted">Tickets</p>
          <p className="mt-1 text-2xl font-bold t-text-primary">{project.stats.totalTickets}</p>
          <p className="mt-0.5 text-[11px] t-text-muted">
            {project.stats.openTickets} open · {project.overview?.completedTickets ?? 0} resolved
          </p>
        </div>
        <div className="rounded-xl border t-border-subtle t-bg-card p-4">
          <p className="text-xs t-text-muted">Assigned Team</p>
          <p className="mt-1 text-2xl font-bold t-text-primary">{teamMembers.length}</p>
          <p className="mt-0.5 text-[11px] t-text-muted">Contributors on this project</p>
        </div>
        <div className="rounded-xl border t-border-subtle t-bg-card p-4">
          <p className="text-xs t-text-muted">Upcoming / Overdue</p>
          <p className={`mt-1 text-2xl font-bold ${totalOverdue > 0 ? "text-red-500" : "t-text-primary"}`}>
            {upcomingDeliveries.length}
          </p>
          <p className="mt-0.5 text-[11px] t-text-muted">
            {totalOverdue > 0 ? `${totalOverdue} overdue · open deliveries` : "Scheduled open deadlines"}
          </p>
        </div>
      </div>

      {/* Assigned Team + Upcoming Deliveries */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Assigned Team */}
        <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold t-text-primary">Assigned Team ({teamMembers.length})</h2>
            <span className="text-[11px] t-text-muted">Live status &amp; project load</span>
          </div>
          {teamMembers.length === 0 ? (
            <p className="text-xs t-text-muted">No team members assigned to tasks or tickets in this project yet.</p>
          ) : (
            <ul className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {teamMembers.map((member) => (
                <li
                  key={member.id}
                  className="rounded-lg border t-border-subtle px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      {canViewMemberProfile ? (
                        <Link
                          href={`/dashboard/members/${member.id}`}
                          className="font-semibold t-text-primary hover:underline"
                        >
                          {member.name}
                        </Link>
                      ) : (
                        <span className="font-semibold t-text-primary">{member.name}</span>
                      )}
                      <span className="text-[11px] t-text-muted">
                        {member.position.replaceAll("_", " ")} · {member.department}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] t-text-muted">
                      Project: {member.completedTasks}/{member.totalTasks} tasks done
                      {member.totalTickets > 0 ? ` · ${member.openTickets}/${member.totalTickets} tickets open` : ""}
                      {member.overdueTasks + member.overdueTickets > 0 && (
                        <span className="ml-1 font-semibold text-red-600 dark:text-red-300">
                          · {member.overdueTasks + member.overdueTickets} overdue
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {member.attendanceToday && (
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${presenceTone(member.attendanceToday.label)}`}>
                        {member.attendanceToday.label}
                      </span>
                    )}
                    {member.workload && (
                      <span className="rounded-full border t-border-subtle px-2 py-0.5 text-[10px] font-semibold t-text-secondary">
                        Total load: {member.workload.activeTasks} active
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Upcoming Deliveries */}
        <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold t-text-primary">Upcoming Deliveries &amp; Deadlines ({upcomingDeliveries.length})</h2>
            <span className="text-[11px] t-text-muted">Sorted by nearest due date</span>
          </div>
          {upcomingDeliveries.length === 0 ? (
            <p className="text-xs t-text-muted">All scheduled deliveries in this project are completed.</p>
          ) : (
            <ul className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {upcomingDeliveries.map((del) => {
                const badgeClass = del.isOverdue
                  ? "border-red-400 bg-red-100 text-red-900 dark:border-red-500/45 dark:bg-red-950/60 dark:text-red-200"
                  : del.isDueToday
                    ? "border-orange-500 bg-orange-100 text-orange-950 dark:border-orange-500/60 dark:bg-orange-950/65 dark:text-orange-100"
                    : "border-sky-400 bg-sky-100 text-sky-900 dark:border-sky-500/45 dark:bg-sky-950/60 dark:text-sky-200";
                const badgeLabel = del.isOverdue
                  ? `Overdue ${del.daysOverdue}d`
                  : del.isDueToday
                    ? "Deliver Today"
                    : `Due in ${del.daysRemaining}d`;

                return (
                  <li key={`${del.type}-${del.id}`}>
                    <button
                      type="button"
                      onClick={() => {
                        const match = itemByKey.get(`${del.type}:${del.id}`);
                        if (match) setSelectedItem(match);
                      }}
                      className="w-full text-left rounded-lg border t-border-subtle px-3 py-2.5 hover:border-[var(--accent)]/60 transition-colors space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold t-text-primary truncate">
                          <span className="mr-1.5 rounded border t-border-subtle px-1 py-0.5 text-[9px] uppercase t-text-muted">
                            {del.type}
                          </span>
                          {del.title}
                        </span>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeClass}`}>
                          {badgeLabel}
                        </span>
                      </div>
                      <p className="text-[11px] t-text-muted">
                        {del.referenceId} · Due: {formatShortDate(del.dueDate)} · Assignee: {del.assignee?.name || "Unassigned"} · Progress: {del.progress}%
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Unified Tasks & Tickets Table */}
      <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["active", `Active (${combinedItems.filter((i) => !isDoneStatus(i.type, i.rawStatus)).length})`],
                ["all", `All (${combinedItems.length})`],
                ["tasks", `Tasks (${project.tasks.length})`],
                ["tickets", `Tickets (${(project.tickets || []).length})`],
                ["done", `Completed (${combinedItems.filter((i) => isDoneStatus(i.type, i.rawStatus)).length})`],
              ] as [WorkFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`work-item-create-button !min-h-[30px] !px-2.5 !text-xs ${filter === key ? "is-primary" : ""}`}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="search"
            aria-label="Filter project work items"
            placeholder="Search title, ID, assignee…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-60 max-w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-3 py-1.5 text-xs t-text-primary"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead>
              <tr className="border-b t-border-subtle uppercase t-text-muted">
                <th className="py-2.5 pr-3 font-medium">Work Item</th>
                <th className="py-2.5 pr-3 font-medium">Type</th>
                <th className="py-2.5 pr-3 font-medium">Assigned To</th>
                <th className="py-2.5 pr-3 font-medium">Status</th>
                <th className="py-2.5 pr-3 font-medium">Progress</th>
                <th className="py-2.5 pr-3 font-medium">Priority</th>
                <th className="py-2.5 pr-3 font-medium">Timeline / Due</th>
                <th className="py-2.5 font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center t-text-muted">
                    No tasks or tickets match this filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((item) => (
                  <tr key={`${item.type}-${item.id}`} className="t-text-primary">
                    <td className="py-2.5 pr-3">
                      <span className="font-semibold">{item.title}</span>
                      <span className="block text-[11px] t-text-muted">{item.referenceId}</span>
                    </td>
                    <td className="py-2.5 pr-3 uppercase text-[10px] font-semibold t-text-secondary">
                      {item.type}
                    </td>
                    <td className="py-2.5 pr-3">{item.assignedTo?.name || "Unassigned"}</td>
                    <td className="py-2.5 pr-3">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClass(item.type, item.rawStatus)}`}>
                        {item.rawStatus}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-medium">{item.progress}%</td>
                    <td className="py-2.5 pr-3">{item.priority}</td>
                    <td className="py-2.5 pr-3 t-text-secondary">
                      {item.startDate && item.deadline
                        ? `${formatShortDate(item.startDate)} – ${formatShortDate(item.deadline)}`
                        : formatShortDate(item.deadline)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedItem(item)}
                        className="work-items-view-row"
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedItem && (
        <WorkItemDetails
          key={`${selectedItem.type}-${selectedItem.id}`}
          item={selectedItem}
          assignableUsers={assignableUsers}
          onClose={() => setSelectedItem(null)}
        />
      )}
    </section>
  );
}
