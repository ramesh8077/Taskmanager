"use client";

import { useEffect, useState } from "react";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";
import { DEPARTMENTS } from "../../shared/organization";

interface ProjectOption {
  id: number;
  title: string;
  department: string | null;
}

interface MemberWorkload {
  activeTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  overdueTasks: number;
  openTickets: number;
  overdueTickets: number;
  totalActiveWork: number;
  totalOverdueWork: number;
  loadLevel: "LIGHT" | "MODERATE" | "HEAVY";
}

interface MemberOption {
  id: number;
  name: string;
  department: string;
  position: string;
  attendanceToday?: {
    status: string;
    workMode: string;
    isCheckedIn: boolean;
    isOnBreak: boolean;
    label: string;
  } | null;
  workload?: MemberWorkload | null;
}

interface AssignmentCheck {
  today: { label: string; status: string } | null;
  workload?: MemberWorkload | null;
  warnings: string[];
}

function memberWorkloadSuffix(member: MemberOption) {
  const parts: string[] = [];
  if (member.workload) {
    const w = member.workload;
    parts.push(`${w.activeTasks} active${w.overdueTasks ? ` / ${w.overdueTasks} overdue` : ""}`);
  }
  if (member.attendanceToday?.label) parts.push(member.attendanceToday.label);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

function renderAssignmentCard(check: AssignmentCheck | null) {
  if (!check || (!check.today && !check.workload && !check.warnings.length)) return null;
  const w = check.workload;
  const loadBadge =
    w?.loadLevel === "HEAVY"
      ? "border-red-400 bg-red-100 text-red-900 dark:border-red-500/45 dark:bg-red-950/60 dark:text-red-200"
      : w?.loadLevel === "MODERATE"
        ? "border-amber-400 bg-amber-100 text-amber-900 dark:border-amber-500/45 dark:bg-amber-950/60 dark:text-amber-200"
        : "border-emerald-400 bg-emerald-100 text-emerald-900 dark:border-emerald-500/45 dark:bg-emerald-950/60 dark:text-emerald-200";
  const boxTone =
    check.warnings.length > 0 || w?.loadLevel === "HEAVY"
      ? "border-amber-500/45 bg-amber-500/10"
      : "t-border-subtle bg-[var(--surface-input)]";

  return (
    <div className={`rounded-lg border px-3 py-2 text-xs space-y-1 ${boxTone}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {check.today ? (
          <span className="font-semibold t-text-primary">Today: {check.today.label}</span>
        ) : (
          <span className="font-semibold t-text-primary">Member Workload</span>
        )}
        {w && (
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${loadBadge}`}>
            {w.loadLevel === "HEAVY" ? "Heavy Load" : w.loadLevel === "MODERATE" ? "Moderate Load" : "Light Load"}
          </span>
        )}
      </div>
      {w && (
        <p className="t-text-secondary">
          Workload: <strong className="t-text-primary">{w.activeTasks} active task(s)</strong> ({w.inProgressTasks} processing · {w.pendingTasks} pending)
          {" · "}
          <strong className={w.overdueTasks > 0 ? "text-red-600 dark:text-red-300" : "t-text-primary"}>
            {w.overdueTasks} overdue
          </strong>
          {w.openTickets > 0 ? ` · ${w.openTickets} open ticket(s)` : ""}
        </p>
      )}
      {check.warnings.map((warning) => (
        <p key={warning} className="text-amber-700 dark:text-amber-300 font-medium">
          {warning}
        </p>
      ))}
    </div>
  );
}

interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data: T;
}

function getErrorMessage(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT")
  ) {
    return "The server took too long to respond. Please try again.";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "response" in error &&
    typeof error.response === "object" &&
    error.response !== null &&
    "data" in error.response &&
    typeof error.response.data === "object" &&
    error.response.data !== null &&
    "message" in error.response.data &&
    typeof error.response.data.message === "string"
  ) {
    return error.response.data.message;
  }
  return "Could not complete the request. Please try again.";
}

