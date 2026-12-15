"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";
import { TaskProgressCircle } from "@/components/TaskProgress";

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

interface Person {
  id: number;
  name: string;
  department: string;
  position: string;
  attendanceToday?: { label: string; status: string } | null;
  workload?: MemberWorkload | null;
}

interface WorkItem {
  type: "task" | "ticket";
  id: number;
  referenceId: string;
  title: string;
  description?: string | null;
  assignedTo: Person | null;
  createdBy: Pick<Person, "id" | "name" | "position"> | null;
  createdAt: string;
  department: string;
  projectId?: number | null;
  project?: { id: number; title: string; department?: string | null } | null;
  priority: string;
  rawPriority?: string;
  progress: number;
  deadline: string | null;
  startDate?: string | null;
  status: string;
  rawStatus: string;
}

interface HistoryEntry {
  id: number | string;
  field: string;
  oldValue?: string | null;
  newValue?: string | null;
  reason?: string | null;
  action: string;
  createdAt: string;
  imageMimeType?: string | null;
  imageFileName?: string | null;
  changedByUser?: { name: string };
  user?: { name: string };
}

interface CommentEntry {
  id: number | string;
  comment: string;
  createdAt: string;
  imageMimeType?: string | null;
  imageFileName?: string | null;
  user?: { name: string };
}

interface DetailResponse {
  success: boolean;
  data: {
    history?: HistoryEntry[];
    comments?: CommentEntry[];
    ticket?: {
      rootCause?: string | null;
      history?: HistoryEntry[];
      comments?: CommentEntry[];
      deadlineHistory?: Array<{
        id: number;
        oldDeadline: string | null;
        newDeadline: string;
        reason: string;
        changedAt: string;
        changedByUser?: { id: number; name: string };
      }>;
    };
  };
}

interface Props {
  item: WorkItem;
  assignableUsers: Person[];
  onClose: () => void;
}

const rank: Record<string, number> = {
  INTERN: 1,
  EMPLOYEE: 2,
  TEAM_LEAD: 3,
  SUB_MANAGER: 4,
  MANAGER: 5,
};

function getErrorMessage(error: unknown) {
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
  return "Could not complete the request.";
}

function shortDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(`${value.slice(0, 10)}T00:00:00`));
}

function normalizeInitialPriority(item: WorkItem) {
  const raw = item.rawPriority || item.priority;
  if (item.type === "ticket") {
    if (raw === "P0" || raw === "P1" || raw === "P2") return raw;
    if (raw === "URGENT" || raw === "HIGH") return "P0";
    if (raw === "MEDIUM") return "P1";
    if (raw === "LOW") return "P2";
    return "P1";
  }
  if (["Low", "Medium", "High", "Urgent"].includes(raw)) return raw;
  const upper = raw.toUpperCase();
  if (upper === "URGENT") return "Urgent";
  if (upper === "HIGH") return "High";
  if (upper === "LOW") return "Low";
  return "Medium";
}

