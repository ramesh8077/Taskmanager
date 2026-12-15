const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../models");
const attendanceController = require("../controllers/attendanceController");
const taskController = require("../controllers/taskController");
const ticketController = require("../controllers/ticketController");
const ticketWorkflowController = require("../controllers/ticketWorkflowController");
const { DEFAULT_SETTINGS } = require("../lib/attendanceHelpers");
const {
  buildPunchInChatMessage,
  buildPunchOutChatMessage,
  buildWorkItemCreatedChatMessage,
  buildTicketResolvedChatMessage,
  buildTicketClosedChatMessage,
  buildProcessingCompleteChatMessage,
  postActivityToChat,
} = require("../lib/chatActivity");

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function flushAsync() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

test("chatActivity builders format punch, creation, resolved, closed, and processing-complete alerts cleanly", () => {
  assert.equal(
    buildPunchInChatMessage({
      name: "Nisha",
      at: new Date("2026-12-15T04:00:00.000Z"),
      timezone: "Asia/Kolkata",
    }),
    "Nisha has punched in at 09:30 AM."
  );

  assert.equal(
    buildPunchOutChatMessage({
      name: "Nisha",
      at: new Date("2026-12-15T13:00:00.000Z"),
      timezone: "Asia/Kolkata",
    }),
    "Nisha has punched out at 06:30 PM."
  );

  assert.equal(
    buildWorkItemCreatedChatMessage({
      type: "task",
      id: 1024,
      title: "Fix API timeout",
      actorName: "Nisha",
    }),
    "A new task 1024 (Fix API timeout) has been created by Nisha."
  );

  assert.equal(
    buildWorkItemCreatedChatMessage({
      type: "ticket",
      id: 1024,
      title: "Login crash",
      actorName: "Nisha",
    }),
    "A new ticket 1024 (Login crash) has been created by Nisha."
  );

  assert.equal(
    buildTicketResolvedChatMessage({
      id: 1024,
      title: "Login crash",
      actorName: "Nisha",
    }),
    "Ticket 1024 (Login crash) has been resolved by Nisha."
  );

  assert.equal(
    buildTicketClosedChatMessage({
      id: 1024,
      title: "Login crash",
    }),
    "Ticket 1024 (Login crash) has been closed."
  );

  assert.equal(
    buildProcessingCompleteChatMessage({
      type: "ticket",
      id: 1024,
      title: "Login crash",
      completionMessage: "Verified on production after hotfix.",
    }),
    "Processing for Ticket 1024 (Login crash) is now complete. — Verified on production after hotfix."
  );

  assert.equal(
    buildProcessingCompleteChatMessage({
      type: "task",
      id: 88,
      title: "Deploy script",
    }),
    "Processing for Task 88 (Deploy script) is now complete."
  );
});

test("postActivityToChat writes a text chat message and safely ignores persistence failures", async () => {
  const origCreate = db.ChatMessage.create;
  const createdPayloads = [];
  try {
    db.ChatMessage.create = async (payload) => {
      createdPayloads.push(payload);
      return { id: 1, ...payload };
    };

    const res = await postActivityToChat({ userId: 7, message: "  Nisha has punched in at 09:30 AM.  " });
    assert.equal(res.id, 1);
    assert.equal(createdPayloads.length, 1);
    assert.equal(createdPayloads[0].userId, 7);
    assert.equal(createdPayloads[0].messageType, "text");
    assert.equal(createdPayloads[0].message, "Nisha has punched in at 09:30 AM.");

    db.ChatMessage.create = async () => {
      throw new Error("DB offline");
    };
    const fallback = await postActivityToChat({ userId: 7, message: "Should not throw" });
    assert.equal(fallback, null);
  } finally {
    db.ChatMessage.create = origCreate;
  }
});

