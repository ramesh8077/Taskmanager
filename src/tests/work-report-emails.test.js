const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../models");
const { DEFAULT_SETTINGS } = require("../lib/attendanceHelpers");
const {
  buildTodoReport,
  buildEodReport,
  buildMonthlyReport,
  sendWorkReportEmail,
  runScheduledWorkReports,
  previousMonthString,
} = require("../lib/workReportEmails");
const reportController = require("../controllers/reportController");

function sampleDataset() {
  const users = [
    { id: 1, name: "Nisha", department: "Development", position: "TEAM_LEAD" },
    { id: 2, name: "Ramesh", department: "Operations", position: "MANAGER" },
  ];
  const tasks = [
    {
      id: 101,
      title: "Fix <auth> & token bug",
      status: "In-Progress",
      priority: "Urgent",
      progress: 60,
      department: "Development",
      assignedTo: 1,
      dueDate: "2026-12-10",
      completedBy: null,
      completedAt: null,
      createdAt: "2026-12-08T05:00:00.000Z",
      updatedAt: "2026-12-15T06:00:00.000Z",
    },
    {
      id: 102,
      title: "Prepare invoice export",
      status: "Pending",
      priority: "High",
      progress: 10,
      department: "Development",
      assignedTo: 1,
      dueDate: "2026-12-15",
      completedBy: null,
      completedAt: null,
      createdAt: "2026-12-15T04:00:00.000Z",
      updatedAt: "2026-12-15T04:00:00.000Z",
    },
    {
      id: 103,
      title: "Ship automated reports",
      status: "Completed",
      priority: "Medium",
      progress: 100,
      department: "Development",
      assignedTo: 1,
      dueDate: "2026-12-15",
      completedBy: "Nisha",
      completedAt: "2026-12-15",
      createdAt: "2026-12-14T05:00:00.000Z",
      updatedAt: "2026-12-15T10:00:00.000Z",
    },
  ];
  const tickets = [
    {
      id: 501,
      ticketId: "TKT-AAA111",
      title: "Webhook timeout",
      status: "Open",
      priority: "P0",
      progress: 25,
      department: "Operations",
      assignedTo: 2,
      resolvedBy: null,
      rootCause: null,
      deadline: "2026-12-15",
      resolvedAt: null,
      createdAt: "2026-12-15T03:00:00.000Z",
      updatedAt: "2026-12-15T05:00:00.000Z",
    },
    {
      id: 502,
      ticketId: "TKT-BBB222",
      title: "VPN reset resolved",
      status: "Resolved",
      priority: "P1",
      progress: 100,
      department: "Operations",
      assignedTo: 2,
      resolvedBy: 1,
      rootCause: "Refreshed cert",
      deadline: "2026-12-15",
      resolvedAt: "2026-12-15T09:00:00.000Z",
      createdAt: "2026-12-14T09:00:00.000Z",
      updatedAt: "2026-12-15T09:00:00.000Z",
    },
  ];
  return { users, tasks, tickets };
}