export default function WorkItemDetails({ item, assignableUsers, onClose }: Props) {
  const { user } = useAuth();
  const isTicket = item.type === "ticket";

  const initialPriority = useMemo(() => normalizeInitialPriority(item), [item]);
  const initialAssigneeId = item.assignedTo?.id ? String(item.assignedTo.id) : "";
  const initialStartDate = item.startDate?.slice(0, 10) || "";
  const initialDeadline = item.deadline?.slice(0, 10) || "";
  const initialProgress = Number(item.progress || 0);
  const initialDescription = item.description || "";

  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [comments, setComments] = useState<CommentEntry[]>([]);
  const [memberRoster, setMemberRoster] = useState<Person[]>(assignableUsers);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(initialDescription);
  const [status, setStatus] = useState(item.rawStatus);
  const [priority, setPriority] = useState(initialPriority);
  const [assigneeId, setAssigneeId] = useState(initialAssigneeId);
  const [progress, setProgress] = useState(initialProgress);
  const [startDate, setStartDate] = useState(initialStartDate);
  const [deadline, setDeadline] = useState(initialDeadline);
  const [reason, setReason] = useState("");
  const [resolutionNote, setResolutionNote] = useState("");

  const [comment, setComment] = useState("");
  const [commentImage, setCommentImage] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState("");

  const isManager = user?.position === "MANAGER";
  const isIntern = user?.position === "INTERN";
  const assignedToMe = Number(item.assignedTo?.id) === Number(user?.id);
  const canManageTeamItem =
    isManager ||
    (!!item.assignedTo &&
      item.assignedTo.department === user?.department &&
      (rank[user?.position || ""] || 0) > (rank[item.assignedTo.position] || 0)) ||
    (isTicket && !item.assignedTo && item.createdBy?.id === user?.id);

  // For tickets, everyone who can open the ticket can edit and save all fields in one click.
  const canEditTitle = isTicket || canManageTeamItem || item.createdBy?.id === user?.id;
  const canAssign = isTicket
    ? true
    : can(user, "task:assign") && (canManageTeamItem || item.createdBy?.id === user?.id);
  const canEditPriority = isTicket
    ? true
    : !isIntern && canManageTeamItem && ["MANAGER", "SUB_MANAGER", "TEAM_LEAD"].includes(user?.position || "");
  const canEditDeadline = isTicket
    ? true
    : canEditPriority || (Boolean(user?.canExtendDeadline) && assignedToMe);
  const canEditDescription = isTicket
    ? true
    : assignedToMe || canManageTeamItem || item.createdBy?.id === user?.id;
  const canChangeStatus = isTicket
    ? true
    : isIntern
      ? assignedToMe
      : assignedToMe || canManageTeamItem;
  const canEditProgress = isTicket
    ? !["Resolved", "Closed"].includes(status)
    : (assignedToMe || canManageTeamItem) && !["Completed", "DONE"].includes(status);

  const canSaveAnything =
    canEditTitle ||
    canAssign ||
    canEditPriority ||
    canEditDeadline ||
    canEditDescription ||
    canChangeStatus ||
    canEditProgress;

  useEffect(() => {
    if (!canAssign) return;
    let active = true;
    const url = isTicket ? "/users/members?for=ticket" : "/users/members";
    void API.get<{ data: { members: Person[] } }>(url)
      .then((response) => {
        if (active) setMemberRoster(response.data.data.members || []);
      })
      .catch(() => {
        // Keep passed assignableUsers fallback quietly if roster endpoint is restricted.
      });
    return () => {
      active = false;
    };
  }, [isTicket, canAssign]);

  useEffect(
    () => () => {
      if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    },
    [imagePreviewUrl]
  );

  const loadDetails = useCallback(async (isActiveCheck: () => boolean = () => true) => {
    setLoading(true);
    setError("");
    try {
      if (item.type === "task") {
        const { data } = await API.get<DetailResponse>(`/tasks/${item.id}/history`);
        if (isActiveCheck()) {
          setHistory(data.data.history || []);
          setComments(
            (data.data.history || [])
              .filter((entry) => entry.field === "comment" && entry.newValue)
              .map((entry) => ({
                id: entry.id,
                comment: entry.newValue || "",
                createdAt: entry.createdAt,
                imageMimeType: entry.imageMimeType,
                imageFileName: entry.imageFileName,
                user: { name: entry.changedByUser?.name || "Team member" },
              }))
          );
        }
      } else {
        const { data } = await API.get<DetailResponse>(`/tickets/${item.id}`);
        if (isActiveCheck()) {
          const ticketHistory = data.data.ticket?.history || [];
          const deadlineHistory = (data.data.ticket?.deadlineHistory || []).map((entry) => ({
            id: `deadline-${entry.id}`,
            field: "deadline",
            oldValue: entry.oldDeadline,
            newValue: entry.newDeadline,
            reason: entry.reason,
            action: "deadline_changed",
            createdAt: entry.changedAt,
            changedByUser: entry.changedByUser,
          }));
          setHistory(
            [...ticketHistory, ...deadlineHistory].sort(
              (left, right) =>
                new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime() ||
                String(right.id).localeCompare(String(left.id), undefined, { numeric: true })
            )
          );
          setComments(data.data.ticket?.comments || []);
          if (data.data.ticket?.rootCause) {
            setResolutionNote((prev) => prev || data.data.ticket?.rootCause || "");
          }
        }
      }
    } catch (requestError) {
      if (isActiveCheck()) setError(getErrorMessage(requestError));
    } finally {
      if (isActiveCheck()) setLoading(false);
    }
  }, [item.id, item.type]);

  useEffect(() => {
    let active = true;
    void loadDetails(() => active);
    return () => {
      active = false;
    };
  }, [loadDetails]);

  const statusOptions = useMemo(() => {
    if (isTicket) {
      return ["Open", "In-Progress", "Resolved", "Closed"];
    }
    if (isIntern) {
      return item.rawStatus === "Pending"
        ? ["Pending", "In-Progress"]
        : item.rawStatus === "In-Progress"
          ? ["In-Progress", "Completed"]
          : [item.rawStatus];
    }
    return ["Pending", "In-Progress", "Completed"];
  }, [isTicket, isIntern, item.rawStatus]);

  const titleChanged = title.trim() !== item.title.trim();
  const descriptionChanged = description.trim() !== initialDescription.trim();
  const statusChanged = status !== item.rawStatus;
  const priorityChanged = priority !== initialPriority;
  const assigneeChanged = assigneeId !== initialAssigneeId;
  const startDateChanged = startDate !== initialStartDate;
  const deadlineChanged = deadline !== initialDeadline;
  const progressChanged = progress !== initialProgress;
  const commentPending = comment.trim().length > 0;

  const hasFieldChanges =
    titleChanged ||
    descriptionChanged ||
    statusChanged ||
    priorityChanged ||
    assigneeChanged ||
    startDateChanged ||
    deadlineChanged ||
    progressChanged;

  const hasChanges = hasFieldChanges || commentPending;

  const needsResolutionInput =
    isTicket && statusChanged && status === "Resolved";
  const needsReopenReason =
    isTicket &&
    statusChanged &&
    ["Resolved", "Closed"].includes(item.rawStatus) &&
    ["Open", "In-Progress"].includes(status);

  const selectedAssigneeMember = useMemo(
    () => memberRoster.find((p) => String(p.id) === assigneeId),
    [memberRoster, assigneeId]
  );

  const calendarSpanDays = useMemo(() => {
    if (!startDate || !deadline || startDate > deadline) return null;
    return Math.floor((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000) + 1;
  }, [startDate, deadline]);

  const statusTimeline = useMemo(() => {
    const entries = history.filter((entry) => entry.field === "status");
    const timeline = entries.map((entry) => ({
      id: entry.id,
      status: (entry.newValue || "").startsWith("Completed by:") ? "Completed" : entry.newValue || "Unknown",
      createdAt: entry.createdAt,
      user: entry.changedByUser?.name || entry.user?.name || "Team member",
    }));
    if (!entries.some((entry) => !entry.oldValue)) {
      const initialStatus = entries[entries.length - 1]?.oldValue || (entries.length ? "" : isTicket ? "Open" : "Pending");
      if (initialStatus) {
        timeline.push({ id: `initial-${item.id}`, status: initialStatus, createdAt: item.createdAt, user: "Item created" });
      }
    }
    return timeline;
  }, [history, item, isTicket]);

  function resetDraft() {
    setTitle(item.title);
    setDescription(initialDescription);
    setStatus(item.rawStatus);
    setPriority(initialPriority);
    setAssigneeId(initialAssigneeId);
    setProgress(initialProgress);
    setStartDate(initialStartDate);
    setDeadline(initialDeadline);
    setReason("");
    setError("");
  }

  async function postCommentOnly(): Promise<boolean> {
    const value = comment.trim();
    if (!value) return false;
    if (commentImage && !["image/jpeg", "image/png", "image/gif", "image/webp"].includes(commentImage.type)) {
      setError("Unsupported comment image format.");
      return false;
    }
    const form = new FormData();
    form.append("comment", value);
    if (commentImage) form.append("image", commentImage);
    await API.post(
      isTicket ? `/tickets/${item.id}/comments` : `/tasks/${item.id}/comments`,
      form,
      { headers: { "Content-Type": "multipart/form-data" } }
    );
    setComment("");
    setCommentImage(null);
    return true;
  }

  async function saveAllChanges(event?: React.FormEvent) {
    if (event) event.preventDefault();
    if (!hasChanges || busy) return;

    if (titleChanged && title.trim().length < 3) {
      setError("Title must be at least 3 characters.");
      return;
    }
    if (startDate && deadline && startDate > deadline) {
      setError("From date must be on or before the deadline.");
      return;
    }

    setBusy(true);
    setError("");

    try {
      if (isTicket) {
        if (hasFieldChanges) {
          const payload: Record<string, unknown> = {};
          if (titleChanged) payload.title = title.trim();
          if (descriptionChanged) payload.description = description.trim() || null;
          if (statusChanged) payload.status = status;
          if (priorityChanged) payload.priority = priority;
          if (assigneeChanged) payload.assignedTo = assigneeId ? Number(assigneeId) : null;
          if (startDateChanged) payload.startDate = startDate || null;
          if (deadlineChanged) payload.deadline = deadline || null;
          if (progressChanged) payload.progress = progress;
          if (reason.trim()) payload.reason = reason.trim();
          if (needsResolutionInput && resolutionNote.trim()) {
            payload.resolutionNote = resolutionNote.trim();
          }
          await API.put(`/tickets/${item.id}`, payload);
        }

        if (commentPending) {
          await postCommentOnly();
        }

        toast.success("Ticket details updated.");
        window.location.reload();
        return;
      }

      // Unified single-button save for Tasks
      if ((deadlineChanged || startDateChanged) && !reason.trim()) {
        setError("Please provide a reason for updating the task schedule.");
        setBusy(false);
        return;
      }

      if (titleChanged || descriptionChanged || priorityChanged || deadlineChanged || startDateChanged) {
        const taskPayload: Record<string, unknown> = {};
        if (titleChanged) taskPayload.title = title.trim();
        if (descriptionChanged) taskPayload.description = description.trim() || null;
        if (priorityChanged) taskPayload.priority = priority;
        if (deadlineChanged) taskPayload.dueDate = deadline;
        if (startDateChanged) taskPayload.startDate = startDate || null;
        if (deadlineChanged || startDateChanged) taskPayload.reason = reason.trim();
        await API.put(`/tasks/${item.id}`, taskPayload);
      }

      if (assigneeChanged && assigneeId) {
        await API.put(`/tasks/${item.id}/assignee`, { assignedTo: Number(assigneeId) });
      }

      if (statusChanged) {
        const body =
          status === "Completed"
            ? { status, completedBy: user?.name || "Assigned user", completedAt: new Date().toISOString().slice(0, 10) }
            : { status };
        await API.put(`/tasks/${item.id}/status`, body);
      }

      if (progressChanged && status !== "Completed") {
        await API.put(`/tasks/${item.id}/progress`, { progress });
      }

      if (commentPending) {
        await postCommentOnly();
      }

      toast.success("Task details updated.");
      window.location.reload();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
      setBusy(false);
    }
  }

  async function addComment() {
    if (!comment.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await postCommentOnly();
      toast.success("Comment added.");
      await loadDetails();
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    } finally {
      setBusy(false);
    }
  }

  async function previewCommentImage(commentId: number | string) {
    try {
      const response = await API.get(
        isTicket
          ? `/tickets/${item.id}/comments/${commentId}/image`
          : `/tasks/${item.id}/comments/${commentId}/image`,
        { responseType: "blob" }
      );
      setImagePreviewUrl(URL.createObjectURL(response.data));
    } catch (requestError) {
      setError(getErrorMessage(requestError));
    }
  }

  return (
    <div className="work-items-dialog-backdrop" role="presentation" onClick={onClose}>
      <section
        className="work-items-dialog work-item-details"
        role="dialog"
        aria-modal="true"
        aria-labelledby="work-item-detail-title"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="work-items-dialog-header">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {item.project?.id ? (
                <Link
                  href={`/dashboard/projects/${item.project.id}`}
                  onClick={onClose}
                  className="inline-flex items-center gap-1 rounded-full border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-500 hover:bg-indigo-500/20"
                >
                  Project: {item.project.title}
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border t-border-subtle bg-slate-500/10 px-2.5 py-0.5 text-[11px] font-semibold t-text-secondary">
                  Independent (No Project)
                </span>
              )}
              <span className="work-items-id">{item.referenceId}</span>
            </div>
            <h2 id="work-item-detail-title" className="truncate">
              {title || item.title}
            </h2>
          </div>
          <button type="button" aria-label="Close details" onClick={onClose}>
            ×
          </button>
        </div>

        {/* Clean 4-Card Summary Strip */}
        <div className="work-item-detail-summary">
          <div className="work-item-detail-summary-card">
            <span>Created by</span>
            <strong>{item.createdBy?.name || "—"}</strong>
          </div>
          <div className="work-item-detail-summary-card">
            <span>Department</span>
            <strong>{item.department}</strong>
          </div>
          <div className="work-item-detail-summary-card">
            <span>Current status</span>
            <strong>{item.rawStatus.replaceAll("-", " ")}</strong>
          </div>
          <div className="work-item-detail-summary-card">
            <span>Schedule</span>
            <strong>
              {item.startDate
                ? `${shortDate(item.startDate)} – ${shortDate(item.deadline)}`
                : shortDate(item.deadline)}
            </strong>
          </div>
        </div>

        {/* Unified Single-Form Details Editor */}
        <form className="work-item-detail-form" onSubmit={(e) => void saveAllChanges(e)}>
          {canEditTitle && (
            <label className="work-item-detail-field">
              <span>Title</span>
              <input
                type="text"
                minLength={3}
                maxLength={200}
                value={title}
                disabled={busy}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Enter title…"
              />
            </label>
          )}

          <div className="work-item-detail-grid-2">
            <label className="work-item-detail-field">
              <span>Status</span>
              <select
                value={status}
                disabled={!canChangeStatus || busy}
                onChange={(event) => {
                  const next = event.target.value;
                  setStatus(next);
                  if (isTicket && next === "Resolved") setProgress(100);
                  if (!isTicket && next === "Completed") setProgress(100);
                }}
              >
                {statusOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt.replaceAll("-", " ")}
                  </option>
                ))}
              </select>
            </label>

            <label className="work-item-detail-field">
              <span>Priority</span>
              <select
                value={priority}
                disabled={!canEditPriority || busy}
                onChange={(event) => setPriority(event.target.value)}
              >
                {(isTicket
                  ? [
                      { value: "P2", label: "P2 · Normal" },
                      { value: "P1", label: "P1 · High" },
                      { value: "P0", label: "P0 · Critical" },
                    ]
                  : [
                      { value: "Low", label: "Low" },
                      { value: "Medium", label: "Medium" },
                      { value: "High", label: "High" },
                      { value: "Urgent", label: "Urgent" },
                    ]
                ).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="work-item-detail-grid-2">
            <div className="work-item-detail-field">
              <label htmlFor="work-item-assignee-select">Assignee</label>
              <select
                id="work-item-assignee-select"
                value={assigneeId}
                disabled={!canAssign || busy}
                onChange={(event) => setAssigneeId(event.target.value)}
              >
                {isTicket && <option value="">Unassigned</option>}
                {item.assignedTo &&
                  !memberRoster.some((person) => person.id === item.assignedTo?.id) && (
                    <option value={item.assignedTo.id}>
                      {item.assignedTo.name} · current assignee
                    </option>
                  )}
                {memberRoster.map((person) => {
                  const w = person.workload;
                  const wlText = w
                    ? ` · ${w.activeTasks} active${w.overdueTasks ? ` (${w.overdueTasks} overdue)` : ""}`
                    : "";
                  const attText = person.attendanceToday?.label ? ` · ${person.attendanceToday.label}` : "";
                  return (
                    <option key={person.id} value={person.id}>
                      {person.name} · {person.department} · {person.position.replaceAll("_", " ")}
                      {wlText}
                      {attText}
                    </option>
                  );
                })}
              </select>
              {(selectedAssigneeMember?.attendanceToday || selectedAssigneeMember?.workload) && (
                <span className="work-item-detail-field-hint">
                  {selectedAssigneeMember.attendanceToday
                    ? `Today: ${selectedAssigneeMember.attendanceToday.label}`
                    : ""}
                  {selectedAssigneeMember.attendanceToday && selectedAssigneeMember.workload ? " · " : ""}
                  {selectedAssigneeMember.workload
                    ? `Load: ${selectedAssigneeMember.workload.activeTasks} active (${selectedAssigneeMember.workload.overdueTasks} overdue${selectedAssigneeMember.workload.openTickets ? `, ${selectedAssigneeMember.workload.openTickets} tickets` : ""})`
                    : ""}
                </span>
              )}
            </div>

            <div className="work-item-detail-field">
              <span>Work completed ({progress}%)</span>
              <div className="work-item-detail-progress-box">
                <div className="flex items-center gap-3 w-full">
                  <TaskProgressCircle
                    progress={
                      (isTicket ? ["Resolved", "Closed"].includes(status) : status === "Completed" || status === "DONE")
                        ? 100
                        : progress
                    }
                    size={34}
                    label={`${isTicket ? "Ticket" : "Task"} progress`}
                  />
                  <input
                    aria-label={`${isTicket ? "Ticket" : "Task"} progress, ${progress}%`}
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={
                      (isTicket ? ["Resolved", "Closed"].includes(status) : status === "Completed" || status === "DONE")
                        ? 100
                        : progress
                    }
                    disabled={!canEditProgress || busy}
                    onChange={(event) => setProgress(Number(event.target.value))}
                    className="w-full flex-1 accent-[var(--accent)] disabled:opacity-60"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="work-item-detail-grid-3">
            <label className="work-item-detail-field">
              <span>From date</span>
              <input
                type="date"
                value={startDate}
                max={deadline || undefined}
                disabled={!canEditDeadline || busy}
                onChange={(event) => setStartDate(event.target.value)}
              />
            </label>

            <label className="work-item-detail-field">
              <span>To date / deadline</span>
              <input
                type="date"
                value={deadline}
                min={startDate || undefined}
                disabled={!canEditDeadline || busy}
                onChange={(event) => setDeadline(event.target.value)}
              />
            </label>

            <label className="work-item-detail-field">
              <span>{needsReopenReason ? "Reopen reason" : "Schedule / update reason"}</span>
              <input
                type="text"
                maxLength={2000}
                value={reason}
                disabled={(!canEditDeadline && !needsReopenReason) || busy}
                onChange={(event) => setReason(event.target.value)}
                placeholder={
                  isTicket ? "Optional note for history…" : "Required when changing task dates"
                }
              />
            </label>
          </div>

          {calendarSpanDays !== null && (
            <p className="work-item-detail-field-hint -mt-2">
              Span: <strong>{calendarSpanDays}</strong> calendar day{calendarSpanDays === 1 ? "" : "s"}
            </p>
          )}

          {needsResolutionInput && (
            <label className="work-item-detail-field">
              <span>Resolution note</span>
              <input
                type="text"
                maxLength={10000}
                value={resolutionNote}
                disabled={busy}
                onChange={(event) => setResolutionNote(event.target.value)}
                placeholder="Describe how this ticket was resolved (optional)…"
              />
            </label>
          )}

          <label className="work-item-detail-field">
            <span>Description</span>
            <textarea
              aria-label={`${isTicket ? "Ticket" : "Task"} description`}
              maxLength={10000}
              rows={4}
              value={description}
              disabled={!canEditDescription || busy}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Add a detailed description…"
            />
          </label>

          {error && (
            <p className="work-item-dialog-error" role="alert">
              {error}
            </p>
          )}

          {canSaveAnything && (
            <div className="work-item-detail-savebar">
              <span className="work-item-detail-field-hint">
                {hasChanges
                  ? "Unsaved changes ready to save."
                  : "Edit any fields above and click Save Changes."}
              </span>
              <div className="work-item-detail-savebar-actions">
                {hasChanges && (
                  <button
                    type="button"
                    className="work-item-dialog-cancel"
                    disabled={busy}
                    onClick={resetDraft}
                  >
                    Reset
                  </button>
                )}
                <button
                  type="submit"
                  className="work-item-create-button is-primary"
                  disabled={busy || !hasChanges}
                >
                  {busy ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </div>
          )}
        </form>

        {/* Comments */}
        <div className="work-item-detail-comments">
          <h3>Comments</h3>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void addComment();
            }}
          >
            <input
              aria-label="Add a comment"
              value={comment}
              maxLength={255}
              disabled={busy}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Write a comment…"
            />
            <label className="work-item-comment-image-pick" title="Attach an image">
              Image
              <input
                aria-label="Attach comment image"
                className="sr-only"
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0] || null;
                  if (file && file.size > 5 * 1024 * 1024) {
                    setError("Comment images must be 5 MB or smaller.");
                    setCommentImage(null);
                    event.target.value = "";
                    return;
                  }
                  setError("");
                  setCommentImage(file);
                }}
              />
            </label>
            <button type="submit" className="work-item-create-button" disabled={busy || !comment.trim()}>
              Add
            </button>
          </form>
          {commentImage && (
            <div className="work-item-comment-image-selected">
              <span>{commentImage.name}</span>
              <button type="button" disabled={busy} onClick={() => setCommentImage(null)}>
                Remove image
              </button>
            </div>
          )}
          {comments.map((entry) => (
            <article key={entry.id}>
              <p>{entry.comment}</p>
              {entry.imageMimeType && (
                <button
                  type="button"
                  className="work-item-comment-image-link"
                  onClick={() => void previewCommentImage(entry.id)}
                >
                  {entry.imageFileName || "View attached image"}
                </button>
              )}
              <small>
                {entry.user?.name || "Team member"} · {new Date(entry.createdAt).toLocaleString()}
              </small>
            </article>
          ))}
          {!loading && comments.length === 0 && <p className="work-item-detail-muted">No comments yet.</p>}
        </div>

        {imagePreviewUrl && (
          <div
            className="work-item-image-preview-backdrop"
            role="presentation"
            onClick={() => {
              URL.revokeObjectURL(imagePreviewUrl);
              setImagePreviewUrl(null);
            }}
          >
            <div
              className="work-item-image-preview"
              role="dialog"
              aria-modal="true"
              aria-label="Comment image"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                aria-label="Close image preview"
                onClick={() => {
                  URL.revokeObjectURL(imagePreviewUrl);
                  setImagePreviewUrl(null);
                }}
              >
                ×
              </button>
              <img src={imagePreviewUrl} alt="Image attached to comment" />
            </div>
          </div>
        )}

        {/* Status timeline */}
        <div className="work-item-detail-history work-item-status-timeline">
          <h3>Status timeline</h3>
          {loading ? (
            <p className="work-item-detail-muted">Loading status dates…</p>
          ) : statusTimeline.length ? (
            statusTimeline.map((entry) => (
              <article key={entry.id}>
                <p>
                  <strong>{entry.status.replaceAll("-", " ")}</strong> status
                </p>
                <small>
                  {new Date(entry.createdAt).toLocaleString()} · {entry.user}
                </small>
              </article>
            ))
          ) : (
            <p className="work-item-detail-muted">No status changes have been recorded yet.</p>
          )}
        </div>

        {/* History */}
        <div className="work-item-detail-history">
          <h3>History</h3>
          {loading ? (
            <p className="work-item-detail-muted">Loading history…</p>
          ) : history.length ? (
            history.map((entry) => (
              <article key={entry.id}>
                <p>
                  <strong>{entry.changedByUser?.name || entry.user?.name || "Team member"}</strong> · {entry.field}:{" "}
                  {entry.oldValue ? `${entry.oldValue} → ` : ""}
                  {entry.newValue || entry.action}
                </p>
                {entry.reason && <p>Reason: {entry.reason}</p>}
                <small>{new Date(entry.createdAt).toLocaleString()}</small>
              </article>
            ))
          ) : (
            <p className="work-item-detail-muted">No history available.</p>
          )}
        </div>
      </section>
    </div>
  );
}
