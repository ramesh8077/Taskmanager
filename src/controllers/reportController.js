const { Op } = require("sequelize");
const db = require("../models");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  monthRange,
  listMonthWorkingDays,
  isLateCheckIn,
} = require("../lib/attendanceHelpers");
const { loadLivePresenceMap } = require("../lib/attendanceLinkHelpers");
const { buildWorkReport, sendWorkReportEmail } = require("../lib/workReportEmails");

const { Task, Ticket, User, AttendanceSetting, AttendanceRecord, AttendanceHoliday, NotificationLog } = db;

async function getWorkspaceReport(req, res) {
  try {
    const [taskTotal, ticketTotal, memberTotal, activeMembers, taskGroups, ticketGroups] = await Promise.all([
      Task.count(),
      Ticket.count(),
      User.count(),
      User.count({ where: { status: "ACTIVE", isActive: true } }),
      Task.findAll({
        attributes: ["department", "status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
        group: ["department", "status"],
        raw: true,
      }),
      Ticket.findAll({
        attributes: ["department", "status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
        group: ["department", "status"],
        raw: true,
      }),
    ]);

    const completedTasks = taskGroups
      .filter((row) => ["Completed", "DONE"].includes(row.status))
      .reduce((total, row) => total + Number(row.count), 0);
    const resolvedTickets = ticketGroups
      .filter((row) => ["Resolved", "Closed", "DONE"].includes(row.status))
      .reduce((total, row) => total + Number(row.count), 0);

    const departments = new Map();
    const ensureDept = (deptName) => {
      const key = deptName || "Unassigned";
      if (!departments.has(key)) {
        departments.set(key, {
          department: key,
          tasks: 0,
          completedTasks: 0,
          tickets: 0,
          resolvedTickets: 0,
          activeMembers: 0,
          presentToday: 0,
          onLeaveToday: 0,
          attendanceRate: 0,
          onTimeRate: 0,
          lateDays: 0,
          leaveDays: 0,
        });
      }
      return departments.get(key);
    };

    for (const row of [...taskGroups.map((item) => ({ ...item, type: "tasks" })), ...ticketGroups.map((item) => ({ ...item, type: "tickets" }))]) {
      const summary = ensureDept(row.department);
      const count = Number(row.count);
      if (row.type === "tasks") {
        summary.tasks += count;
        if (["Completed", "DONE"].includes(row.status)) summary.completedTasks += count;
      } else {
        summary.tickets += count;
        if (["Resolved", "Closed", "DONE"].includes(row.status)) summary.resolvedTickets += count;
      }
    }

    // Enrich with Attendance summary per department (no monthly working hours).
    let attendanceSummary = {
      month: new Date().toISOString().slice(0, 7),
      attendanceRate: 0,
      onTimeRate: 0,
      presentToday: 0,
      onLeaveToday: 0,
      lateDays: 0,
      leaveDays: 0,
    };

    try {
      const settingRow = await AttendanceSetting.findOne({ order: [["id", "ASC"]], raw: true });
      const settings = settingRow || { ...DEFAULT_SETTINGS };
      const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
      const todayDate = formatDateInTimezone(new Date(), tz);
      const month = req.query?.month && /^\d{4}-\d{2}$/.test(req.query.month)
        ? req.query.month
        : todayDate.slice(0, 7);
      const { startDate, endDate } = monthRange(month);

      const activeUsers = await User.findAll({
        where: { status: "ACTIVE", isActive: true },
        attributes: ["id", "department"],
        raw: true,
      });

      const activeIds = activeUsers.map((u) => Number(u.id));
      const [monthRecords, holidays, presenceMap] = await Promise.all([
        activeIds.length
          ? AttendanceRecord.findAll({
              where: {
                userId: { [Op.in]: activeIds },
                attendanceDate: { [Op.between]: [startDate, endDate] },
              },
              attributes: ["userId", "attendanceDate", "status", "firstCheckInAt"],
              raw: true,
            })
          : [],
        AttendanceHoliday.findAll({
          where: {
            holidayDate: { [Op.between]: [startDate, endDate] },
            isOptional: false,
          },
          attributes: ["holidayDate"],
          raw: true,
        }),
        loadLivePresenceMap(activeIds, settings),
      ]);

      const holidaySet = new Set(holidays.map((h) => String(h.holidayDate)));
      const eligibleDays = listMonthWorkingDays(
        month,
        settings.workingDays,
        todayDate,
        holidaySet,
        settings.secondFourthSaturdayOff !== false
      );
      const eligibleSet = new Set(eligibleDays);
      const userDeptMap = new Map(activeUsers.map((u) => [Number(u.id), u.department || "Unassigned"]));

      const deptCounters = new Map();
      for (const u of activeUsers) {
        const deptName = u.department || "Unassigned";
        const deptEntry = ensureDept(deptName);
        deptEntry.activeMembers += 1;

        const todayPresence = presenceMap.get(Number(u.id));
        if (todayPresence?.isCheckedIn || todayPresence?.status === "PRESENT" || todayPresence?.status === "LATE") {
          deptEntry.presentToday += 1;
          attendanceSummary.presentToday += 1;
        } else if (todayPresence?.status === "LEAVE") {
          deptEntry.onLeaveToday += 1;
          attendanceSummary.onLeaveToday += 1;
        }

        if (!deptCounters.has(deptName)) {
          deptCounters.set(deptName, { attended: 0, eligibleTotal: 0, onTime: 0, withCheckIn: 0, late: 0, leave: 0 });
        }
        deptCounters.get(deptName).eligibleTotal += eligibleDays.length;
      }

      let totalAttended = 0;
      let totalEligible = activeUsers.length * eligibleDays.length;
      let totalOnTime = 0;
      let totalWithCheckIn = 0;

      for (const rec of monthRecords) {
        const deptName = userDeptMap.get(Number(rec.userId));
        if (!deptName || !deptCounters.has(deptName)) continue;
        const dc = deptCounters.get(deptName);

        if (eligibleSet.has(String(rec.attendanceDate)) && ["PRESENT", "LATE", "HALF_DAY"].includes(rec.status)) {
          dc.attended += 1;
          totalAttended += 1;
        }
        if (rec.status === "LATE") {
          dc.late += 1;
          attendanceSummary.lateDays += 1;
        }
        if (rec.status === "LEAVE") {
          dc.leave += 1;
          attendanceSummary.leaveDays += 1;
        }
        if (rec.firstCheckInAt && rec.status !== "LEAVE" && rec.status !== "ABSENT") {
          dc.withCheckIn += 1;
          totalWithCheckIn += 1;
          if (!isLateCheckIn(rec.firstCheckInAt, settings)) {
            dc.onTime += 1;
            totalOnTime += 1;
          }
        }
      }

      for (const [deptName, dc] of deptCounters.entries()) {
        const entry = ensureDept(deptName);
        entry.attendanceRate = dc.eligibleTotal ? Math.round((dc.attended / dc.eligibleTotal) * 100) : 0;
        entry.onTimeRate = dc.withCheckIn ? Math.round((dc.onTime / dc.withCheckIn) * 100) : 0;
        entry.lateDays = dc.late;
        entry.leaveDays = dc.leave;
      }

      attendanceSummary = {
        ...attendanceSummary,
        month,
        attendanceRate: totalEligible ? Math.round((totalAttended / totalEligible) * 100) : 0,
        onTimeRate: totalWithCheckIn ? Math.round((totalOnTime / totalWithCheckIn) * 100) : 0,
      };
    } catch {
      // Keep base report working if attendance tables are unavailable in tests.
    }

    return res.status(200).json({
      success: true,
      message: "Workspace report fetched successfully.",
      data: {
        summary: {
          tasks: taskTotal,
          openTasks: Math.max(0, taskTotal - completedTasks),
          completedTasks,
          tickets: ticketTotal,
          openTickets: Math.max(0, ticketTotal - resolvedTickets),
          resolvedTickets,
          members: memberTotal,
          activeMembers,
          attendance: attendanceSummary,
        },
        departments: [...departments.values()].sort((a, b) => a.department.localeCompare(b.department)),
      },
    });
  } catch (error) {
    console.error("Get Workspace Report Error:", error);
    return res.status(500).json({ success: false, message: "Unable to load workspace reports." });
  }
}

async function previewWorkReportEmail(req, res) {
  try {
    const type = String(req.query?.type || "todo").toLowerCase();
    if (!["todo", "eod", "monthly"].includes(type)) {
      return res.status(400).json({ success: false, message: "Report type must be todo, eod, or monthly." });
    }
    const targetDate = req.query?.date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date))
      ? String(req.query.date)
      : null;
    const month = req.query?.month && /^\d{4}-\d{2}$/.test(String(req.query.month))
      ? String(req.query.month)
      : null;

    const report = await buildWorkReport({ type, targetDate, month });
    return res.status(200).json({ success: true, data: report });
  } catch (error) {
    console.error("Preview Work Report Email Error:", error);
    return res.status(500).json({ success: false, message: "Unable to preview work report email." });
  }
}