export default function WorkItemCreateActions({
  initialDialog = null,
}: {
  initialDialog?: "task" | "ticket" | "project" | null;
}) {
  const { user } = useAuth();
  const [dialog, setDialog] = useState<"task" | "ticket" | "project" | null>(initialDialog);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [projectLoadError, setProjectLoadError] = useState(false);
  const [memberLoadError, setMemberLoadError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [taskStartDate, setTaskStartDate] = useState("");
  const [taskEndDate, setTaskEndDate] = useState("");
  const [taskAssigneeId, setTaskAssigneeId] = useState<number | null>(null);
  const [taskProjectId, setTaskProjectId] = useState("");
  const [ticketStartDate, setTicketStartDate] = useState("");
  const [ticketEndDate, setTicketEndDate] = useState("");
  const [ticketAssigneeId, setTicketAssigneeId] = useState<number | null>(null);
  const [assignmentCheck, setAssignmentCheck] = useState<AssignmentCheck | null>(null);
  const [ticketScreenshot, setTicketScreenshot] = useState<File | null>(null);
  const [ticketScreenshotPreview, setTicketScreenshotPreview] = useState("");
  const [ticketCreatedId, setTicketCreatedId] = useState<number | null>(null);
  const durationDays = (from: string, to: string) => from && to && from <= to
    ? Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1
    : 0;

  useEffect(() => {
    if (!ticketScreenshot) {
      const clearTimer = window.setTimeout(() => setTicketScreenshotPreview(""), 0);
      return () => window.clearTimeout(clearTimer);
    }
    const url = URL.createObjectURL(ticketScreenshot);
    const setTimer = window.setTimeout(() => setTicketScreenshotPreview(url), 0);
    return () => {
      window.clearTimeout(setTimer);
      URL.revokeObjectURL(url);
    };
  }, [ticketScreenshot]);

  const selectedTaskAssignee = members.find((member) => member.id === taskAssigneeId);
  const taskDepartment = selectedTaskAssignee?.department || user?.department || "";
  const scopedProjects = projects.filter((project) => project.department === taskDepartment);
  const canCreateTask = can(user, "task:create");
  const canCreateTicket = can(user, "ticket:create");
  const canAssignTasks = can(user, "task:assign");
  const canAssignTickets = can(user, "ticket:assign");
  const canCreateProject = ["MANAGER", "SUB_MANAGER"].includes(user?.position || "") &&
    can(user, "project:create");

  function openTaskDialog() {
    setDialog("task");
    setError("");
    setTaskAssigneeId(user?.id || null);
    setTaskProjectId("");
  }

  function openTicketDialog() {
    setDialog("ticket");
    setError("");
    setTicketCreatedId(null);
    setTicketScreenshot(null);
  }

  useEffect(() => {
    if (dialog !== "task" && dialog !== "ticket") return;
    let active = true;
    const loadProjects = dialog === "task";
    const loadMembers = dialog === "task" ? canAssignTasks : canAssignTickets;

    const timer = window.setTimeout(() => {
      if (!active) return;
      if (loadProjects) {
        setLoadingProjects(true);
        setProjectLoadError(false);
        void API.get<ApiEnvelope<{ projects: ProjectOption[] }>>("/projects")
          .then((response) => {
            if (active) setProjects(response.data.data.projects || []);
          })
          .catch(() => {
            if (active) setProjectLoadError(true);
          })
          .finally(() => {
            if (active) setLoadingProjects(false);
          });
      } else {
        setLoadingProjects(false);
      }

      if (loadMembers) {
        setLoadingMembers(true);
        setMemberLoadError(false);
        void API.get<ApiEnvelope<{ members: MemberOption[] }>>(dialog === "ticket" ? "/users/members?for=ticket" : "/users/members")
          .then((response) => {
            if (active) setMembers(response.data.data.members || []);
          })
          .catch(() => {
            if (active) setMemberLoadError(true);
          })
          .finally(() => {
            if (active) setLoadingMembers(false);
          });
      } else {
        setMembers([]);
        setLoadingMembers(false);
        setMemberLoadError(false);
      }
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [dialog, canAssignTasks, canAssignTickets]);

  useEffect(() => {
    if (dialog !== "task" && dialog !== "ticket") return;
    const targetUserId = dialog === "task" ? (taskAssigneeId ?? user?.id ?? null) : ticketAssigneeId;
    const targetDate = dialog === "task" ? taskEndDate : ticketEndDate;
    if (!targetUserId) {
      const t = window.setTimeout(() => setAssignmentCheck(null), 0);
      return () => window.clearTimeout(t);
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void API.get<ApiEnvelope<AssignmentCheck>>("/attendance/assignment-check", {
        params: {
          userId: targetUserId,
          ...(targetDate ? { date: targetDate } : {}),
        },
      })
        .then((res) => {
          if (active) setAssignmentCheck(res.data.data);
        })
        .catch(() => {
          if (active) setAssignmentCheck(null);
        });
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [dialog, taskAssigneeId, taskEndDate, ticketAssigneeId, ticketEndDate, user?.id]);

  async function submitProject(formData: FormData) {
    setError("");
    setSubmitting(true);
    try {
      await API.post("/projects", {
        title: String(formData.get("title") || ""),
        description: String(formData.get("description") || ""),
        clientName: String(formData.get("clientName") || "").trim() || undefined,
        defaultHourlyRate: Number(formData.get("defaultHourlyRate") || 0),
        ...(user?.position === "MANAGER"
          ? { department: String(formData.get("department") || "") }
          : {}),
      });
      setDialog(null);
      window.location.reload();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitTask(formData: FormData) {
    setError("");
    setSubmitting(true);
    try {
      const dueDate = String(formData.get("dueDate") || "");
      const startDate = String(formData.get("startDate") || "");
      if (startDate && startDate > dueDate) throw new Error("From date must be on or before To date.");
      await API.post("/tasks", {
        title: String(formData.get("title") || ""),
        description: String(formData.get("description") || ""),
        projectId: formData.get("projectId") ? Number(formData.get("projectId")) : null,
        assignedTo: Number(formData.get("assignedTo")),
        dueDate,
        ...(startDate ? { startDate } : {}),
        priority: String(formData.get("priority") || "Medium"),
      });
      setDialog(null);
      window.location.reload();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitTicket(formData: FormData) {
    setError("");
    setSubmitting(true);
    let createdTicketId: number | null = null;
    try {
      const assignedTo = formData.get("assignedTo");
      const deadline = String(formData.get("deadline") || "");
      const startDate = String(formData.get("startDate") || "");
      if (startDate && !deadline) throw new Error("Select a To date when you set a From date.");
      if (startDate && deadline && startDate > deadline) throw new Error("From date must be on or before To date.");
      const response = await API.post<ApiEnvelope<{ ticket: { id: number } }>>("/tickets", {
        title: String(formData.get("title") || ""),
        description: String(formData.get("description") || ""),
        priority: String(formData.get("priority") || "P2"),
        ...(user?.position === "MANAGER" && formData.get("department")
          ? { department: String(formData.get("department")) }
          : {}),
        ...(!ticketScreenshot && user?.position === "INTERN"
          ? { assignedTo: user.id }
          : !ticketScreenshot && assignedTo
            ? { assignedTo: Number(assignedTo) }
            : {}),
        ...(deadline ? { deadline } : {}),
        ...(startDate ? { startDate } : {}),
      });
      createdTicketId = response.data.data.ticket.id;
      if (ticketScreenshot) {
        const attachment = new FormData();
        attachment.append("file", ticketScreenshot);
        await API.post(`/tickets/${createdTicketId}/attachments`, attachment, {
          headers: { "Content-Type": "multipart/form-data" },
        });
        if (assignedTo && Number(assignedTo) !== user?.id) {
          await API.put(`/tickets/${createdTicketId}/assignee`, { assignedTo: Number(assignedTo) });
        }
      }
      setDialog(null);
      setTicketScreenshot(null);
      window.location.reload();
    } catch (requestError) {
      if (createdTicketId) {
        setTicketCreatedId(createdTicketId);
        setError(`Ticket #${createdTicketId} was created, but its screenshot or assignment could not be saved. Open the ticket to finish it.`);
      } else {
        setError(getErrorMessage(requestError));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!canCreateTask && !canCreateTicket && !canCreateProject) return null;

  return (
    <>
      <div className="work-item-create-actions">
        {canCreateProject && (
          <button type="button" className="work-item-create-button" onClick={() => {
            setError("");
            setDialog("project");
          }}>
            + New project
          </button>
        )}
        {canCreateTicket && (
          <button type="button" className="work-item-create-button" onClick={openTicketDialog}>
            + New ticket
          </button>
        )}
        {canCreateTask && (
          <button type="button" className="work-item-create-button is-primary" onClick={openTaskDialog}>
            + New task
          </button>
        )}
      </div>

      {dialog && (
        <div
          className="work-item-dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !submitting) setDialog(null);
          }}
        >
          <section
            aria-labelledby="work-item-dialog-title"
            aria-modal="true"
            className="work-item-dialog"
            role="dialog"
          >
            <div className="work-item-dialog-heading">
              <div>
                <h2 id="work-item-dialog-title">
                  {dialog === "task" ? "Create task" : dialog === "ticket" ? "Create ticket" : "Create project"}
                </h2>
                <p>
                  {dialog === "task"
                    ? "Assign work within your permitted team."
                    : dialog === "ticket"
                      ? "Report and route an issue within your permitted scope."
                      : "Create a project for your workspace."}
                </p>
              </div>
              <button type="button" className="work-item-dialog-close" aria-label="Close dialog" disabled={submitting} onClick={() => setDialog(null)}>×</button>
            </div>

            {error && <p className="work-item-dialog-error" role="alert">{error}</p>}

            {dialog === "project" ? (
              <form action={(formData) => void submitProject(formData)} className="work-item-dialog-form">
                <label>
                  Project title
                  <input name="title" minLength={3} maxLength={200} required />
                </label>
                <label>
                  Description
                  <textarea name="description" rows={4} maxLength={10000} required />
                </label>
                <div className="work-item-dialog-grid">
                  <label>
                    Client Name (optional)
                    <input name="clientName" maxLength={150} placeholder="e.g. Acme Corp" />
                  </label>
                  <label>
                    Default Hourly Rate (₹)
                    <input name="defaultHourlyRate" type="number" min={0} defaultValue={0} />
                  </label>
                </div>
                {user?.position === "MANAGER" && (
                  <label>
                    Department
                    <select name="department" required defaultValue="">
                      <option value="" disabled>Select a department</option>
                      {DEPARTMENTS.map((department) => (
                        <option key={department} value={department}>{department}</option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="work-item-dialog-actions">
                  <button type="button" className="work-item-dialog-cancel" disabled={submitting} onClick={() => setDialog(null)}>Cancel</button>
                  <button type="submit" className="work-item-create-button is-primary" disabled={submitting}>{submitting ? "Creating…" : "Create project"}</button>
                </div>
              </form>
            ) : dialog === "ticket" && ticketCreatedId ? (
              <div className="work-item-dialog-form">
                <p className="work-item-dialog-hint">Ticket #{ticketCreatedId} was created. You can open it from the ticket list to add the screenshot or finish assignment.</p>
                <div className="work-item-dialog-actions">
                  <button type="button" className="work-item-create-button is-primary" onClick={() => { setDialog(null); window.location.reload(); }}>Done</button>
                </div>
              </div>
            ) : dialog === "ticket" ? (
              <form action={(formData) => void submitTicket(formData)} onPaste={(event) => {
                const item = Array.from(event.clipboardData.items).find((entry) => entry.type.startsWith("image/"));
                const image = item?.getAsFile();
                if (!image) return;
                event.preventDefault();
                const extension = image.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
                const file = new File([image], `ticket-screenshot.${extension}`, { type: image.type });
                if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.type)) {
                  setError("Choose a JPG, PNG, GIF, or WebP image.");
                } else if (file.size > 8 * 1024 * 1024) {
                  setError("Screenshot must be 8 MB or smaller.");
                } else {
                  setError("");
                  setTicketScreenshot(file);
                }
              }} className="work-item-dialog-form">
                <label>
                  Ticket title
                  <input name="title" minLength={3} maxLength={200} required />
                </label>
                <label>
                  Description
                  <textarea name="description" rows={4} maxLength={10000} />
                </label>
                <div className="work-item-dialog-grid">
                  <div className="work-item-dialog-grid">
                  <label>
                    Client Name (optional)
                    <input name="clientName" maxLength={150} placeholder="e.g. Acme Corp" />
                  </label>
                  <label>
                    Default Hourly Rate (₹)
                    <input name="defaultHourlyRate" type="number" min={0} defaultValue={0} />
                  </label>
                </div>
                {user?.position === "MANAGER" && (
                    <label>
                      Department
                      <select name="department" required defaultValue="">
                        <option value="">Use assignee department</option>
                        {DEPARTMENTS.map((department) => (
                          <option key={department} value={department}>{department}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Priority
                    <select name="priority" defaultValue="P2">
                      <option value="P2">Low</option>
                      <option value="P1">High</option>
                      <option value="P0">Critical</option>
                    </select>
                  </label>
                  {can(user, "ticket:assign") && (
                    <label>
                      Assign to
                      <select
                        name="assignedTo"
                        value={ticketAssigneeId ?? ""}
                        onChange={(event) => setTicketAssigneeId(event.target.value ? Number(event.target.value) : null)}
                      >
                        <option value="">Unassigned</option>
                        {loadingMembers && <option disabled>Loading team members…</option>}
                        {members.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name} · {member.department} · {member.position.replaceAll("_", " ")}
                            {memberWorkloadSuffix(member)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {["MANAGER", "SUB_MANAGER", "TEAM_LEAD"].includes(user?.position || "") && (
                    <div className="work-item-date-range">
                      <label>From date (optional)<input name="startDate" type="date" value={ticketStartDate} max={ticketEndDate || undefined} onChange={(event) => setTicketStartDate(event.target.value)} /></label>
                      <label>To date / deadline (optional)<input name="deadline" type="date" value={ticketEndDate} min={ticketStartDate || undefined} onChange={(event) => setTicketEndDate(event.target.value)} /></label>
                      {durationDays(ticketStartDate, ticketEndDate) > 0 && <p className="work-item-dialog-hint">Estimated development period: {durationDays(ticketStartDate, ticketEndDate)} calendar days</p>}
                    </div>
                  )}
                  {renderAssignmentCard(assignmentCheck)}
                </div>
                <label>
                  Screenshot image (choose a file or paste with Ctrl+V)
                  <input type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.type)) {
                      setError("Choose a JPG, PNG, GIF, or WebP image.");
                    } else if (file.size > 8 * 1024 * 1024) {
                      setError("Screenshot must be 8 MB or smaller.");
                    } else {
                      setError("");
                      setTicketScreenshot(file);
                    }
                    event.currentTarget.value = "";
                  }} />
                  {ticketScreenshotPreview && <span className="mt-2 flex items-start gap-3"><img src={ticketScreenshotPreview} alt="Screenshot preview" className="max-h-40 max-w-full rounded-lg border object-contain" /><button type="button" className="work-item-dialog-cancel" onClick={() => setTicketScreenshot(null)}>Remove</button></span>}
                </label>
                <div className="work-item-dialog-actions">
                  <button type="button" className="work-item-dialog-cancel" disabled={submitting} onClick={() => setDialog(null)}>Cancel</button>
                  <button type="submit" className="work-item-create-button is-primary" disabled={submitting}>{submitting ? "Creating…" : "Create ticket"}</button>
                </div>
              </form>
            ) : (
              <form action={(formData) => void submitTask(formData)} className="work-item-dialog-form">
                <label>
                  Task title (required)
                  <input name="title" minLength={3} maxLength={200} required />
                </label>
                <label>
                  Description (optional)
                  <textarea name="description" rows={3} maxLength={10000} />
                </label>
                <div className="work-item-dialog-grid">
                  <label>
                    Project (optional)
                    <select name="projectId" value={taskProjectId} onChange={(event) => setTaskProjectId(event.target.value)}>
                      <option value="">No project</option>
                      {loadingProjects && <option disabled>Loading projects…</option>}
                      {scopedProjects.map((project) => <option key={project.id} value={project.id}>{project.title} · {project.department}</option>)}
                    </select>
                  </label>
                  <label>
                    Assignee (required)
                    <select name="assignedTo" required value={taskAssigneeId ?? user?.id ?? ""} onChange={(event) => {
                      setTaskAssigneeId(Number(event.target.value));
                      setTaskProjectId("");
                    }}>
                      {user && <option value={user.id}>Assign to me ({user.name})</option>}
                      {loadingMembers && <option disabled>Loading team members…</option>}
                      {(can(user, "task:assign") ? members : []).map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.name} · {member.department} · {member.position.replaceAll("_", " ")}
                          {memberWorkloadSuffix(member)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!loadingProjects && (projectLoadError || scopedProjects.length === 0) && (
                    <p className="work-item-dialog-hint work-item-project-hint">
                      {projectLoadError
                        ? "Projects could not be loaded. You can still create this task without one."
                        : `No projects are available for ${taskDepartment || "this department"}. ${canCreateProject ? "Create one using + New project." : "Ask a manager to create a project for this department."}`}
                    </p>
                  )}
                  <div className="work-item-date-range">
                    <label>From date (optional)<input name="startDate" type="date" max={taskEndDate || undefined} value={taskStartDate} onChange={(event) => setTaskStartDate(event.target.value)} /></label>
                    <label>To date / deadline (required)<input name="dueDate" type="date" required min={taskStartDate || undefined} value={taskEndDate} onChange={(event) => setTaskEndDate(event.target.value)} /></label>
                    {durationDays(taskStartDate, taskEndDate) > 0 && <p className="work-item-dialog-hint">Estimated development period: {durationDays(taskStartDate, taskEndDate)} calendar days</p>}
                  </div>
                  {renderAssignmentCard(assignmentCheck)}
                  <label>
                    Priority (default: Medium)
                    <select name="priority" defaultValue="Medium">
                      <option>Low</option>
                      <option>Medium</option>
                      <option>High</option>
                      <option>Urgent</option>
                    </select>
                  </label>
                </div>
                {!loadingMembers && canAssignTasks && (memberLoadError || members.length === 0) && (
                  <p className="work-item-dialog-hint">
                    {memberLoadError
                      ? "Team members could not be loaded. You can still assign this task to yourself."
                      : "There are no team members you can assign tasks to."}
                  </p>
                )}
                <div className="work-item-dialog-actions">
                  <button type="button" className="work-item-dialog-cancel" disabled={submitting} onClick={() => setDialog(null)}>Cancel</button>
                  <button type="submit" className="work-item-create-button is-primary" disabled={submitting}>{submitting ? "Creating…" : "Create task"}</button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
    </>
  );
}
