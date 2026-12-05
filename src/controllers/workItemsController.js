const { Op } = require("sequelize");
const db = require("../models");
const { DEPARTMENTS } = require("../../shared/organization");
const { lowerPositions } = require("../lib/queryFilters");
const { can } = require("../lib/rbac");
const {
  ASSIGNEE_POSITIONS,
  STATUS_GROUPS,
  createWorkItemScope,
  buildWorkItemWhere,
  getStatusGroup,
  normalizeWorkItem,
} = require("../lib/workItemQueries");

const Task = db.Task;
const Ticket = db.Ticket;
const Project = db.Project;
const User = db.User;

const statusKeys = ["PENDING", "IN_PROGRESS", "IN_REVIEW", "DONE", "BLOCKED"];
const ACTIVE_PROCESSING_STATUSES = [...STATUS_GROUPS.IN_PROGRESS, ...STATUS_GROUPS.IN_REVIEW];
const ACTIVE_PENDING_STATUSES = [...STATUS_GROUPS.PENDING];
const ACTIVE_STATUSES = [...ACTIVE_PROCESSING_STATUSES, ...ACTIVE_PENDING_STATUSES];
const PRIORITY_RANK = { LOW: 1, MEDIUM: 2, HIGH: 3, URGENT: 4 };

const TASK_ATTRIBUTES = [
  "id",
  "title",
  "description",
  "status",
  "priority",
  "progress",
  "department",
  "projectId",
  "dueDate",
  "startDate",
  "createdAt",
  "assignedTo",
  "assignedById",
  "createdById",
];
const TICKET_ATTRIBUTES = [
  "id",
  "ticketId",
  "title",
  "description",
  "status",
  "priority",
  "progress",
  "department",
  "projectId",
  "deadline",
  "startDate",
  "createdAt",
  "assignedTo",
  "createdBy",
];

function modelInclude(view) {
  const base = [
    { model: User, as: "assignee", attributes: ["id", "name", "department", "position"], required: false },
    { model: User, as: "creator", attributes: ["id", "name", "position"], required: false },
  ];
  if (Project) {
    base.push({ model: Project, as: "project", attributes: ["id", "title", "department"], required: false });
  }
  if (view === "tasks") {
    base.push({ model: User, as: "assignedByUser", attributes: ["id", "name", "position"], required: false });
  }
  return base;
}

function assigneeScopeInclude() {
  return [{ model: User, as: "assignee", attributes: [], required: false }];
}

function combinePriorityOrder(view, direction) {
  const values = view === "tasks"
    ? "'Low', 'LOW', 'Medium', 'MEDIUM', 'High', 'HIGH', 'Urgent', 'URGENT'"
    : "'LOW', 'P2', 'MEDIUM', 'P1', 'HIGH', 'P0', 'URGENT'";
  return db.sequelize.literal(`FIELD(${view === "tasks" ? "Task" : "Ticket"}.priority, ${values}) ${direction}`);
}

function orderBy(view, sortBy, sortOrder) {
  const modelName = view === "tasks" ? "Task" : "Ticket";
  const deadlineField = view === "tasks" ? "dueDate" : "deadline";
  if (sortBy === "referenceId") {
    return [[view === "tasks" ? "id" : "ticketId", sortOrder], ["createdAt", "DESC"]];
  }
  if (sortBy === "title" || sortBy === "department") {
    return [[sortBy, sortOrder], ["createdAt", "DESC"]];
  }
  if (sortBy === "status") {
    const statusRank = "FIELD(" + modelName + ".status, 'Pending', 'TODO', 'Open', 'In-Progress', 'IN_PROGRESS', 'IN_REVIEW', 'Completed', 'DONE', 'Resolved', 'Closed', 'BLOCKED')";
    return [[db.sequelize.literal(`${statusRank} ${sortOrder}`)], ["createdAt", "DESC"]];
  }
  if (sortBy === "assignedTo" || sortBy === "createdBy") {
    const association = sortBy === "assignedTo" ? "assignee" : "creator";
    return [[{ model: User, as: association }, "name", sortOrder], ["createdAt", "DESC"]];
  }
  if (sortBy === "priority") {
    return [[combinePriorityOrder(view, sortOrder)], ["createdAt", "DESC"]];
  }
  if (sortBy === "createdAt") {
    return [["createdAt", sortOrder], ["id", "DESC"]];
  }
  if (view === "tickets") {
    return [
      [db.sequelize.literal(`${modelName}.deadline IS NULL ASC`)],
      [deadlineField, sortOrder],
      ["createdAt", "DESC"],
    ];
  }
  return [[deadlineField, sortOrder], ["createdAt", "DESC"]];
}