async function sendWorkReportEmailNow(req, res) {
  try {
    const type = String(req.body?.type || "todo").toLowerCase();
    if (!["todo", "eod", "monthly"].includes(type)) {
      return res.status(400).json({ success: false, message: "Report type must be todo, eod, or monthly." });
    }
    const targetDate = req.body?.date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.date))
      ? String(req.body.date)
      : null;
    const month = req.body?.month && /^\d{4}-\d{2}$/.test(String(req.body.month))
      ? String(req.body.month)
      : null;
    const recipientOverride = req.body?.to ? String(req.body.to).trim() : null;
    const force = req.body?.force !== false;

    const result = await sendWorkReportEmail({
      type,
      targetDate,
      month,
      recipientOverride,
      force,
    });
    return res.status(200).json({
      success: true,
      message: `Work report (${type}) processed (${result.sentCount || 0} dispatched).`,
      data: result,
    });
  } catch (error) {
    console.error("Send Work Report Email Error:", error);
    return res.status(500).json({ success: false, message: "Unable to send work report email." });
  }
}

async function getWorkReportEmailLogs(req, res) {
  try {
    const rawPage = Number(req.query?.page || 1);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.trunc(rawPage) : 1;
    const rawPageSize = Number(req.query?.pageSize || req.query?.limit || 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, Math.trunc(rawPageSize))) : 10;
    const offset = (page - 1) * pageSize;
    const statusFilter = String(req.query?.status || "").trim().toUpperCase();
    const validStatuses = new Set(["SENT", "FAILED", "SIMULATED", "SKIPPED"]);

    const where = { channel: "EMAIL" };
    if (validStatuses.has(statusFilter)) {
      where.status = statusFilter;
    }

    const [result, statusRows] = await Promise.all([
      NotificationLog.findAndCountAll({
        where,
        order: [["id", "DESC"]],
        limit: pageSize,
        offset,
        attributes: ["id", "userId", "eventType", "recipient", "subject", "message", "status", "errorMessage", "metadata", "createdAt"],
        raw: true,
      }),
      NotificationLog.findAll({
        where: { channel: "EMAIL" },
        attributes: ["status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
        group: ["status"],
        raw: true,
      }),
    ]);

    const counts = { SENT: 0, FAILED: 0, SIMULATED: 0, SKIPPED: 0 };
    for (const row of statusRows) {
      if (row.status in counts) counts[row.status] = Number(row.count) || 0;
    }

    const total = Number(result.count) || 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    return res.status(200).json({
      success: true,
      data: {
        counts,
        total,
        page,
        pageSize,
        totalPages,
        logs: result.rows,
      },
    });
  } catch (error) {
    console.error("Get Work Report Email Logs Error:", error);
    return res.status(500).json({ success: false, message: "Unable to load email delivery logs." });
  }
}