test("buildTodoReport, buildEodReport, and buildMonthlyReport build clean HTML and accurate counts", async () => {
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origUserFindAll = db.User.findAll;
  const origRecordFindAll = db.AttendanceRecord.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origHolidayFindAll = db.AttendanceHoliday.findAll;

  const { users, tasks, tickets } = sampleDataset();

  try {
    db.Task.findAll = async () => tasks;
    db.Ticket.findAll = async () => tickets;
    db.User.findAll = async () => users;
    db.AttendanceRecord.findAll = async () => [];
    db.LeaveRequest.findAll = async () => [];
    db.AttendanceHoliday.findAll = async () => [];

    const todo = await buildTodoReport({
      targetDate: "2026-12-15",
      settings: { ...DEFAULT_SETTINGS },
    });
    assert.equal(todo.type, "todo");
    assert.equal(todo.stats.openTasks, 2);
    assert.equal(todo.stats.openTickets, 1);
    assert.equal(todo.stats.dueToday, 2);
    assert.equal(todo.stats.overdue, 1);
    assert.ok(todo.html.includes("MORNING TO-DO REPORT"));
    assert.ok(todo.html.includes("Fix &lt;auth&gt; &amp; token bug"));
    assert.ok(!todo.html.includes("Fix <auth> & token bug"));
    assert.ok(todo.html.includes("TKT-AAA111"));

    const eod = await buildEodReport({
      targetDate: "2026-12-15",
      settings: { ...DEFAULT_SETTINGS },
    });
    assert.equal(eod.type, "eod");
    assert.equal(eod.stats.tasksDoneToday, 1);
    assert.equal(eod.stats.ticketsResolvedToday, 1);
    assert.equal(eod.stats.createdToday, 2);
    assert.equal(eod.stats.carryForwardOverdue, 3);
    assert.ok(eod.html.includes("DAY-END (EOD) REPORT"));
    assert.ok(eod.html.includes("Completed by Nisha"));
    assert.ok(eod.html.includes("Refreshed cert"));

    const monthly = await buildMonthlyReport({
      month: "2026-12",
      settings: { ...DEFAULT_SETTINGS },
    });
    assert.equal(monthly.type, "monthly");
    assert.equal(monthly.periodKey, "2026-12");
    assert.equal(monthly.stats.tasksCreated, 3);
    assert.equal(monthly.stats.tasksDone, 1);
    assert.equal(monthly.stats.ticketsCreated, 2);
    assert.equal(monthly.stats.ticketsDone, 1);
    assert.equal(monthly.stats.openCarryOver, 3);
    assert.ok(monthly.html.includes("MONTHLY WORK REPORT"));
    assert.ok(monthly.html.includes("December 2026"));

    assert.equal(previousMonthString("2026-01-01"), "2025-12");
    assert.equal(previousMonthString("2026-12-01"), "2026-11");
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.User.findAll = origUserFindAll;
    db.AttendanceRecord.findAll = origRecordFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.AttendanceHoliday.findAll = origHolidayFindAll;
  }
});