async function statusCounts(Model, view, actor, User, scope, filters) {
  const countFilters = { ...filters, status: "ALL", overdue: undefined };
  const where = await buildWorkItemWhere({
    view,
    actor,
    User,
    scope,
    filters: countFilters,
    includeStatus: false,
  });
  const overdueWhere = await buildWorkItemWhere({
    view,
    actor,
    User,
    scope,
    filters: { ...countFilters, overdue: "true" },
    includeStatus: false,
  });
  const [grouped, overdue] = await Promise.all([
    Model.findAll({
      attributes: [
        "status",
        [db.sequelize.fn("COUNT", db.sequelize.col(`${Model.name}.id`)), "count"],
      ],
      where,
      include: assigneeScopeInclude(),
      group: [db.sequelize.col(`${Model.name}.status`)],
      raw: true,
    }),
    Model.count({
      where: overdueWhere,
      include: assigneeScopeInclude(),
      distinct: true,
    }),
  ]);
  const counts = Object.fromEntries([...statusKeys, "ALL", "OVERDUE"].map((key) => [key, 0]));
  for (const row of grouped) {
    const bucket = getStatusGroup(row.status);
    if (bucket) counts[bucket] += Number(row.count);
  }
  counts.ALL = statusKeys.reduce((total, key) => total + counts[key], 0);
  counts.OVERDUE = overdue;
  return counts;
}

function activeStatusValuesForFilter(requestedStatus) {
  if (requestedStatus === "IN_PROGRESS") return ACTIVE_PROCESSING_STATUSES;
  if (requestedStatus === "IN_REVIEW") return STATUS_GROUPS.IN_REVIEW;
  if (requestedStatus === "PENDING") return ACTIVE_PENDING_STATUSES;
  return ACTIVE_STATUSES;
}

function withActiveStatusFilter(baseWhere, requestedStatus = "ALL") {
  const allowed = activeStatusValuesForFilter(requestedStatus);
  return { [Op.and]: [baseWhere, { status: { [Op.in]: allowed } }] };
}

function activeProcessingRank(normalizedStatus) {
  return normalizedStatus === "IN_PROGRESS" || normalizedStatus === "IN_REVIEW" ? 0 : 1;
}

function compareMergedWorkItems(a, b, sortBy, sortOrder) {
  // Always display active Processing items before Pending items in the unified queue.
  const groupDiff = activeProcessingRank(a.status) - activeProcessingRank(b.status);
  if (groupDiff !== 0) return groupDiff;

  const dir = sortOrder === "ASC" ? 1 : -1;
  let cmp = 0;

  if (sortBy === "priority") {
    cmp = (PRIORITY_RANK[a.priority] || 0) - (PRIORITY_RANK[b.priority] || 0);
  } else if (sortBy === "deadline") {
    const da = a.deadline || "9999-12-31";
    const dbDate = b.deadline || "9999-12-31";
    cmp = da.localeCompare(dbDate);
  } else if (sortBy === "assignedTo") {
    cmp = (a.assignedTo?.name || "").localeCompare(b.assignedTo?.name || "");
  } else if (sortBy === "createdBy") {
    cmp = (a.createdBy?.name || "").localeCompare(b.createdBy?.name || "");
  } else if (sortBy === "title" || sortBy === "department" || sortBy === "referenceId" || sortBy === "status") {
    cmp = String(a[sortBy] || "").localeCompare(String(b[sortBy] || ""));
  } else {
    cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  }

  if (cmp !== 0) return cmp * dir;
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
}

function activeOrderBy(view, sortBy, sortOrder) {
  const modelName = view === "tasks" ? "Task" : "Ticket";
  const processingFirst = db.sequelize.literal(
    `CASE WHEN ${modelName}.status IN ('In-Progress', 'IN_PROGRESS', 'IN_REVIEW') THEN 0 ELSE 1 END ASC`
  );
  return [[processingFirst], ...orderBy(view, sortBy, sortOrder)];
}