async function getMyReport(req, res) {
  try {
    const userId = Number(req.user?.id);
    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized." });
    }

    const rawType = String(req.query?.type || "todo").trim().toLowerCase();
    const type = ["todo", "eod", "monthly"].includes(rawType) ? rawType : "todo";
    const targetDate = req.query?.date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date))
      ? String(req.query.date)
      : null;
    const month = req.query?.month && /^\d{4}-\d{2}$/.test(String(req.query.month))
      ? String(req.query.month)
      : null;

    const [taskGroups, ticketGroups, report] = await Promise.all([
      Task.findAll({
        where: { assignedTo: userId },
        attributes: ["status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
        group: ["status"],
        raw: true,
      }),
      Ticket.findAll({
        where: { assignedTo: userId },
        attributes: ["status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
        group: ["status"],
        raw: true,
      }),
      buildWorkReport({
        type,
        targetDate,
        month,
        userId,
        userName: req.user?.name || null,
      }),
    ]);

    let totalTasks = 0;
    let completedTasks = 0;
    for (const row of taskGroups) {
      const count = Number(row.count) || 0;
      totalTasks += count;
      if (["Completed", "DONE"].includes(row.status)) completedTasks += count;
    }

    let totalTickets = 0;
    let resolvedTickets = 0;
    for (const row of ticketGroups) {
      const count = Number(row.count) || 0;
      totalTickets += count;
      if (["Resolved", "Closed", "DONE"].includes(row.status)) resolvedTickets += count;
    }

    return res.status(200).json({
      success: true,
      data: {
        summary: {
          tasks: totalTasks,
          openTasks: Math.max(0, totalTasks - completedTasks),
          completedTasks,
          tickets: totalTickets,
          openTickets: Math.max(0, totalTickets - resolvedTickets),
          resolvedTickets,
        },
        report,
      },
    });
  } catch (error) {
    console.error("Get My Report Error:", error);
    return res.status(500).json({ success: false, message: "Unable to load your report." });
  }
}

