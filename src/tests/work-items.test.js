const test = require("node:test");
const assert = require("node:assert/strict");
const { Op } = require("sequelize");
const { workItemListQuery } = require("../validators/schemas");
const {
  STATUS_GROUPS,
  buildWorkItemWhere,
  createWorkItemScope,
  getPriorityGroup,
  getStatusGroup,
  normalizeWorkItem,
} = require("../lib/workItemQueries");

const userModel = {
  async findAll({ where }) {
    const positions = where.position?.[Op.in] || [];
    if (positions.includes("INTERN")) return [{ id: 8 }];
    return [];
  },
};

test("work item query defaults to the Tasks view and Pending status", () => {
  const parsed = workItemListQuery.safeParse({});
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.view, "tasks");
  assert.equal(parsed.data.status, "PENDING");
  assert.equal(parsed.data.sortBy, "createdAt");
  assert.equal(parsed.data.sortOrder, "DESC");
});

test("work item status groups map the separate model enums consistently", () => {
  assert.ok(STATUS_GROUPS.PENDING.includes("Pending"));
  assert.ok(STATUS_GROUPS.PENDING.includes("Open"));
  assert.equal(getStatusGroup("In-Progress"), "IN_PROGRESS");
  assert.equal(getStatusGroup("Resolved"), "DONE");
  assert.equal(getStatusGroup("BLOCKED"), "BLOCKED");
});

test("overdue work item filters match past deadlines and exclude completed items", async () => {
  const where = await buildWorkItemWhere({
    view: "tasks",
    actor: { id: 3, position: "EMPLOYEE", department: "Development" },
    User: userModel,
    scope: {
      assignableIds: [3],
      creatorIds: [3],
      taskScope: { assignedTo: 3 },
      ticketScope: { department: "Development" },
    },
    filters: { status: "ALL", overdue: "true" },
  });
  const conditions = where[Op.and];
  const deadlineCondition = conditions.find((condition) => condition.dueDate);
  const statusCondition = conditions.find((condition) => condition.status);

  assert.ok(deadlineCondition.dueDate[Op.lt] <= new Date().toISOString().slice(0, 10));
  assert.deepEqual(statusCondition.status[Op.notIn], ["Completed", "DONE", "Resolved", "Closed"]);
});

test("priority values from both models normalize for the shared badges", () => {
  assert.equal(getPriorityGroup("P0", "ticket"), "URGENT");
  assert.equal(getPriorityGroup("High", "task"), "HIGH");
  assert.equal(getPriorityGroup("P2", "ticket"), "MEDIUM");
});

test("creator options are derived from records visible through both scopes", async () => {
  const User = {
    async findAll() {
      return [{ id: 3 }, { id: 5 }, { id: 8 }];
    },
  };
  const Task = {
    async findAll({ attributes }) {
      return attributes[0] === "createdById"
        ? [{ createdById: 20 }]
        : [{ assignedById: 21 }];
    },
  };
  const Ticket = {
    async findAll() {
      return [{ createdBy: 22 }];
    },
  };
  const scope = await createWorkItemScope({
    actor: { id: 3, role: "EMPLOYEE", position: "SUB_MANAGER", department: "Development" },
    User,
    Task,
    Ticket,
  });
  assert.deepEqual(scope.creatorIds.sort(), [20, 21, 22]);
});

test("a non-manager cannot use a department URL filter to widen their scoped results", async () => {
  const actor = { id: 3, position: "SUB_MANAGER", department: "Development" };
  const scope = {
    visibleIds: [3, 5, 8],
    assignableIds: [5, 8],
    creatorIds: [3, 5, 8],
    taskScope: {
      [Op.and]: [{ assignedTo: { [Op.in]: [3, 5, 8] } }, { department: "Development" }],
    },
    ticketScope: { department: "Development" },
  };
  const where = await buildWorkItemWhere({
    view: "tasks",
    actor,
    User: userModel,
    scope,
    filters: { status: "ALL", department: ["Legal"] },
  });
  assert.deepEqual(where[Op.and][0], scope.taskScope);
  assert.equal(where[Op.and].some((item) => item.department === "Legal"), false);
});

