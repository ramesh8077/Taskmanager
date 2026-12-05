"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import WorkItemDetails from "@/components/WorkItemDetails";

type View = "active" | "tasks" | "tickets";
type Status = "PENDING" | "IN_PROGRESS" | "DONE" | "OVERDUE" | "ALL";
type SortBy = "referenceId" | "title" | "status" | "priority" | "deadline" | "assignedTo" | "createdBy" | "department" | "createdAt";
type Position = "MANAGER" | "SUB_MANAGER" | "TEAM_LEAD" | "EMPLOYEE" | "INTERN";
type Priority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";

interface Filters {
  view: View;
  status: Status;
  assignedTo?: number;
  assigneePosition: Position[];
  createdBy?: number;
  department: string[];
  priority: Priority[];
  deadlineFrom: string;
  deadlineTo: string;
  createdFrom: string;
  createdTo: string;
  search: string;
  page: number;
  pageSize: number;
  sortBy: SortBy;
  sortOrder: "ASC" | "DESC";
}

interface PersonOption {
  id: number;
  name: string;
  department: string;
  position: Position | "MANAGER";
}

export interface WorkItem {
  type: "task" | "ticket";
  id: number;
  referenceId: string;
  title: string;
  description?: string | null;
  assignedTo: PersonOption | null;
  createdBy: Pick<PersonOption, "id" | "name" | "position"> | null;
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

interface Result {
  data: WorkItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    pending: number;
    inProgress: number;
    inReview: number;
    done: number;
    blocked: number;
    overdue: number;
    all: number;
  };
  viewCounts: { active?: number; tasks: number; tickets: number };
  filterOptions: {
    assignees: PersonOption[];
    creators: PersonOption[];
    departments: string[];
    positions: Position[];
  };
}

interface ApiResponse {
  success: boolean;
  data: Result;
  message?: string;
}

const initialFilters: Filters = {
  view: "active",
  status: "ALL",
  assigneePosition: [],
  department: [],
  priority: [],
  deadlineFrom: "",
  deadlineTo: "",
  createdFrom: "",
  createdTo: "",
  search: "",
  page: 1,
  pageSize: 20,
  sortBy: "createdAt",
  sortOrder: "DESC",
};

const activeStatusTabs: Array<{ value: Status; label: string; countKey: keyof Result["counts"] }> = [
  { value: "ALL", label: "All Active", countKey: "all" },
  { value: "IN_PROGRESS", label: "Processing", countKey: "inProgress" },
  { value: "PENDING", label: "Pending", countKey: "pending" },
  { value: "OVERDUE", label: "Overdue", countKey: "overdue" },
];

const statusTabs: Array<{ value: Status; label: string; countKey: keyof Result["counts"] }> = [
  { value: "IN_PROGRESS", label: "Processing", countKey: "inProgress" },
  { value: "PENDING", label: "Pending", countKey: "pending" },
  { value: "DONE", label: "Done", countKey: "done" },
  { value: "OVERDUE", label: "Overdue", countKey: "overdue" },
  { value: "ALL", label: "All", countKey: "all" },
];

const priorityOptions: Array<{ value: Priority; label: string }> = [
  { value: "LOW", label: "Low" },
  { value: "MEDIUM", label: "Medium" },
  { value: "HIGH", label: "High" },
  { value: "URGENT", label: "Urgent" },
];

const statusLabels: Record<string, string> = {
  PENDING: "Pending",
  IN_PROGRESS: "In Progress",
  IN_REVIEW: "In Review",
  DONE: "Done",
  BLOCKED: "Blocked",
};

const positionLabel = (position: string) =>
  position.toLowerCase().replaceAll("_", " ");

function parseList<T extends string>(value: string | null, valid: readonly T[]): T[] {
  if (!value) return [];
  return value.split(",").filter((entry): entry is T => valid.includes(entry as T));
}