async function getMyEmailLogs(req, res) {
  try {
    const userId = Number(req.user?.id);
    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized." });
    }

    const rawPage = Number(req.query?.page || 1);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.trunc(rawPage) : 1;
    const rawPageSize = Number(req.query?.pageSize || 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, Math.trunc(rawPageSize))) : 10;
    const offset = (page - 1) * pageSize;
    const statusFilter = String(req.query?.status || "").trim().toUpperCase();
    const validStatuses = new Set(["SENT", "FAILED", "SIMULATED", "SKIPPED"]);

    const where = { channel: "EMAIL", userId };
    if (validStatuses.has(statusFilter)) {
      where.status = statusFilter;
    }

    const [result, statusRows] = await Promise.all([
      NotificationLog.findAndCountAll({
        where,
        order: [["id", "DESC"]],
        limit: pageSize,
        offset,
        attributes: ["id", "userId", "eventType", "recipient", "subject", "message", "status", "errorMessage", "metadata", "createdAt"],
        raw: true,
      }),
      NotificationLog.findAll({
        where: { channel: "EMAIL", userId },
        attributes: ["status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
        group: ["status"],
        raw: true,
      }),
    ]);

    const counts = { SENT: 0, FAILED: 0, SIMULATED: 0, SKIPPED: 0 };
    for (const row of statusRows) {
      if (row.status in counts) counts[row.status] = Number(row.count) || 0;
    }

    const total = Number(result.count) || 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    return res.status(200).json({
      success: true,
      data: {
        counts,
        total,
        page,
        pageSize,
        totalPages,
        logs: result.rows,
      },
    });
  } catch (error) {
    console.error("Get My Email Logs Error:", error);
    return res.status(500).json({ success: false, message: "Unable to load your email logs." });
  }
}

module.exports = {
  getWorkspaceReport,
  previewWorkReportEmail,
  sendWorkReportEmailNow,
  getWorkReportEmailLogs,
  getMyReport,
  getMyEmailLogs,
};