test("attendance checkIn and checkOut automatically post punch-in and punch-out messages to Team Chat", async () => {
  const origTx = db.sequelize.transaction;
  const origChatCreate = db.ChatMessage.create;
  const origSettingFindOne = db.AttendanceSetting.findOne;
  const origPrefFindByPk = db.AttendancePreference.findByPk;
  const origPrefFindAll = db.AttendancePreference.findAll;
  const origShiftFindOne = db.AttendanceShift.findOne;
  const origHolidayFindOne = db.AttendanceHoliday.findOne;
  const origSessionFindOne = db.AttendanceSession.findOne;
  const origSessionFindAll = db.AttendanceSession.findAll;
  const origSessionCreate = db.AttendanceSession.create;
  const origRecordFindOne = db.AttendanceRecord.findOne;
  const origRecordFindByPk = db.AttendanceRecord.findByPk;
  const origRecordCreate = db.AttendanceRecord.create;
  const origUserFindByPk = db.User.findByPk;
  const origLeaveFindOne = db.LeaveRequest.findOne;
  const origNotifCreate = db.Notification.create;
  const origGeoFenceFindAll = db.GeoFenceLocation.findAll;

  const postedMessages = [];
  const sessions = [];
  let record = null;

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.ChatMessage.create = async (payload) => {
      postedMessages.push(payload);
      return { id: postedMessages.length, ...payload };
    };
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, officeIps: [], timezone: "Asia/Kolkata" }),
    });
    db.GeoFenceLocation.findAll = async () => [];
    db.AttendancePreference.findByPk = async () => ({
      get: () => ({ userId: 9, department: "Development", shiftId: null }),
    });
    db.AttendancePreference.findAll = async () => [];
    db.AttendanceShift.findOne = async () => null;
    db.AttendanceHoliday.findOne = async () => null;
    db.LeaveRequest.findOne = async () => null;
    db.Notification.create = async () => ({});
    db.User.findByPk = async () => ({ id: 9, name: "Nisha", department: "Development" });

    db.AttendanceSession.findOne = async () => sessions.find((s) => !s.checkOutAt) || null;
    db.AttendanceSession.create = async (data) => {
      const next = {
        id: sessions.length + 1,
        ...data,
        async update(payload) {
          Object.assign(this, payload);
        },
      };
      sessions.push(next);
      return next;
    };
    db.AttendanceSession.findAll = async () => sessions;
    db.AttendanceRecord.findOne = async () => record;
    db.AttendanceRecord.findByPk = async () => record;
    db.AttendanceRecord.create = async (data) => {
      record = {
        id: 1,
        ...data,
        async update(payload) {
          Object.assign(this, payload);
        },
        toJSON() {
          return { ...this };
        },
      };
      return record;
    };

    const inRes = createMockRes();
    await attendanceController.checkIn(
      {
        user: { id: 9, name: "Nisha", department: "Development" },
        body: { workMode: "WFO" },
        headers: {},
        ip: "127.0.0.1",
      },
      inRes
    );
    assert.equal(inRes.statusCode, 200);
    await flushAsync();

    assert.equal(postedMessages.length, 1);
    assert.equal(postedMessages[0].userId, 9);
    assert.match(postedMessages[0].message, /^Nisha has punched in at \d{2}:\d{2} (AM|PM)\.$/);

    const outRes = createMockRes();
    await attendanceController.checkOut(
      {
        user: { id: 9, name: "Nisha", department: "Development" },
        body: {},
        headers: {},
        ip: "127.0.0.1",
      },
      outRes
    );
    assert.equal(outRes.statusCode, 200);
    await flushAsync();

    assert.equal(postedMessages.length, 2);
    assert.equal(postedMessages[1].userId, 9);
    assert.match(postedMessages[1].message, /^Nisha has punched out at \d{2}:\d{2} (AM|PM)\.$/);
  } finally {
    db.sequelize.transaction = origTx;
    db.ChatMessage.create = origChatCreate;
    db.AttendanceSetting.findOne = origSettingFindOne;
    db.AttendancePreference.findByPk = origPrefFindByPk;
    db.AttendancePreference.findAll = origPrefFindAll;
    db.AttendanceShift.findOne = origShiftFindOne;
    db.AttendanceHoliday.findOne = origHolidayFindOne;
    db.AttendanceSession.findOne = origSessionFindOne;
    db.AttendanceSession.findAll = origSessionFindAll;
    db.AttendanceSession.create = origSessionCreate;
    db.AttendanceRecord.findOne = origRecordFindOne;
    db.AttendanceRecord.findByPk = origRecordFindByPk;
    db.AttendanceRecord.create = origRecordCreate;
    db.User.findByPk = origUserFindByPk;
    db.LeaveRequest.findOne = origLeaveFindOne;
    db.Notification.create = origNotifCreate;
    db.GeoFenceLocation.findAll = origGeoFenceFindAll;
  }
});