test("runScheduledWorkReports triggers To-Do, EOD, and Monthly on schedule and deduplicates via NotificationLog", async () => {
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origUserFindAll = db.User.findAll;
  const origSettingFindOne = db.AttendanceSetting.findOne;
  const origHolidayFindAll = db.AttendanceHoliday.findAll;
  const origRecordFindAll = db.AttendanceRecord.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origLogFindOne = db.NotificationLog.findOne;
  const origLogCreate = db.NotificationLog.create;
  const origEmailEnv = {
    WORK_REPORT_EMAIL: process.env.WORK_REPORT_EMAIL,
    WORK_REPORT_ENABLED: process.env.WORK_REPORT_ENABLED,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    EMAIL_WEBHOOK_URL: process.env.EMAIL_WEBHOOK_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
  };

  const sentLogs = [];
  const { users, tasks, tickets } = sampleDataset();

  try {
    db.Task.findAll = async () => tasks;
    db.Ticket.findAll = async () => tickets;
    db.User.findAll = async () => users;
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, timezone: "Asia/Kolkata" }),
    });
    db.AttendanceHoliday.findAll = async () => [];
    db.AttendanceRecord.findAll = async () => [];
    db.LeaveRequest.findAll = async () => [];

    db.NotificationLog.findOne = async ({ where }) => {
      const hit = sentLogs.find(
        (row) => row.eventType === where.eventType && row.dedupeKey === where.dedupeKey
      );
      return hit ? { id: 1 } : null;
    };
    db.NotificationLog.create = async (payload) => {
      sentLogs.push(payload);
      return { id: sentLogs.length, ...payload };
    };

    process.env.WORK_REPORT_ENABLED = "true";
    process.env.WORK_REPORT_EMAIL = "kanika@flipproservices.com";
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.EMAIL_WEBHOOK_URL;
    delete process.env.RESEND_API_KEY;

    // 2026-12-01 (Tuesday) at 18:15 IST = 12:45 UTC -> should trigger todo, eod, AND monthly (for 2026-11)
    const run1 = await runScheduledWorkReports({ now: new Date("2026-12-01T12:45:00.000Z") });
    assert.equal(run1.skipped, false);
    assert.equal(run1.results.length, 3);
    assert.deepEqual(
      sentLogs.map((l) => l.eventType),
      ["work_report_todo", "work_report_eod", "work_report_monthly"]
    );
    assert.equal(sentLogs[2].dedupeKey, "work-report:monthly:2026-11:kanika@flipproservices.com");

    // Re-running on same timestamp must NOT create duplicate sends
    const run2 = await runScheduledWorkReports({ now: new Date("2026-12-01T12:45:00.000Z") });
    assert.equal(sentLogs.length, 3);
    assert.ok(run2.results.every((r) => r.deliveries[0].status === "ALREADY_SENT"));

    // Explicit preview endpoint validation
    const badRes = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await reportController.previewWorkReportEmail({ query: { type: "invalid" } }, badRes);
    assert.equal(badRes.statusCode, 400);

    const okRes = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await reportController.previewWorkReportEmail({ query: { type: "todo", date: "2026-12-15" } }, okRes);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.data.type, "todo");

    // Verify sendWorkReportEmail respects recipientOverride
    const manualRes = await sendWorkReportEmail({
      type: "eod",
      targetDate: "2026-12-15",
      recipientOverride: "kanika@flipproservices.com",
      force: true,
    });
    assert.equal(manualRes.sentCount, 1);
    assert.equal(sentLogs.length, 4);
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.User.findAll = origUserFindAll;
    db.AttendanceSetting.findOne = origSettingFindOne;
    db.AttendanceHoliday.findAll = origHolidayFindAll;
    db.AttendanceRecord.findAll = origRecordFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.NotificationLog.findOne = origLogFindOne;
    db.NotificationLog.create = origLogCreate;
    for (const [k, v] of Object.entries(origEmailEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("eod cron slot sends the day-end report even when the clock is still before 18:00 IST", async () => {
  const origUserFindAll = db.User.findAll;
  const origSettingFindOne = db.AttendanceSetting.findOne;
  const origHolidayFindAll = db.AttendanceHoliday.findAll;
  const origLogFindOne = db.NotificationLog.findOne;
  const origLogCreate = db.NotificationLog.create;
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origRecordFindAll = db.AttendanceRecord.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origEmail = process.env.WORK_REPORT_EMAIL;
  const sent = [];

  try {
    process.env.WORK_REPORT_EMAIL = "kanika@flipproservices.com";
    db.Task.findAll = async () => [];
    db.Ticket.findAll = async () => [];
    db.AttendanceRecord.findAll = async () => [];
    db.LeaveRequest.findAll = async () => [];
    db.User.findAll = async () => [];
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, timezone: "Asia/Kolkata" }),
    });
    db.AttendanceHoliday.findAll = async () => [];
    db.NotificationLog.findOne = async () => null;
    db.NotificationLog.create = async (payload) => {
      sent.push(payload);
      return payload;
    };

    // 17:45 IST = 12:15 UTC. Time gate alone skips EOD; the eod cron slot must still send it.
    const slotted = await runScheduledWorkReports({
      now: new Date("2026-12-15T12:15:00.000Z"),
      slot: "eod",
    });
    assert.ok(slotted.results.some((result) => result.type === "eod"));

    sent.length = 0;
    const timed = await runScheduledWorkReports({ now: new Date("2026-12-15T12:15:00.000Z") });
    assert.equal(timed.results.some((result) => result.type === "eod"), false);
    assert.ok(timed.results.some((result) => result.type === "todo"));
  } finally {
    db.User.findAll = origUserFindAll;
    db.AttendanceSetting.findOne = origSettingFindOne;
    db.AttendanceHoliday.findAll = origHolidayFindAll;
    db.NotificationLog.findOne = origLogFindOne;
    db.NotificationLog.create = origLogCreate;
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.AttendanceRecord.findAll = origRecordFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
    if (origEmail === undefined) delete process.env.WORK_REPORT_EMAIL;
    else process.env.WORK_REPORT_EMAIL = origEmail;
  }
});