function readFilters(): Filters {
  const params = new URLSearchParams(window.location.search);
  const rawPageSize = Number(params.get("pageSize"));
  const rawPage = Number(params.get("page"));
  const statusValues = statusTabs.map((tab) => tab.value);
  const sortByValues: SortBy[] = ["referenceId", "title", "status", "priority", "deadline", "assignedTo", "createdBy", "department", "createdAt"];
  const rawView = params.get("view");
  const resolvedView: View = rawView === "tasks" || rawView === "tickets" || rawView === "active"
    ? rawView
    : initialFilters.view;
  const resolvedStatus = params.get("overdue") === "true"
    ? "OVERDUE"
    : statusValues.includes(params.get("status") as Status)
      ? params.get("status") as Status
      : resolvedView === "active"
        ? "ALL"
        : initialFilters.status;
  return {
    ...initialFilters,
    view: resolvedView,
    status: resolvedView === "active" && resolvedStatus === "DONE" ? "ALL" : resolvedStatus,
    assignedTo: Number(params.get("assignedTo")) > 0 ? Number(params.get("assignedTo")) : undefined,
    assigneePosition: parseList(params.get("assigneePosition"), ["MANAGER", "SUB_MANAGER", "TEAM_LEAD", "EMPLOYEE", "INTERN"]),
    createdBy: Number(params.get("createdBy")) > 0 ? Number(params.get("createdBy")) : undefined,
    department: params.get("department")?.split(",").filter(Boolean) || [],
    priority: parseList(params.get("priority"), ["LOW", "MEDIUM", "HIGH", "URGENT"]),
    deadlineFrom: params.get("deadlineFrom") || "",
    deadlineTo: params.get("deadlineTo") || "",
    createdFrom: params.get("createdFrom") || "",
    createdTo: params.get("createdTo") || "",
    search: params.get("search") || "",
    page: Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1,
    pageSize: [10, 20, 50, 100].includes(rawPageSize) ? rawPageSize : 20,
    sortBy: sortByValues.includes(params.get("sortBy") as SortBy)
      ? params.get("sortBy") as SortBy
      : "createdAt",
    sortOrder: params.get("sortOrder") === "ASC" ? "ASC" : "DESC",
  };
}

function writeFilters(filters: Filters, replace = false) {
  const params = new URLSearchParams(window.location.search);
  const values: Record<string, string | undefined> = {
    view: filters.view,
    status: filters.status,
    assignedTo: filters.assignedTo ? String(filters.assignedTo) : undefined,
    assigneePosition: filters.assigneePosition.length ? filters.assigneePosition.join(",") : undefined,
    createdBy: filters.createdBy ? String(filters.createdBy) : undefined,
    department: filters.department.length ? filters.department.join(",") : undefined,
    priority: filters.priority.length ? filters.priority.join(",") : undefined,
    deadlineFrom: filters.deadlineFrom || undefined,
    deadlineTo: filters.deadlineTo || undefined,
    createdFrom: filters.createdFrom || undefined,
    createdTo: filters.createdTo || undefined,
    search: filters.search || undefined,
    page: String(filters.page),
    pageSize: String(filters.pageSize),
    sortBy: filters.sortBy,
    sortOrder: filters.sortOrder,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  const url = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

function personOptionLabel(person: PersonOption) {
  return `${person.name} — ${person.department} · ${positionLabel(person.position)} (#${person.id})`;
}

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(`${value.slice(0, 10)}T00:00:00`));
}

function localDateValue(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function deadlineRange(days: number) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + days);
  return {
    deadlineFrom: localDateValue(start),
    deadlineTo: localDateValue(end),
  };
}

function errorText(error: unknown) {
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
  return "Could not load work items. Please try again.";
}