test("ticketWorkflowController.updateTicket emits resolved and closed + processing-complete chat alerts", async () => {
  const origTx = db.sequelize.transaction;
  const origChatCreate = db.ChatMessage.create;
  const origTicketFindOne = db.Ticket.findOne;
  const origTicketFindByPk = db.Ticket.findByPk;
  const origUserFindAll = db.User.findAll;
  const origHistoryCreate = db.TicketHistory.create;
  const origNotifyBulk = db.Notification.bulkCreate;
  const origTaskFindAll = db.Task.findAll;
  const origProjectFindAll = db.Project.findAll;

  const postedMessages = [];
  const ticketState = {
    id: 1024,
    title: "Payment webhook issue",
    description: "Timeout on webhook",
    status: "In-Progress",
    priority: "P1",
    progress: 50,
    assignedTo: 12,
    createdBy: 5,
    department: "Development",
    startDate: null,
    deadline: null,
    rootCause: null,
    resolvedBy: null,
    resolvedAt: null,
    projectId: null,
    taskId: null,
    toJSON() {
      return { ...this };
    },
    setDataValue(key, val) {
      this[key] = val;
    },
    async save() {
      return this;
    },
  };

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.ChatMessage.create = async (payload) => {
      postedMessages.push(payload);
      return { id: postedMessages.length, ...payload };
    };
    db.Ticket.findOne = async () => ticketState;
    db.Ticket.findByPk = async () => ({
      ...ticketState,
      setDataValue(key, val) {
        this[key] = val;
      },
      toJSON: () => ({ ...ticketState }),
    });
    db.User.findAll = async () => [{ id: 12, name: "Nisha", reportsToId: null }];
    db.TicketHistory.create = async () => ({});
    db.Notification.bulkCreate = async () => [];
    db.Task.findAll = async () => [];
    db.Project.findAll = async () => [];

    const resolveRes = createMockRes();
    await ticketWorkflowController.updateTicket(
      {
        validatedParams: { id: 1024 },
        validatedBody: {
          status: "Resolved",
          resolutionNote: "Increased webhook retry timeout.",
        },
        user: { id: 12, name: "Nisha", role: "TEAM_LEAD", position: "TEAM_LEAD", department: "Development" },
      },
      resolveRes
    );
    assert.equal(resolveRes.statusCode, 200);
    await flushAsync();

    assert.equal(postedMessages.length, 1);
    assert.equal(
      postedMessages[0].message,
      "Ticket 1024 (Payment webhook issue) has been resolved by Nisha."
    );

    const closeRes = createMockRes();
    await ticketWorkflowController.updateTicket(
      {
        validatedParams: { id: 1024 },
        validatedBody: {
          status: "Closed",
        },
        user: { id: 5, name: "Manager", role: "MANAGER", position: "MANAGER", department: "Development" },
      },
      closeRes
    );
    assert.equal(closeRes.statusCode, 200);
    await flushAsync();

    assert.equal(postedMessages.length, 3);
    assert.equal(postedMessages[1].message, "Ticket 1024 (Payment webhook issue) has been closed.");
    assert.equal(
      postedMessages[2].message,
      "Processing for Ticket 1024 (Payment webhook issue) is now complete. — Increased webhook retry timeout."
    );
  } finally {
    db.sequelize.transaction = origTx;
    db.ChatMessage.create = origChatCreate;
    db.Ticket.findOne = origTicketFindOne;
    db.Ticket.findByPk = origTicketFindByPk;
    db.User.findAll = origUserFindAll;
    db.TicketHistory.create = origHistoryCreate;
    db.Notification.bulkCreate = origNotifyBulk;
    db.Task.findAll = origTaskFindAll;
    db.Project.findAll = origProjectFindAll;
  }
});