async function listWorkItems(req, res) {
  try {
    const query = req.validatedQuery;
    const { view, page, pageSize, sortBy, sortOrder } = query;
    const canViewTasks = can(req.user, "task:view:own");
    const canViewTickets = can(req.user, "ticket:view:own");

    const scope = await createWorkItemScope({ actor: req.user, User, Task, Ticket });
    const [taskAllWhere, ticketAllWhere, creators] = await Promise.all([
      canViewTasks
        ? buildWorkItemWhere({
            view: "tasks",
            actor: req.user,
            User,
            scope,
            filters: { ...query, status: "ALL", overdue: undefined },
            includeStatus: false,
          })
        : null,
      canViewTickets
        ? buildWorkItemWhere({
            view: "tickets",
            actor: req.user,
            User,
            scope,
            filters: { ...query, status: "ALL", overdue: undefined },
            includeStatus: false,
          })
        : null,
      User.findAll({
        where: { id: { [Op.in]: scope.creatorIds } },
        attributes: ["id", "name", "department", "position"],
        order: [["name", "ASC"]],
        raw: true,
      }),
    ]);

    const taskActiveBaseWhere = canViewTasks
      ? await buildWorkItemWhere({
          view: "tasks",
          actor: req.user,
          User,
          scope,
          filters: { ...query, status: "ALL" },
          includeStatus: false,
        })
      : null;
    const ticketActiveBaseWhere = canViewTickets
      ? await buildWorkItemWhere({
          view: "tickets",
          actor: req.user,
          User,
          scope,
          filters: { ...query, status: "ALL" },
          includeStatus: false,
        })
      : null;

    const [taskCount, ticketCount, activeTaskCountTotal, activeTicketCountTotal] = await Promise.all([
      taskAllWhere ? Task.count({ where: taskAllWhere, include: assigneeScopeInclude(), distinct: true }) : 0,
      ticketAllWhere ? Ticket.count({ where: ticketAllWhere, include: assigneeScopeInclude(), distinct: true }) : 0,
      taskAllWhere
        ? Task.count({
            where: withActiveStatusFilter(taskAllWhere, "ALL"),
            include: assigneeScopeInclude(),
            distinct: true,
          })
        : 0,
      ticketAllWhere
        ? Ticket.count({
            where: withActiveStatusFilter(ticketAllWhere, "ALL"),
            include: assigneeScopeInclude(),
            distinct: true,
          })
        : 0,
    ]);

    const filterOptions = {
      assignees: scope.activeUsers,
      creators,
      departments: req.user.position === "MANAGER" ? DEPARTMENTS : [req.user.department],
      positions: req.user.position === "MANAGER"
        ? ASSIGNEE_POSITIONS
        : ASSIGNEE_POSITIONS.filter((position) => lowerPositions(req.user).includes(position)),
    };

    if (view === "active") {
      const fetchCap = Math.min(Math.max(page * pageSize, 200), 1000);
      const taskWhere = taskActiveBaseWhere ? withActiveStatusFilter(taskActiveBaseWhere, query.status) : null;
      const ticketWhere = ticketActiveBaseWhere ? withActiveStatusFilter(ticketActiveBaseWhere, query.status) : null;

      const [taskCounts, ticketCounts, taskOverdueWhere, ticketOverdueWhere, taskRows, ticketRows, exactTaskTotal, exactTicketTotal] =
        await Promise.all([
          canViewTasks ? statusCounts(Task, "tasks", req.user, User, scope, query) : null,
          canViewTickets ? statusCounts(Ticket, "tickets", req.user, User, scope, query) : null,
          canViewTasks
            ? buildWorkItemWhere({
                view: "tasks",
                actor: req.user,
                User,
                scope,
                filters: { ...query, status: "ALL", overdue: "true" },
                includeStatus: false,
              })
            : null,
          canViewTickets
            ? buildWorkItemWhere({
                view: "tickets",
                actor: req.user,
                User,
                scope,
                filters: { ...query, status: "ALL", overdue: "true" },
                includeStatus: false,
              })
            : null,
          taskWhere
            ? Task.findAll({
                where: taskWhere,
                attributes: TASK_ATTRIBUTES,
                include: modelInclude("tasks"),
                order: activeOrderBy("tasks", sortBy, sortOrder),
                limit: fetchCap,
              })
            : [],
          ticketWhere
            ? Ticket.findAll({
                where: ticketWhere,
                attributes: TICKET_ATTRIBUTES,
                include: modelInclude("tickets"),
                order: activeOrderBy("tickets", sortBy, sortOrder),
                limit: fetchCap,
              })
            : [],
          taskWhere ? Task.count({ where: taskWhere, include: assigneeScopeInclude(), distinct: true }) : 0,
          ticketWhere ? Ticket.count({ where: ticketWhere, include: assigneeScopeInclude(), distinct: true }) : 0,
        ]);

      const [activeTaskOverdueCount, activeTicketOverdueCount] = await Promise.all([
        taskOverdueWhere
          ? Task.count({ where: withActiveStatusFilter(taskOverdueWhere, "ALL"), include: assigneeScopeInclude(), distinct: true })
          : 0,
        ticketOverdueWhere
          ? Ticket.count({ where: withActiveStatusFilter(ticketOverdueWhere, "ALL"), include: assigneeScopeInclude(), distinct: true })
          : 0,
      ]);

      const inProgressTotal =
        (taskCounts ? taskCounts.IN_PROGRESS + taskCounts.IN_REVIEW : 0) +
        (ticketCounts ? ticketCounts.IN_PROGRESS + ticketCounts.IN_REVIEW : 0);
      const pendingTotal =
        (taskCounts ? taskCounts.PENDING : 0) + (ticketCounts ? ticketCounts.PENDING : 0);

      const merged = [
        ...taskRows.map((row) => normalizeWorkItem(row, "tasks")),
        ...ticketRows.map((row) => normalizeWorkItem(row, "tickets")),
      ].sort((a, b) => compareMergedWorkItems(a, b, sortBy, sortOrder));

      const offset = (page - 1) * pageSize;
      const paged = merged.slice(offset, offset + pageSize);

      return res.status(200).json({
        success: true,
        data: {
          data: paged,
          total: exactTaskTotal + exactTicketTotal,
          page,
          pageSize,
          counts: {
            pending: pendingTotal,
            inProgress: inProgressTotal,
            inReview: (taskCounts?.IN_REVIEW || 0) + (ticketCounts?.IN_REVIEW || 0),
            done: 0,
            blocked: 0,
            overdue: activeTaskOverdueCount + activeTicketOverdueCount,
            all: inProgressTotal + pendingTotal,
          },
          viewCounts: {
            active: activeTaskCountTotal + activeTicketCountTotal,
            tasks: taskCount,
            tickets: ticketCount,
          },
          filterOptions,
        },
      });
    }

    const Model = view === "tasks" ? Task : Ticket;
    const [where, counts] = await Promise.all([
      buildWorkItemWhere({ view, actor: req.user, User, scope, filters: query }),
      statusCounts(Model, view, req.user, User, scope, query),
    ]);

    const [total, rows] = await Promise.all([
      Model.count({
        where,
        include: assigneeScopeInclude(),
        distinct: true,
      }),
      Model.findAll({
        where,
        attributes: view === "tasks" ? TASK_ATTRIBUTES : TICKET_ATTRIBUTES,
        include: modelInclude(view),
        order: orderBy(view, sortBy, sortOrder),
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        data: rows.map((row) => normalizeWorkItem(row, view)),
        total,
        page,
        pageSize,
        counts: {
          pending: counts.PENDING,
          inProgress: counts.IN_PROGRESS,
          inReview: counts.IN_REVIEW,
          done: counts.DONE,
          blocked: counts.BLOCKED,
          overdue: counts.OVERDUE,
          all: counts.ALL,
        },
        viewCounts: {
          active: activeTaskCountTotal + activeTicketCountTotal,
          tasks: taskCount,
          tickets: ticketCount,
        },
        filterOptions,
      },
    });
  } catch (error) {
    console.error("List work items failed:", error);
    return res.status(500).json({
      ok: false,
      error: { code: "WORK_ITEMS_UNAVAILABLE", message: "Work items could not be loaded." },
      success: false,
      message: "Work items could not be loaded.",
    });
  }
}

module.exports = {
  listWorkItems,
  compareMergedWorkItems,
  withActiveStatusFilter,
};