test("a Team Lead position filter cannot select a Sub Manager", async () => {
  const where = await buildWorkItemWhere({
    view: "tasks",
    actor: { id: 3, position: "TEAM_LEAD", department: "Development" },
    User: userModel,
    scope: {
      visibleIds: [3, 5, 8],
      assignableIds: [5, 8],
      creatorIds: [3, 5, 8],
      taskScope: { department: "Development" },
      ticketScope: { department: "Development" },
    },
    filters: { status: "ALL", assigneePosition: ["SUB_MANAGER"] },
  });
  assert.deepEqual(where[Op.and].find((item) => item.assignedTo)?.assignedTo[Op.in], []);
});

const db = require("../models");
const { listWorkItems, compareMergedWorkItems } = require("../controllers/workItemsController");

test("workItemListQuery accepts view=active and compareMergedWorkItems puts Processing before Pending", () => {
  const parsed = workItemListQuery.safeParse({ view: "active", status: "ALL" });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.view, "active");

  const items = [
    { type: "task", id: 1, status: "PENDING", createdAt: "2026-12-04T10:00:00Z", priority: "URGENT" },
    { type: "ticket", id: 2, status: "IN_PROGRESS", createdAt: "2026-12-01T10:00:00Z", priority: "LOW" },
    { type: "task", id: 3, status: "IN_REVIEW", createdAt: "2026-12-02T10:00:00Z", priority: "MEDIUM" },
    { type: "ticket", id: 4, status: "PENDING", createdAt: "2026-12-03T10:00:00Z", priority: "HIGH" },
  ];
  const sorted = [...items].sort((a, b) => compareMergedWorkItems(a, b, "createdAt", "DESC"));
  assert.deepEqual(
    sorted.map((item) => `${item.type}-${item.id}`),
    ["task-3", "ticket-2", "task-1", "ticket-4"],
  );
});

