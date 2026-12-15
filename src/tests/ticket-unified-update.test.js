const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../models");
const workflowController = require("../controllers/ticketWorkflowController");
const ticketRoutes = require("../routes/ticketRoutes");
const { updateTicketBody } = require("../validators/schemas");

test("updateTicketBody validates combined ticket update fields", () => {
  assert.equal(
    updateTicketBody.safeParse({
      title: "Fix login button",
      description: "Aligned details",
      status: "In-Progress",
      priority: "P0",
      progress: 45,
      assignedTo: 12,
      startDate: "2026-12-15",
      deadline: "2026-12-20",
      reason: "Sprint schedule",
    }).success,
    true
  );

  assert.equal(
    updateTicketBody.safeParse({
      startDate: "2026-12-21",
      deadline: "2026-12-20",
    }).success,
    false
  );

  assert.equal(updateTicketBody.safeParse({}).success, false);
});

test("ticketRoutes mounts PUT /:id for unified ticket updates", () => {
  const hasPutRoot = ticketRoutes.stack.some(
    (layer) => layer.route && layer.route.path === "/:id" && layer.route.methods.put
  );
  assert.equal(hasPutRoot, true);
});

test("updateTicket lets any scoped user (including Intern/Employee) save all ticket details in one call", async () => {
  const origTx = db.sequelize.transaction;
  const origTicketFindOne = db.Ticket.findOne;
  const origTicketFindByPk = db.Ticket.findByPk;
  const origUserFindAll = db.User.findAll;
  const origUserFindOne = db.User.findOne;
  const origUserFindByPk = db.User.findByPk;
  const origHistoryCreate = db.TicketHistory.create;
  const origDeadlineCreate = db.DeadlineHistory.create;
  const origNotifyBulk = db.Notification.bulkCreate;
  const origTaskFindAll = db.Task.findAll;
  const origProjectFindAll = db.Project.findAll;

  const historyRows = [];
  const deadlineRows = [];

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.User.findAll = async () => [{ id: 9, name: "Intern User", reportsToId: null }];
    db.User.findOne = async () => ({
      id: 14,
      name: "Target Assignee",
      department: "Development",
      position: "EMPLOYEE",
    });
    db.User.findByPk = async () => ({ id: 5, name: "Previous User" });
    db.TicketHistory.create = async (row) => {
      historyRows.push(row);
      return row;
    };
    db.DeadlineHistory.create = async (row) => {
      deadlineRows.push(row);
      return row;
    };
    db.Notification.bulkCreate = async () => [];
    db.Task.findAll = async () => [];
    db.Project.findAll = async () => [];

    const ticketInstance = {
      id: 42,
      title: "Old Title",
      description: "Old desc",
      status: "Open",
      priority: "P2",
      progress: 0,
      assignedTo: 5,
      createdBy: 9,
      department: "Development",
      startDate: null,
      deadline: "2026-12-16",
      rootCause: null,
      resolvedAt: null,
      resolvedBy: null,
      projectId: null,
      taskId: null,
      setDataValue() {},
      async save() {
        return this;
      },
    };

    db.Ticket.findOne = async () => ticketInstance;
    db.Ticket.findByPk = async () => ticketInstance;

    const res = {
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

    await workflowController.updateTicket(
      {
        user: { id: 9, name: "Intern User", department: "Development", position: "INTERN" },
        validatedParams: { id: 42 },
        validatedBody: {
          title: "Updated Ticket Title",
          description: "Updated ticket details",
          status: "Resolved",
          resolutionNote: "Fixed alignment and verified",
          priority: "P0",
          assignedTo: 14,
          startDate: "2026-12-15",
          deadline: "2026-12-18",
          reason: "Combined save",
        },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(ticketInstance.title, "Updated Ticket Title");
    assert.equal(ticketInstance.description, "Updated ticket details");
    assert.equal(ticketInstance.status, "Resolved");
    assert.equal(ticketInstance.priority, "P0");
    assert.equal(ticketInstance.progress, 100);
    assert.equal(ticketInstance.assignedTo, 14);
    assert.equal(ticketInstance.startDate, "2026-12-15");
    assert.equal(ticketInstance.deadline, "2026-12-18");
    assert.equal(ticketInstance.rootCause, "Fixed alignment and verified");
    assert.equal(deadlineRows.length, 1);
    assert.equal(deadlineRows[0].reason, "Combined save");
    assert.ok(historyRows.some((h) => h.field === "status" && h.newValue === "Resolved"));
    assert.ok(historyRows.some((h) => h.field === "priority" && h.newValue === "P0"));
  } finally {
    db.sequelize.transaction = origTx;
    db.Ticket.findOne = origTicketFindOne;
    db.Ticket.findByPk = origTicketFindByPk;
    db.User.findAll = origUserFindAll;
    db.User.findOne = origUserFindOne;
    db.User.findByPk = origUserFindByPk;
    db.TicketHistory.create = origHistoryCreate;
    db.DeadlineHistory.create = origDeadlineCreate;
    db.Notification.bulkCreate = origNotifyBulk;
    db.Task.findAll = origTaskFindAll;
    db.Project.findAll = origProjectFindAll;
  }
});