test("taskController.createTask & updateStatus and ticketController.createTicket emit lifecycle chat alerts", async () => {
  const origTx = db.sequelize.transaction;
  const origChatCreate = db.ChatMessage.create;
  const origProjectFindByPk = db.Project.findByPk;
  const origUserFindAll = db.User.findAll;
  const origUserFindOne = db.User.findOne;
  const origUserFindByPk = db.User.findByPk;
  const origTaskFindByPk = db.Task.findByPk;
  const origTaskFindOne = db.Task.findOne;
  const origTaskCreate = db.Task.create;
  const origTaskHistoryCreate = db.TaskHistory.create;
  const origActivityLogCreate = db.ActivityLog.create;
  const origTicketCreate = db.Ticket.create;
  const origTicketFindByPk = db.Ticket.findByPk;
  const origTicketHistoryCreate = db.TicketHistory.create;
  const origNotifCreate = db.Notification.create;
  const origNotifBulk = db.Notification.bulkCreate;
  const origTaskCount = db.Task.count;

  const postedMessages = [];

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.ChatMessage.create = async (payload) => {
      postedMessages.push(payload);
      return { id: postedMessages.length, ...payload };
    };
    db.Notification.create = async () => ({});
    db.Notification.bulkCreate = async () => [];
    db.TaskHistory.create = async () => ({});
    db.ActivityLog.create = async () => ({});
    db.TicketHistory.create = async () => ({});

    db.Project.findByPk = async () => ({ id: 3, title: "Core App", department: "Development", createdBy: 12, status: "In-Progress" });
    db.User.findAll = async () => [
      { id: 12, name: "Nisha", department: "Development", position: "TEAM_LEAD", role: "TEAM_LEAD", reportsToId: null },
    ];
    db.User.findOne = async () => ({ id: 12, name: "Nisha", department: "Development", position: "TEAM_LEAD", role: "TEAM_LEAD", status: "ACTIVE", isActive: true });
    db.User.findByPk = async () => ({ id: 12, name: "Nisha", department: "Development" });
    db.Task.count = async () => 0;

    let currentTask = null;
    db.Task.create = async (payload) => {
      currentTask = {
        id: 205,
        ...payload,
        async update(next) {
          Object.assign(this, next);
          return this;
        },
        async save() {
          return this;
        },
        toJSON() {
          return { ...this };
        },
      };
      return currentTask;
    };
    db.Task.findByPk = async () => currentTask;
    db.Task.findOne = async () => currentTask;

    const todayIso = new Date().toISOString().slice(0, 10);
    const futureIso = new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10);

    const createTaskRes = createMockRes();
    await taskController.createTask(
      {
        body: {
          title: "Build report export",
          description: "CSV export",
          priority: "High",
          dueDate: futureIso,
          projectId: 3,
          assignedTo: 12,
        },
        user: { id: 12, name: "Nisha", role: "TEAM_LEAD", position: "TEAM_LEAD", department: "Development" },
      },
      createTaskRes
    );
    assert.equal(createTaskRes.statusCode, 201);
    await flushAsync();

    assert.equal(postedMessages.length, 1);
    assert.equal(
      postedMessages[0].message,
      "A new task 205 (Build report export) has been created by Nisha."
    );

    const completeTaskRes = createMockRes();
    await taskController.updateStatus(
      {
        params: { id: 205 },
        body: {
          status: "Completed",
          completedBy: "Nisha",
          completedAt: todayIso,
        },
        user: { id: 12, name: "Nisha", role: "TEAM_LEAD", position: "TEAM_LEAD", department: "Development" },
      },
      completeTaskRes
    );
    assert.equal(completeTaskRes.statusCode, 200);
    await flushAsync();

    assert.equal(postedMessages.length, 2);
    assert.equal(
      postedMessages[1].message,
      `Processing for Task 205 (Build report export) is now complete. — Completed by Nisha on ${todayIso}`
    );

    const createdTicket = {
      id: 309,
      title: "Printer offline",
      description: "Floor 2 printer unreachable",
      priority: "P2",
      status: "Open",
      createdBy: 12,
      assignedTo: 12,
      department: "Development",
      toJSON() {
        return { ...this };
      },
    };
    db.Ticket.create = async () => createdTicket;
    db.Ticket.findByPk = async () => createdTicket;

    const createTicketRes = createMockRes();
    await ticketController.createTicket(
      {
        validatedBody: {
          title: "Printer offline",
          description: "Floor 2 printer unreachable",
          priority: "P2",
          department: "Development",
          assignedTo: 12,
        },
        body: {},
        user: { id: 12, name: "Nisha", role: "TEAM_LEAD", position: "TEAM_LEAD", department: "Development" },
      },
      createTicketRes
    );
    assert.equal(createTicketRes.statusCode, 201);
    await flushAsync();

    assert.equal(postedMessages.length, 3);
    assert.equal(
      postedMessages[2].message,
      "A new ticket 309 (Printer offline) has been created by Nisha."
    );
  } finally {
    db.sequelize.transaction = origTx;
    db.ChatMessage.create = origChatCreate;
    db.Project.findByPk = origProjectFindByPk;
    db.User.findAll = origUserFindAll;
    db.User.findOne = origUserFindOne;
    db.User.findByPk = origUserFindByPk;
    db.Task.findByPk = origTaskFindByPk;
    db.Task.findOne = origTaskFindOne;
    db.Task.create = origTaskCreate;
    db.Task.count = origTaskCount;
    db.TaskHistory.create = origTaskHistoryCreate;
    db.ActivityLog.create = origActivityLogCreate;
    db.Ticket.create = origTicketCreate;
    db.Ticket.findByPk = origTicketFindByPk;
    db.TicketHistory.create = origTicketHistoryCreate;
    db.Notification.create = origNotifCreate;
    db.Notification.bulkCreate = origNotifBulk;
    db.Task.count = origTaskCount;
  }
});