test("listWorkItems view=active combines active tasks & tickets across users for Manager in Processing->Pending order", async () => {
  const origUserFindAll = db.User.findAll;
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origTaskCount = db.Task.count;
  const origTicketCount = db.Ticket.count;

  try {
    db.User.findAll = async () => [
      { id: 1, name: "Manager", department: "Development", position: "MANAGER" },
      { id: 2, name: "Ramesh", department: "Development", position: "EMPLOYEE" },
      { id: 3, name: "Anita", department: "HR", position: "EMPLOYEE" },
    ];
    db.Task.count = async () => 2;
    db.Ticket.count = async () => 2;
    db.Task.findAll = async ({ attributes }) => {
      if (attributes && attributes[0] === "status") {
        return [{ status: "Pending", count: 1 }, { status: "In-Progress", count: 1 }];
      }
      if (attributes && (attributes[0] === "createdById" || attributes[0] === "assignedById")) {
        return [];
      }
      return [
        {
          get: () => ({
            id: 10,
            title: "Build dashboard API",
            status: "Pending",
            priority: "High",
            progress: 0,
            department: "Development",
            dueDate: "2026-12-08",
            createdAt: "2026-12-04T09:00:00Z",
            assignee: { id: 2, name: "Ramesh", department: "Development", position: "EMPLOYEE" },
            creator: { id: 1, name: "Manager", position: "MANAGER" },
          }),
        },
        {
          get: () => ({
            id: 11,
            title: "Active API rollout",
            status: "In-Progress",
            priority: "Urgent",
            progress: 60,
            department: "Development",
            dueDate: "2026-12-05",
            createdAt: "2026-12-03T09:00:00Z",
            assignee: { id: 2, name: "Ramesh", department: "Development", position: "EMPLOYEE" },
            creator: { id: 1, name: "Manager", position: "MANAGER" },
          }),
        },
      ];
    };
    db.Ticket.findAll = async ({ attributes }) => {
      if (attributes && attributes[0] === "status") {
        return [{ status: "Open", count: 1 }, { status: "IN_PROGRESS", count: 1 }];
      }
      if (attributes && attributes[0] === "createdBy") {
        return [];
      }
      return [
        {
          get: () => ({
            id: 20,
            ticketId: "TCK-20",
            title: "Onboarding issue",
            status: "Open",
            priority: "MEDIUM",
            progress: 0,
            department: "HR",
            deadline: "2026-12-09",
            createdAt: "2026-12-04T11:00:00Z",
            assignee: { id: 3, name: "Anita", department: "HR", position: "EMPLOYEE" },
            creator: { id: 1, name: "Manager", position: "MANAGER" },
          }),
        },
        {
          get: () => ({
            id: 21,
            ticketId: "TCK-21",
            title: "VPN fix",
            status: "IN_PROGRESS",
            priority: "HIGH",
            progress: 40,
            department: "Development",
            deadline: "2026-12-06",
            createdAt: "2026-12-04T08:00:00Z",
            assignee: { id: 2, name: "Ramesh", department: "Development", position: "EMPLOYEE" },
            creator: { id: 1, name: "Manager", position: "MANAGER" },
          }),
        },
      ];
    };

    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await listWorkItems(
      {
        user: {
          id: 1,
          position: "MANAGER",
          department: "Development",
          permissions: ["task:view:own", "task:view:any", "ticket:view:own", "ticket:view:any"],
        },
        validatedQuery: workItemListQuery.parse({ view: "active", status: "ALL", page: 1, pageSize: 20 }),
      },
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.data.length, 4);
    assert.deepEqual(
      res.body.data.data.map((i) => `${i.type}:${i.id}:${i.status}`),
      [
        "ticket:21:IN_PROGRESS",
        "task:11:IN_PROGRESS",
        "ticket:20:PENDING",
        "task:10:PENDING",
      ],
    );
    assert.equal(res.body.data.counts.inProgress, 2);
    assert.equal(res.body.data.counts.pending, 2);
  } finally {
    db.User.findAll = origUserFindAll;
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.Task.count = origTaskCount;
    db.Ticket.count = origTicketCount;
  }
});

const projectController = require("../controllers/projectController");

test("normalizeWorkItem includes project and getAllProjects returns task/ticket counts per project", async () => {
  const normalized = normalizeWorkItem(
    {
      get: () => ({
        id: 42,
        title: "API Auth",
        description: null,
        status: "In-Progress",
        priority: "High",
        progress: 50,
        department: "Development",
        projectId: 9,
        project: { id: 9, title: "Core Platform", department: "Development" },
        dueDate: "2026-12-10",
        startDate: "2026-12-05",
        createdAt: "2026-12-05T09:00:00Z",
        assignee: null,
        creator: null,
      }),
    },
    "tasks",
  );
  assert.equal(normalized.projectId, 9);
  assert.equal(normalized.project.title, "Core Platform");

  const origProjectFindAll = db.Project.findAll;
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origUserFindAll = db.User.findAll;

  try {
    db.User.findAll = async () => [{ id: 4, department: "Development", position: "EMPLOYEE" }];
    db.Task.findAll = async () => [{ projectId: 9 }];
    db.Ticket.findAll = async () => [
      { projectId: 9, status: "Open", count: 2 },
      { projectId: 9, status: "Closed", count: 1 },
    ];
    db.Project.findAll = async () => [
      {
        get: () => ({
          id: 9,
          title: "Core Platform",
          description: "Platform build",
          department: "Development",
          createdAt: "2026-12-01T00:00:00Z",
          creator: { id: 1, name: "Manager" },
          tasks: [
            { id: 1, title: "T1", status: "In-Progress" },
            { id: 2, title: "T2", status: "Pending" },
            { id: 3, title: "T3", status: "Completed" },
          ],
        }),
      },
    ];

    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await projectController.getAllProjects(
      { user: { id: 4, position: "EMPLOYEE", department: "Development" } },
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.projects.length, 1);
    assert.deepEqual(res.body.data.projects[0].stats, {
      totalTasks: 3,
      inProgressTasks: 1,
      pendingTasks: 1,
      completedTasks: 1,
      blockedTasks: 0,
      totalTickets: 3,
      openTickets: 2,
      completionRate: 33,
    });
  } finally {
    db.Project.findAll = origProjectFindAll;
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.User.findAll = origUserFindAll;
  }
});