export default function WorkItemsTable({
  fixedView,
  initialAssignedTo,
}: {
  fixedView?: View;
  initialAssignedTo?: number;
}) {
  const { user } = useAuth();
  const [filters, setFilters] = useState(initialFilters);
  const [filtersReady, setFiltersReady] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedItem, setSelectedItem] = useState<WorkItem | null>(null);
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [creatorSearch, setCreatorSearch] = useState("");
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const filtersRef = useRef(initialFilters);

  const showManagementFilters = ["MANAGER", "SUB_MANAGER", "TEAM_LEAD"].includes(user?.position || "");
  const isManager = user?.position === "MANAGER";
  const pageCount = Math.max(1, Math.ceil((result?.total || 0) / filters.pageSize));
  const advancedFilterCount = [
    Boolean(filters.assignedTo && !initialAssignedTo),
    filters.assigneePosition.length > 0,
    Boolean(filters.createdBy),
    filters.department.length > 0,
    filters.priority.length > 0,
    Boolean(filters.deadlineFrom || filters.deadlineTo),
    Boolean(filters.createdFrom || filters.createdTo),
  ].filter(Boolean).length;

  useEffect(() => {
    const onPopState = () => {
      const restoredFilters = readFilters();
      if (fixedView) restoredFilters.view = fixedView;
      if (initialAssignedTo) restoredFilters.assignedTo = initialAssignedTo;
      filtersRef.current = restoredFilters;
      setFilters(restoredFilters);
    };
    window.addEventListener("popstate", onPopState);
    const timer = window.setTimeout(() => {
      const restored = readFilters();
      if (fixedView) {
        restored.view = fixedView;
        if (restored.status !== "OVERDUE") restored.status = "ALL";
      }
      if (initialAssignedTo) restored.assignedTo = initialAssignedTo;
      filtersRef.current = restored;
      setFilters(restored);
      writeFilters(restored, true);
      setFiltersReady(true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", onPopState);
    };
  }, [fixedView, initialAssignedTo]);

  useEffect(() => {
    if (!filtersReady) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError("");
      try {
        const params: Record<string, string | number> = {
          view: filters.view,
          status: filters.status === "OVERDUE" ? "ALL" : filters.status,
          page: filters.page,
          pageSize: filters.pageSize,
          sortBy: filters.sortBy,
          sortOrder: filters.sortOrder,
        };
        if (filters.assignedTo) params.assignedTo = filters.assignedTo;
        if (filters.assigneePosition.length) params.assigneePosition = filters.assigneePosition.join(",");
        if (filters.createdBy) params.createdBy = filters.createdBy;
        if (filters.department.length) params.department = filters.department.join(",");
        if (filters.priority.length) params.priority = filters.priority.join(",");
        if (filters.deadlineFrom) params.deadlineFrom = filters.deadlineFrom;
        if (filters.deadlineTo) params.deadlineTo = filters.deadlineTo;
        if (filters.createdFrom) params.createdFrom = filters.createdFrom;
        if (filters.createdTo) params.createdTo = filters.createdTo;
        if (filters.status === "OVERDUE") params.overdue = "true";
        if (filters.search) params.search = filters.search;
        const response = await API.get<ApiResponse>("/work-items", {
          params,
          signal: controller.signal,
        });
        setResult(response.data.data);
        if (filters.assignedTo) {
          const assignee = response.data.data.filterOptions.assignees.find((person) => person.id === filters.assignedTo);
          setAssigneeSearch(assignee ? personOptionLabel(assignee) : "");
        }
        if (filters.createdBy) {
          const creator = response.data.data.filterOptions.creators.find((person) => person.id === filters.createdBy);
          setCreatorSearch(creator ? personOptionLabel(creator) : "");
        }
      } catch (requestError) {
        if (!controller.signal.aborted) setError(errorText(requestError));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [filters, filtersReady]);

  const updateFilters = useCallback((patch: Partial<Filters>, resetPage = true, replaceUrl = false) => {
    const current = filtersRef.current;
    const next = { ...current, ...patch, page: resetPage ? 1 : patch.page ?? current.page };
    filtersRef.current = next;
    setFilters(next);
    writeFilters(next, replaceUrl);
  }, []);

  const clearFilters = useCallback(() => {
    setAssigneeSearch("");
    setCreatorSearch("");
    updateFilters({
      status: filtersRef.current.view === "active" ? "ALL" : "IN_PROGRESS",
      assignedTo: initialAssignedTo,
      assigneePosition: [],
      createdBy: undefined,
      department: [],
      priority: [],
      deadlineFrom: "",
      deadlineTo: "",
      createdFrom: "",
      createdTo: "",
      search: "",
      page: 1,
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "DESC",
    });
  }, [initialAssignedTo, updateFilters]);

  const removeChip = useCallback((key: keyof Filters, value?: string) => {
    if (key === "assigneePosition" || key === "department" || key === "priority") {
      const current = filters[key] as string[];
      updateFilters({ [key]: current.filter((entry) => entry !== value) });
      return;
    }
    const reset: Partial<Filters> = {
      assignedTo: undefined,
      createdBy: undefined,
      search: "",
    };
    if (key === "deadlineFrom") {
      updateFilters({ deadlineFrom: "", deadlineTo: "" });
      return;
    }
    if (key === "createdFrom") {
      updateFilters({ createdFrom: "", createdTo: "" });
      return;
    }
    if (key in reset) {
      if (key === "assignedTo") setAssigneeSearch("");
      if (key === "createdBy") setCreatorSearch("");
      updateFilters({ [key]: reset[key] } as Partial<Filters>);
    }
  }, [filters, updateFilters]);

  const chips = useMemo(() => {
    if (!result) return [];
    const items: Array<{ key: keyof Filters; label: string; value?: string }> = [];
    if (filters.assignedTo && !initialAssignedTo) {
      const person = result.filterOptions.assignees.find((option) => option.id === filters.assignedTo);
      items.push({ key: "assignedTo", label: `Assigned to: ${person?.name || filters.assignedTo}` });
    }
    if (filters.createdBy) {
      const person = result.filterOptions.creators.find((option) => option.id === filters.createdBy);
      items.push({ key: "createdBy", label: `Created by: ${person?.name || filters.createdBy}` });
    }
    filters.assigneePosition.forEach((value) => items.push({
      key: "assigneePosition",
      value,
      label: `Position: ${positionLabel(value)}`,
    }));
    filters.department.forEach((value) => items.push({ key: "department", value, label: `Department: ${value}` }));
    filters.priority.forEach((value) => items.push({
      key: "priority",
      value,
      label: `Priority: ${priorityOptions.find((option) => option.value === value)?.label || value}`,
    }));
    if (filters.deadlineFrom || filters.deadlineTo) {
      items.push({ key: "deadlineFrom", label: `Due date: ${filters.deadlineFrom || "Any"} – ${filters.deadlineTo || "Any"}` });
    }
    if (filters.createdFrom || filters.createdTo) {
      items.push({ key: "createdFrom", label: `Created: ${filters.createdFrom || "Any"} – ${filters.createdTo || "Any"}` });
    }
    if (filters.search) items.push({ key: "search", label: `Search: ${filters.search}` });
    return items;
  }, [filters, initialAssignedTo, result]);
  const hasActiveFilters = filters.status !== "ALL" || chips.length > 0;

  const toggleArrayFilter = (key: "assigneePosition" | "department" | "priority", value: string) => {
    const current = filters[key] as string[];
    const next = current.includes(value)
      ? current.filter((entry) => entry !== value)
      : [...current, value];
    updateFilters({ [key]: next } as Pick<Filters, typeof key>);
  };

  const changeSort = (sortBy: SortBy) => {
    const sortOrder = filters.sortBy === sortBy
      ? filters.sortOrder === "ASC" ? "DESC" : "ASC"
      : "DESC";
    updateFilters({ sortBy, sortOrder });
  };

  const visibleStatusTabs = filters.view === "active" ? activeStatusTabs : statusTabs;
  const colCount = filters.view === "active" ? 11 : 10;
  const viewNoun = filters.view === "active" ? "active items" : filters.view;

  return (
    <section className="work-items" aria-label="Tasks and tickets">
      <div className="work-items-toolbar">
        {!fixedView && <div className="work-items-view-switch" role="tablist" aria-label="Work item type">
          <button
            type="button"
            role="tab"
            aria-selected={filters.view === "active"}
            className={filters.view === "active" ? "is-selected" : ""}
            onClick={() => updateFilters({ view: "active", status: "ALL", page: 1, sortBy: "createdAt", sortOrder: "DESC" })}
          >
            Active Work <span>{result?.viewCounts.active ?? "—"}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filters.view === "tasks"}
            className={filters.view === "tasks" ? "is-selected" : ""}
            onClick={() => updateFilters({ view: "tasks", status: "ALL", page: 1, sortBy: "createdAt", sortOrder: "DESC" })}
          >
            Tasks <span>{result?.viewCounts.tasks ?? "—"}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filters.view === "tickets"}
            className={filters.view === "tickets" ? "is-selected" : ""}
            onClick={() => updateFilters({ view: "tickets", status: "ALL", page: 1, sortBy: "createdAt", sortOrder: "DESC" })}
          >
            Tickets <span>{result?.viewCounts.tickets ?? "—"}</span>
          </button>
        </div>}
        <div className="work-items-toolbar-actions">
          <label className="work-items-search">
            <span className="sr-only">Search</span>
            <input
              type="search"
              value={filters.search}
              placeholder={filters.view === "active" ? "Search active tasks or tickets…" : `Search by title, assignee, or ${filters.view === "tasks" ? "task" : "ticket"} ID…`}
              onChange={(event) => updateFilters({ search: event.target.value }, true, true)}
            />
          </label>
          {showManagementFilters && !initialAssignedTo && (
            <button
              type="button"
              className="work-items-filter-toggle"
              aria-expanded={filtersExpanded}
              onClick={() => setFiltersExpanded((expanded) => !expanded)}
            >
              <span aria-hidden="true">☷</span>
              Filters
              {advancedFilterCount > 0 && <span className="work-items-filter-count">{advancedFilterCount}</span>}
              <span className="work-items-filter-chevron" aria-hidden="true">{filtersExpanded ? "⌃" : "⌄"}</span>
            </button>
          )}
        </div>
      </div>

      <div className="work-items-subbar">
        <div className="work-items-status-tabs" role="tablist" aria-label="Filter by status">
          {visibleStatusTabs.map((tab) => (
            <button
              type="button"
              role="tab"
              aria-selected={filters.status === tab.value}
              className={`status-filter-${tab.value.toLowerCase()}${filters.status === tab.value ? " is-selected" : ""}`}
              key={tab.value}
              onClick={() => updateFilters({ status: tab.value })}
            >
              {tab.label} <span>{result?.counts[tab.countKey] ?? "—"}</span>
            </button>
          ))}
        </div>

        <span className="work-items-sort-summary" aria-live="polite">
          <strong>{loading ? "Updating…" : `${result?.total ?? 0} ${viewNoun}`}</strong>
          {filters.view === "active" && " · Processing first → Pending"}
          {" · "}
          {filters.sortBy === "referenceId" ? "ID" : filters.sortBy === "title" ? "Title" : filters.sortBy === "status" ? "Status" : filters.sortBy === "priority" ? "Priority" : filters.sortBy === "deadline" ? filters.view === "tasks" ? "Due date" : "Deadline" : filters.sortBy === "assignedTo" ? "Assignee" : filters.sortBy === "createdBy" ? "Creator" : filters.sortBy === "department" ? "Department" : "Created"}
          {filters.sortBy === "createdAt"
            ? filters.sortOrder === "DESC" ? " (newest)" : " (oldest)"
            : filters.sortBy === "deadline"
              ? filters.sortOrder === "ASC" ? " (soonest)" : " (latest)"
              : filters.sortBy === "priority"
                ? filters.sortOrder === "DESC" ? " (highest)" : " (lowest)"
                : filters.sortOrder === "DESC" ? " (Z–A)" : " (A–Z)"}
        </span>
      </div>

        {showManagementFilters && !initialAssignedTo && filtersExpanded && (
        <div className="work-items-filters">
          <div className="work-items-filter-group">
            <h3>People and team</h3>
          <label className="work-items-field">
            Assigned to
            <input
              list="work-item-assignees"
              value={assigneeSearch}
              placeholder="Search people…"
              onChange={(event) => {
                const value = event.target.value;
                setAssigneeSearch(value);
                const match = result?.filterOptions.assignees.find((person) => personOptionLabel(person) === value);
                updateFilters({ assignedTo: match?.id });
              }}
            />
            <datalist id="work-item-assignees">
              {(result?.filterOptions.assignees || []).map((person) => (
                <option key={person.id} value={personOptionLabel(person)} />
              ))}
            </datalist>
          </label>

          <fieldset className="work-items-fieldset">
            <legend>Assignee position</legend>
            <div className="work-items-checks">
              {(result?.filterOptions.positions || []).map((position) => (
                <label key={position}>
                  <input
                    type="checkbox"
                    checked={filters.assigneePosition.includes(position)}
                    onChange={() => toggleArrayFilter("assigneePosition", position)}
                  />
                  {positionLabel(position)}
                </label>
              ))} 
            </div>
          </fieldset>

          <label className="work-items-field">
            Created by
            <input
              list="work-item-creators"
              value={creatorSearch}
              placeholder="Search creators…"
              onChange={(event) => {
                const value = event.target.value;
                setCreatorSearch(value);
                const match = result?.filterOptions.creators.find((person) => personOptionLabel(person) === value);
                updateFilters({ createdBy: match?.id });
              }}
            />
            <datalist id="work-item-creators">
              {(result?.filterOptions.creators || []).map((person) => (
                <option key={person.id} value={personOptionLabel(person)} />
              ))}
            </datalist>
          </label>

          {isManager && (
            <fieldset className="work-items-fieldset">
              <legend>Department</legend>
              <div className="work-items-checks">
                {(result?.filterOptions.departments || []).map((department) => (
                  <label key={department}>
                    <input
                      type="checkbox"
                      checked={filters.department.includes(department)}
                      onChange={() => toggleArrayFilter("department", department)}
                    />
                    {department}
                  </label>
                ))} 
              </div>
            </fieldset>
          )}
          </div>

          <div className="work-items-filter-group">
            <h3>Priority and dates</h3>
          <fieldset className="work-items-fieldset">
            <legend>Priority</legend>
            <div className="work-items-priority-filters">
              {priorityOptions.map((option) => (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={filters.priority.includes(option.value)}
                  className={`work-items-priority-filter priority-filter-${option.value.toLowerCase()}${filters.priority.includes(option.value) ? " is-selected" : ""}`}
                  key={option.value}
                  onClick={() => toggleArrayFilter("priority", option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>

          <label className="work-items-field">
            Due date from
            <input type="date" value={filters.deadlineFrom} onChange={(event) => updateFilters({ deadlineFrom: event.target.value })} />
          </label>
          <label className="work-items-field">
            Due date to
            <input type="date" value={filters.deadlineTo} onChange={(event) => updateFilters({ deadlineTo: event.target.value })} />
          </label>
          <div className="work-items-presets" aria-label="Due date shortcuts">
            <span>Due date:</span>
            <button type="button" onClick={() => updateFilters(deadlineRange(0))}>Today</button>
            <button type="button" onClick={() => updateFilters(deadlineRange(7))}>Next 7 days</button>
            <button type="button" onClick={() => updateFilters(deadlineRange(30))}>Next 30 days</button>
            <button type="button" onClick={() => updateFilters({ deadlineFrom: "", deadlineTo: "" })}>Any date</button>
          </div>
          <label className="work-items-field">
            Created from
            <input type="date" value={filters.createdFrom} onChange={(event) => updateFilters({ createdFrom: event.target.value })} />
          </label>
          <label className="work-items-field">
            Created to
            <input type="date" value={filters.createdTo} onChange={(event) => updateFilters({ createdTo: event.target.value })} />
          </label>
          </div>
        </div>
      )}

      {chips.length > 0 && (
        <div className="work-items-filter-summary">
          <div className="work-items-chips" aria-label="Active filters">
            {chips.map((chip, index) => (
              <button
                type="button"
                key={`${chip.key}-${chip.value || index}`}
                onClick={() => removeChip(chip.key, chip.value)}
                aria-label={`Remove ${chip.label} filter`}
              >
                {chip.label} <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
          <button type="button" className="work-items-reset" onClick={clearFilters}>Reset all</button>
        </div>
      )}

      {error ? (
        <div className="work-items-state work-items-error" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setFilters((current) => ({ ...current }))}>Retry</button>
        </div>
      ) : (
        <>
          <div className="work-items-table-scroll">
            <table className="work-items-table">
              <thead>
                <tr>
                  {filters.view === "active" && <th>Type</th>}
                  {(["referenceId", "title", "status"] as const).map((key) => {
                    const label = key === "referenceId"
                      ? filters.view === "tasks" ? "Task ID" : filters.view === "tickets" ? "Ticket ID" : "ID"
                      : key === "title"
                        ? filters.view === "tasks" ? "Task" : filters.view === "tickets" ? "Ticket" : "Work item"
                        : "Status";
                    return <th key={key} aria-sort={filters.sortBy === key ? filters.sortOrder === "ASC" ? "ascending" : "descending" : "none"}>
                      <button type="button" aria-pressed={filters.sortBy === key} onClick={() => changeSort(key)}>
                        {label}{filters.sortBy === key ? (filters.sortOrder === "ASC" ? " ↑" : " ↓") : ""}
                      </button>
                    </th>;
                  })}
                  <th aria-sort={filters.sortBy === "priority" ? filters.sortOrder === "ASC" ? "ascending" : "descending" : "none"}>
                    <button
                      type="button"
                      aria-pressed={filters.sortBy === "priority"}
                      aria-label={`Sort by priority, ${filters.sortBy === "priority" ? filters.sortOrder === "DESC" ? "highest first" : "lowest first" : "highest first"}`}
                      onClick={() => changeSort("priority")}
                    >
                      Priority{filters.sortBy === "priority" ? (filters.sortOrder === "ASC" ? " ↑" : " ↓") : ""}
                    </button>
                  </th>
                  <th aria-sort={filters.sortBy === "deadline" ? filters.sortOrder === "ASC" ? "ascending" : "descending" : "none"}>
                    <button
                      type="button"
                      aria-pressed={filters.sortBy === "deadline"}
                      aria-label={`Sort by deadline, ${filters.sortBy === "deadline" ? filters.sortOrder === "ASC" ? "earliest first" : "latest first" : "latest first"}`}
                      onClick={() => changeSort("deadline")}
                    >
                      Timeline / Due{filters.sortBy === "deadline" ? (filters.sortOrder === "ASC" ? " ↑" : " ↓") : ""}
                    </button>
                  </th>
                  {(["assignedTo", "createdBy", "department"] as const).map((key) => {
                    const label = key === "assignedTo" ? "Assignee" : key === "createdBy" ? "Created by" : "Department";
                    return <th key={key} aria-sort={filters.sortBy === key ? filters.sortOrder === "ASC" ? "ascending" : "descending" : "none"}>
                      <button type="button" aria-pressed={filters.sortBy === key} onClick={() => changeSort(key)}>
                        {label}{filters.sortBy === key ? (filters.sortOrder === "ASC" ? " ↑" : " ↓") : ""}
                      </button>
                    </th>;
                  })}
                  <th aria-sort={filters.sortBy === "createdAt" ? filters.sortOrder === "ASC" ? "ascending" : "descending" : "none"}>
                    <button type="button" aria-pressed={filters.sortBy === "createdAt"} onClick={() => changeSort("createdAt")}>
                      Created{filters.sortBy === "createdAt" ? (filters.sortOrder === "ASC" ? " ↑" : " ↓") : ""}
                    </button>
                  </th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 6 }, (_, index) => (
                    <tr className="work-items-skeleton" key={index}>
                      {Array.from({ length: colCount }, (_, cell) => <td key={cell}><span /></td>)}
                    </tr>
                  ))
                ) : result?.data.length ? (
                  result.data.map((item) => {
                    const overdue = !!item.deadline &&
                      item.deadline.slice(0, 10) < localDateValue(new Date()) &&
                      item.status !== "DONE";
                    const rowStatusClass = item.status === "IN_PROGRESS" || item.status === "IN_REVIEW"
                      ? "is-processing-row"
                      : item.status === "PENDING"
                        ? "is-pending-row"
                        : "";
                    return (
                      <tr key={`${item.type}-${item.id}`} className={rowStatusClass}>
                        {filters.view === "active" && (
                          <td>
                            <span className={`work-items-type type-${item.type}`}>
                              {item.type === "task" ? "Task" : "Ticket"}
                            </span>
                          </td>
                        )}
                        <td className="work-items-id">{item.referenceId}</td>
                        <td className="work-items-title">
                          <span>{item.title}</span>
                          {item.project?.title && (
                            <small className="block text-[10px] font-medium text-indigo-500">
                              📁 {item.project.title}
                            </small>
                          )}
                        </td>
                        <td><span className={`work-items-status status-${item.status.toLowerCase()}`}>{statusLabels[item.status] || item.status}</span></td>
                        <td><span className={`work-items-priority priority-${item.priority.toLowerCase()}`}>{priorityOptions.find((option) => option.value === item.priority)?.label || item.priority}</span></td>
                        <td className={overdue ? "is-overdue" : ""}>{item.startDate ? <><span>{formatDate(item.startDate)} – {formatDate(item.deadline)}</span><small className="block">{Math.floor((Date.parse(`${item.deadline?.slice(0, 10)}T00:00:00Z`) - Date.parse(`${item.startDate.slice(0, 10)}T00:00:00Z`)) / 86400000) + 1} days</small></> : formatDate(item.deadline)}</td>
                        <td>
                          {item.assignedTo ? (
                            <>
                              <strong>{item.assignedTo.name}</strong>
                              <small>{item.assignedTo.department} · {positionLabel(item.assignedTo.position)}</small>
                            </>
                          ) : "Unassigned"}
                        </td>
                        <td>
                          {item.createdBy ? (
                            <>
                              <strong>{item.createdBy.name}</strong>
                              <small>{positionLabel(item.createdBy.position)}</small>
                            </>
                          ) : "—"}
                        </td>
                        <td>{item.department}</td>
                        <td>{formatDate(item.createdAt)}</td>
                        <td><button type="button" className="work-items-view-row" onClick={() => setSelectedItem(item)}>Details</button></td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={colCount}>
                      <div className="work-items-empty">
                        <strong>{hasActiveFilters ? `No ${viewNoun} match these filters` : `No ${viewNoun} right now`}</strong>
                        <span>{hasActiveFilters ? "Try showing all statuses or clearing filters." : "All pending and in-progress work will appear here."}</span>
                        <div className="flex flex-wrap justify-center gap-2">
                          {hasActiveFilters && <button type="button" onClick={() => updateFilters({ status: "ALL", assigneePosition: [], department: [], priority: [], assignedTo: initialAssignedTo, createdBy: undefined, deadlineFrom: "", deadlineTo: "", createdFrom: "", createdTo: "", search: "" })}>Show All ({filters.view === "active" ? "Processing + Pending" : filters.view})</button>}
                          {!fixedView && filters.view !== "active" && (result?.viewCounts.active ?? 0) > 0 && (
                            <button type="button" onClick={() => updateFilters({ view: "active", status: "ALL" })}>
                              View Active Work ({result?.viewCounts.active})
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="work-items-mobile-list" aria-label={`${viewNoun} list`}>
            {loading ? (
              Array.from({ length: 4 }, (_, index) => <div className="work-items-mobile-card work-items-mobile-skeleton" key={index}><span /><span /><span /></div>)
            ) : result?.data.length ? (
              result.data.map((item) => {
                const overdue = !!item.deadline &&
                  item.deadline.slice(0, 10) < localDateValue(new Date()) &&
                  item.status !== "DONE";
                return (
                  <article className="work-items-mobile-card" key={`${item.type}-${item.id}`}>
                    <div className="work-items-mobile-card-heading">
                      <div className="flex items-center gap-1.5">
                        {filters.view === "active" && (
                          <span className={`work-items-type type-${item.type}`}>
                            {item.type === "task" ? "Task" : "Ticket"}
                          </span>
                        )}
                        <span className="work-items-id">{item.referenceId}</span>
                      </div>
                      <span className={`work-items-status status-${item.status.toLowerCase()}`}>{statusLabels[item.status] || item.status}</span>
                    </div>
                    <h3>{item.title}</h3>
                    {item.project?.title && (
                      <p className="text-[11px] font-medium text-indigo-500 mb-1">
                        📁 {item.project.title}
                      </p>
                    )}
                    <div className="work-items-mobile-badges">
                      <span className={`work-items-priority priority-${item.priority.toLowerCase()}`}>
                        {priorityOptions.find((option) => option.value === item.priority)?.label || item.priority}
                      </span>
                      <span className={overdue ? "is-overdue" : ""}>
                        {item.startDate
                          ? `${formatDate(item.startDate)} – ${formatDate(item.deadline)}`
                          : formatDate(item.deadline)}
                      </span>
                    </div>
                    {item.startDate && item.deadline && (
                      <small className="work-items-mobile-duration">
                        {Math.floor((Date.parse(`${item.deadline.slice(0, 10)}T00:00:00Z`) - Date.parse(`${item.startDate.slice(0, 10)}T00:00:00Z`)) / 86400000) + 1} calendar days
                      </small>
                    )}
                    <dl className="work-items-mobile-meta">
                      <div><dt>Assignee</dt><dd>{item.assignedTo?.name || "Unassigned"}</dd></div>
                      <div><dt>Created by</dt><dd>{item.createdBy?.name || "—"}</dd></div>
                      <div><dt>Department</dt><dd>{item.department || "—"}</dd></div>
                      <div><dt>Created</dt><dd>{formatDate(item.createdAt)}</dd></div>
                    </dl>
                    <button type="button" className="work-items-view-row" onClick={() => setSelectedItem(item)}>Details</button>
                  </article>
                );
              })
            ) : (
              <div className="work-items-mobile-card work-items-empty">
                <strong>{hasActiveFilters ? `No ${viewNoun} match these filters` : `No ${viewNoun} right now`}</strong>
                <span>{hasActiveFilters ? "Clear some filters to see more results." : "New work will appear here when it is created."}</span>
                {hasActiveFilters && <button type="button" onClick={clearFilters}>Clear filters</button>}
              </div>
            )}
          </div>

          <div className="work-items-pagination">
            <label>
              Rows per page
              <select
                value={filters.pageSize}
                onChange={(event) => updateFilters({ pageSize: Number(event.target.value) })}
              >
                {[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <span>Page {filters.page} of {pageCount}</span>
            <button type="button" disabled={filters.page <= 1 || loading} onClick={() => updateFilters({ page: filters.page - 1 }, false)}>Previous</button>
            <button type="button" disabled={filters.page >= pageCount || loading} onClick={() => updateFilters({ page: filters.page + 1 }, false)}>Next</button>
          </div>
        </>
      )}

      {selectedItem && (
        <WorkItemDetails
          key={`${selectedItem.type}-${selectedItem.id}`}
          item={selectedItem}
          assignableUsers={result?.filterOptions.assignees || []}
          onClose={() => setSelectedItem(null)}
        />
      )}
    </section>
  );
}