test("sendWorkReportEmail sends full report to WORK_REPORT_EMAIL and personalized reports to SUB_MANAGER/TEAM_LEAD/EMPLOYEE/INTERN", async () => {
  const { tasks, tickets } = sampleDataset();
  const roleUsers = [
    { id: 1, name: "Nisha", email: "nisha@flipproservices.com", department: "Development", position: "TEAM_LEAD" },
    { id: 2, name: "Ramesh", email: "ramesh@flipproservices.com", department: "Operations", position: "SUB_MANAGER" },
    { id: 3, name: "Aman", email: "aman@flipproservices.com", department: "Development", position: "INTERN" },
  ];
  const sentLogs = [];

  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origUserFindAll = db.User.findAll;
  const origSettingFindOne = db.AttendanceSetting.findOne;
  const origLogFindOne = db.NotificationLog.findOne;
  const origLogCreate = db.NotificationLog.create;

  const origWorkReportEmail = process.env.WORK_REPORT_EMAIL;
  const origSmtpUser = process.env.SMTP_USER;
  const origSmtpPass = process.env.SMTP_PASS;
  const origSmtpAccounts = process.env.SMTP_ACCOUNTS_JSON;

  try {
    process.env.WORK_REPORT_EMAIL = "kanika@flipproservices.com";
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.SMTP_ACCOUNTS_JSON;

    db.Task.findAll = async () => tasks;
    db.Ticket.findAll = async () => tickets;
    db.User.findAll = async (opts) => {
      if (opts?.where?.position) return roleUsers;
      return roleUsers;
    };
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, timezone: "Asia/Kolkata" }),
    });
    db.NotificationLog.findOne = async () => null;
    db.NotificationLog.create = async (payload) => {
      sentLogs.push(payload);
      return payload;
    };

    const res = await sendWorkReportEmail({ type: "todo", targetDate: "2026-12-15", force: true });
    assert.equal(res.sentCount, 4);
    assert.ok(sentLogs.every((l) => l.recipient === "kanika@flipproservices.com"));

    const nishaLog = sentLogs.find((l) => l.userId === 1);
    assert.ok(nishaLog);
    assert.ok(nishaLog.subject.includes("[TaskManager · Nisha]"));
    assert.ok(nishaLog.message.includes("TASK-101"));
    assert.ok(!nishaLog.message.includes("TKT-AAA111"));

    const rameshLog = sentLogs.find((l) => l.userId === 2);
    assert.ok(rameshLog);
    assert.ok(rameshLog.subject.includes("[TaskManager · Ramesh]"));
    assert.ok(rameshLog.message.includes("TKT-AAA111"));
    assert.ok(!rameshLog.message.includes("TASK-101"));
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.User.findAll = origUserFindAll;
    db.AttendanceSetting.findOne = origSettingFindOne;
    db.NotificationLog.findOne = origLogFindOne;
    db.NotificationLog.create = origLogCreate;

    if (origWorkReportEmail === undefined) delete process.env.WORK_REPORT_EMAIL;
    else process.env.WORK_REPORT_EMAIL = origWorkReportEmail;
    if (origSmtpUser === undefined) delete process.env.SMTP_USER;
    else process.env.SMTP_USER = origSmtpUser;
    if (origSmtpPass === undefined) delete process.env.SMTP_PASS;
    else process.env.SMTP_PASS = origSmtpPass;
    if (origSmtpAccounts === undefined) delete process.env.SMTP_ACCOUNTS_JSON;
    else process.env.SMTP_ACCOUNTS_JSON = origSmtpAccounts;
  }
});

test("resolveSmtpCredentials and resolveFromAddress use per-user SMTP_ACCOUNTS_JSON when configured", () => {
  const { resolveSmtpCredentials, resolveFromAddress } = require("../lib/notificationDispatcher");
  const origAccounts = process.env.SMTP_ACCOUNTS_JSON;
  const origUser = process.env.SMTP_USER;
  const origPass = process.env.SMTP_PASS;

  try {
    process.env.SMTP_USER = "kanika@flipproservices.com";
    process.env.SMTP_PASS = "kanika-pass";
    process.env.SMTP_ACCOUNTS_JSON = JSON.stringify({
      "nisha@flipproservices.com": "nisha-pass",
      "vishal@flipproservices.com": "vishal-pass",
    });

    const nishaCreds = resolveSmtpCredentials("Nisha (TEAM_LEAD) <nisha@flipproservices.com>");
    assert.deepEqual(nishaCreds, { user: "nisha@flipproservices.com", pass: "nisha-pass" });
    assert.equal(
      resolveFromAddress("Nisha (TEAM_LEAD) <nisha@flipproservices.com>", nishaCreds.user),
      "Nisha (TEAM_LEAD) <nisha@flipproservices.com>"
    );

    const unknownCreds = resolveSmtpCredentials("Other <other@flipproservices.com>");
    assert.deepEqual(unknownCreds, { user: "kanika@flipproservices.com", pass: "kanika-pass" });
    assert.equal(
      resolveFromAddress("Other <other@flipproservices.com>", unknownCreds.user),
      '"Other" <kanika@flipproservices.com>'
    );
  } finally {
    if (origAccounts === undefined) delete process.env.SMTP_ACCOUNTS_JSON;
    else process.env.SMTP_ACCOUNTS_JSON = origAccounts;
    if (origUser === undefined) delete process.env.SMTP_USER;
    else process.env.SMTP_USER = origUser;
    if (origPass === undefined) delete process.env.SMTP_PASS;
    else process.env.SMTP_PASS = origPass;
  }
});