test("getProject returns project tasks, tickets, teamMembers, upcomingDeliveries, and overall completion", async () => {
  const origProjectFindOne = db.Project.findOne;
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origTicketFindOne = db.Ticket.findOne;
  const origAttendanceSetting = db.AttendanceSetting.findOne;
  const origAttendanceRecord = db.AttendanceRecord.findAll;
  const origAttendanceSession = db.AttendanceSession.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origPrefFindAll = db.AttendancePreference.findAll;

  try {
    db.Project.findOne = async () => ({
      get: () => ({
        id: 9,
        title: "Core Platform",
        description: "Platform build",
        department: "Development",
        createdAt: "2026-12-01T00:00:00Z",
        creator: { id: 1, name: "Manager" },
        tasks: [
          {
            id: 1,
            title: "Build API",
            status: "Completed",
            priority: "High",
            progress: 100,
            dueDate: "2026-12-05",
            assignee: { id: 4, name: "Dev A", department: "Development", position: "EMPLOYEE" },
          },
          {
            id: 2,
            title: "Build UI",
            status: "In-Progress",
            priority: "Medium",
            progress: 60,
            dueDate: "2026-12-10",
            assignee: { id: 4, name: "Dev A", department: "Development", position: "EMPLOYEE" },
          },
        ],
      }),
    });
    db.Ticket.findOne = async () => null;
    db.Ticket.findAll = async ({ group } = {}) => {
      if (group) {
        return [{ projectId: 9, status: "Open", count: 1 }];
      }
      return [
        {
          id: 7,
          ticketId: "TCK-7",
          title: "Fix Login Bug",
          status: "Open",
          priority: "P1",
          progress: 20,
          deadline: "2026-12-09",
          createdAt: "2026-12-05T00:00:00Z",
          assignee: { id: 5, name: "Dev B", department: "Development", position: "EMPLOYEE" },
          creator: { id: 1, name: "Manager" },
        },
      ];
    };
    db.Task.findAll = async () => [
      { assignedTo: 4, status: "In-Progress", dueDate: "2026-12-10" },
      { assignedTo: 5, status: "Pending", dueDate: "2026-12-11" },
    ];
    db.AttendanceSetting.findOne = async () => ({ timezone: "Asia/Kolkata" });
    db.AttendanceRecord.findAll = async () => [];
    db.AttendanceSession.findAll = async () => [];
    db.LeaveRequest.findAll = async () => [];
    db.AttendancePreference.findAll = async () => [];

    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await projectController.getProject(
      { user: { id: 1, position: "MANAGER", department: "Development" }, validatedParams: { id: 9 } },
      res,
    );

    assert.equal(res.statusCode, 200);
    const proj = res.body.data.project;
    assert.equal(proj.tickets.length, 1);
    assert.equal(proj.teamMembers.length, 2);
    assert.equal(proj.upcomingDeliveries.length, 2);
    assert.equal(proj.upcomingDeliveries[0].dueDate, "2026-12-09");
    assert.equal(proj.overview.totalWorkItems, 3);
    assert.equal(proj.overview.completedWorkItems, 1);
    assert.equal(proj.overview.overallCompletionRate, 33);
  } finally {
    db.Project.findOne = origProjectFindOne;
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.Ticket.findOne = origTicketFindOne;
    db.AttendanceSetting.findOne = origAttendanceSetting;
    db.AttendanceRecord.findAll = origAttendanceRecord;
    db.AttendanceSession.findAll = origAttendanceSession;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.AttendancePreference.findAll = origPrefFindAll;
  }
});
