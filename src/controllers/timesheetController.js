const { Op } = require("sequelize");
const db = require("../models");
const { can } = require("../lib/rbac");
const { isManager } = require("../lib/permissions");
const { visibleUserIds } = require("../lib/queryFilters");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  monthRange,
  escapeCsvCell,
  resolveApprovalRecipients,
} = require("../lib/attendanceHelpers");
const { dispatchMultiChannelAlert } = require("../lib/notificationDispatcher");

const {
  User,
  Project,
  Task,
  AttendanceRecord,
  AttendanceSetting,
  AttendancePreference,
  TimesheetEntry,
} = db;

async function loadSettings(transaction) {
  const row = await AttendanceSetting.findOne({ order: [["id", "ASC"]], transaction });
  return row ? row.get({ plain: true }) : { ...DEFAULT_SETTINGS };
}

async function listTimesheets(req, res) {
  try {
    const settings = await loadSettings();
    const todayStr = formatDateInTimezone(new Date(), settings.timezone);
    const { month, date, scope = "own", userId, projectId, status = "ALL" } = req.validatedQuery || {};
    const targetMonth = month || (date ? date.slice(0, 7) : todayStr.slice(0, 7));

    if (scope === "all" && !can(req.user, "timesheet:view:any")) {
      return res.status(403).json({ success: false, message: "You do not have permission to view workspace timesheets." });
    }
    if (scope === "team" && !can(req.user, "timesheet:view:team") && !can(req.user, "timesheet:view:any")) {
      return res.status(403).json({ success: false, message: "You do not have permission to view team timesheets." });
    }

    const where = {};
    if (date) {
      where.workDate = date;
    } else {
      const { startDate, endDate } = monthRange(targetMonth);
      where.workDate = { [Op.between]: [startDate, endDate] };
    }
    if (projectId) where.projectId = projectId;
    if (status && status !== "ALL") where.status = status;

    if (scope === "own") {
      where.userId = req.user.id;
    } else if (scope === "team") {
      const visible = await visibleUserIds(User, req.user, { includeSelf: true });
      if (userId) {
        if (!visible.includes(Number(userId))) {
          return res.status(403).json({ success: false, message: "Requested member is outside your team scope." });
        }
        where.userId = Number(userId);
      } else {
        where.userId = { [Op.in]: visible };
      }
    } else if (userId) {
      where.userId = Number(userId);
    }

    const entries = await TimesheetEntry.findAll({
      where,
      include: [
        { model: User, as: "user", attributes: ["id", "name", "department", "position", "employeeId"] },
        { model: User, as: "reviewer", attributes: ["id", "name"] },
        { model: Project, as: "project", attributes: ["id", "title", "clientName", "defaultHourlyRate", "isBillable"] },
        { model: Task, as: "task", attributes: ["id", "title", "status"] },
      ],
      order: [["workDate", "DESC"], ["createdAt", "DESC"]],
      limit: 300,
    });

    // Attendance vs Timesheet daily reconciliation for own scope (or requested user)
    const reconciliationUserId = scope === "own" ? req.user.id : userId ? Number(userId) : req.user.id;
    const { startDate, endDate } = monthRange(targetMonth);
    const [attendanceRows, userEntries] = await Promise.all([
      AttendanceRecord.findAll({
        where: {
          userId: reconciliationUserId,
          attendanceDate: { [Op.between]: [startDate, endDate] },
        },
        attributes: ["attendanceDate", "totalMinutes", "status"],
        raw: true,
      }),
      TimesheetEntry.findAll({
        where: {
          userId: reconciliationUserId,
          workDate: { [Op.between]: [startDate, endDate] },
        },
        attributes: ["workDate", "minutes", "isBillable", "billableAmount"],
        raw: true,
      }),
    ]);

    const mappedByDate = new Map();
    for (const row of userEntries) {
      const cur = mappedByDate.get(row.workDate) || { loggedMinutes: 0, billableMinutes: 0 };
      cur.loggedMinutes += Number(row.minutes || 0);
      if (row.isBillable) cur.billableMinutes += Number(row.minutes || 0);
      mappedByDate.set(row.workDate, cur);
    }

    const reconciliation = attendanceRows.map((a) => {
      const mapped = mappedByDate.get(a.attendanceDate) || { loggedMinutes: 0, billableMinutes: 0 };
      const attendanceHours = Number((Number(a.totalMinutes || 0) / 60).toFixed(2));
      const mappedHours = Number((mapped.loggedMinutes / 60).toFixed(2));
      return {
        date: a.attendanceDate,
        attendanceHours,
        mappedHours,
        unmappedHours: Math.max(0, Number((attendanceHours - mappedHours).toFixed(2))),
      };
    });

    return res.status(200).json({
      success: true,
      data: { month: targetMonth, entries, reconciliation },
    });
  } catch (error) {
    console.error("List timesheets error:", error);
    return res.status(500).json({ success: false, message: "Unable to load timesheets." });
  }
}

async function createTimesheetEntry(req, res) {
  try {
    const { workDate, projectId, taskId, clientName, workDescription, hours, isBillable, hourlyRate, status } = req.body;

    const outcome = await db.sequelize.transaction(async (transaction) => {
      let project = null;
      if (projectId) {
        project = await Project.findByPk(projectId, { transaction });
        if (!project) return { error: "PROJECT_NOT_FOUND" };
      }
      if (taskId) {
        const task = await Task.findByPk(taskId, { transaction });
        if (!task) return { error: "TASK_NOT_FOUND" };
      }

      const attendanceRecord = await AttendanceRecord.findOne({
        where: { userId: req.user.id, attendanceDate: workDate },
        attributes: ["id"],
        transaction,
      });

      const resolvedClient = clientName || project?.clientName || null;
      const resolvedBillable = isBillable !== undefined ? Boolean(isBillable) : project ? Boolean(project.isBillable) : true;
      const resolvedRate = Number(hourlyRate !== undefined ? hourlyRate : project?.defaultHourlyRate || 0);
      const minutes = Math.round(Number(hours) * 60);
      const billableAmount = resolvedBillable ? Number((Number(hours) * resolvedRate).toFixed(2)) : 0;

      const entry = await TimesheetEntry.create(
        {
          userId: req.user.id,
          workDate,
          attendanceRecordId: attendanceRecord?.id || null,
          projectId: projectId || null,
          taskId: taskId || null,
          clientName: resolvedClient,
          workDescription,
          minutes,
          hours: Number(hours),
          isBillable: resolvedBillable,
          hourlyRate: resolvedRate,
          billableAmount,
          status: status || "SUBMITTED",
        },
        { transaction }
      );

      if (entry.status === "SUBMITTED") {
        const settings = await loadSettings(transaction);
        const recipients = await resolveApprovalRecipients(req.user, User, transaction);
        for (const recipient of recipients) {
          await dispatchMultiChannelAlert({
            user: recipient,
            settings,
            eventType: "timesheet_submitted",
            title: "Timesheet submitted for review",
            message: `${req.user.name} logged ${hours}h (${resolvedClient || project?.title || "Internal"}) for ${workDate}.`,
            link: "/dashboard/team-attendance",
            dedupeKey: `timesheet-submitted:${entry.id}:${recipient.id}`,
            channels: ["IN_APP"],
            transaction,
          });
        }
      }

      return { entry };
    });

    if (outcome?.error === "PROJECT_NOT_FOUND") {
      return res.status(404).json({ success: false, message: "Selected project not found." });
    }
    if (outcome?.error === "TASK_NOT_FOUND") {
      return res.status(404).json({ success: false, message: "Selected task not found." });
    }

    return res.status(201).json({
      success: true,
      message: "Timesheet entry saved.",
      data: outcome,
    });
  } catch (error) {
    console.error("Create timesheet error:", error);
    return res.status(500).json({ success: false, message: "Unable to create timesheet entry." });
  }
}

async function updateTimesheetEntry(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const entry = await TimesheetEntry.findOne({ where: { id, userId: req.user.id } });
    if (!entry) return res.status(404).json({ success: false, message: "Timesheet entry not found." });
    if (entry.status === "APPROVED") {
      return res.status(409).json({ success: false, message: "Approved timesheet entries cannot be edited." });
    }

    const updates = { ...req.body };
    if (updates.hours !== undefined) {
      updates.minutes = Math.round(Number(updates.hours) * 60);
    }
    const nextHours = Number(updates.hours !== undefined ? updates.hours : entry.hours);
    const nextRate = Number(updates.hourlyRate !== undefined ? updates.hourlyRate : entry.hourlyRate);
    const nextBillable = updates.isBillable !== undefined ? Boolean(updates.isBillable) : Boolean(entry.isBillable);
    updates.billableAmount = nextBillable ? Number((nextHours * nextRate).toFixed(2)) : 0;

    await entry.update(updates);
    return res.status(200).json({ success: true, message: "Timesheet entry updated.", data: { entry } });
  } catch (error) {
    console.error("Update timesheet error:", error);
    return res.status(500).json({ success: false, message: "Unable to update timesheet entry." });
  }
}

async function reviewTimesheetEntry(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const { decision, reviewNote } = req.body;

    const entry = await TimesheetEntry.findByPk(id, {
      include: [{ model: User, as: "user", attributes: ["id", "name", "email", "department", "position"] }],
    });
    if (!entry) return res.status(404).json({ success: false, message: "Timesheet entry not found." });

    const isSelf = Number(entry.userId) === Number(req.user.id);
    if (isSelf && !(isManager(req.user) && !req.user.reportsToId)) {
      return res.status(403).json({ success: false, message: "You cannot approve your own timesheet." });
    }
    if (!isManager(req.user)) {
      const visible = await visibleUserIds(User, req.user, { includeSelf: false });
      if (!visible.includes(Number(entry.userId))) {
        return res.status(403).json({ success: false, message: "Member is outside your team scope." });
      }
    }

    await entry.update({
      status: decision,
      reviewedById: req.user.id,
      reviewNote: reviewNote || null,
      reviewedAt: new Date(),
    });

    const settings = await loadSettings();
    const pref = await AttendancePreference.findByPk(entry.userId, { raw: true });
    await dispatchMultiChannelAlert({
      user: entry.user,
      pref,
      settings,
      eventType: "timesheet_reviewed",
      title: `Timesheet ${decision.toLowerCase()}`,
      message: `Your timesheet (${entry.workDate}, ${entry.hours}h) was ${decision.toLowerCase()} by ${req.user.name}.`,
      link: "/dashboard/attendance",
      dedupeKey: `timesheet-reviewed:${entry.id}:${decision}`,
      channels: ["IN_APP", "EMAIL"],
    });

    return res.status(200).json({
      success: true,
      message: `Timesheet ${decision.toLowerCase()}.`,
      data: { entry },
    });
  } catch (error) {
    console.error("Review timesheet error:", error);
    return res.status(500).json({ success: false, message: "Unable to review timesheet." });
  }
}

async function deleteTimesheetEntry(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const entry = await TimesheetEntry.findOne({ where: { id, userId: req.user.id } });
    if (!entry) return res.status(404).json({ success: false, message: "Timesheet entry not found." });
    if (entry.status === "APPROVED") {
      return res.status(409).json({ success: false, message: "Approved entries cannot be deleted." });
    }
    await entry.destroy();
    return res.status(200).json({ success: true, message: "Timesheet entry deleted." });
  } catch (error) {
    console.error("Delete timesheet error:", error);
    return res.status(500).json({ success: false, message: "Unable to delete timesheet entry." });
  }
}

async function getTimesheetBillingSummary(req, res) {
  try {
    const settings = await loadSettings();
    const todayStr = formatDateInTimezone(new Date(), settings.timezone);
    const { month, scope = "team" } = req.validatedQuery || {};
    const targetMonth = month || todayStr.slice(0, 7);
    const { startDate, endDate } = monthRange(targetMonth);

    const where = { workDate: { [Op.between]: [startDate, endDate] } };
    if (scope === "own") {
      where.userId = req.user.id;
    } else if (!can(req.user, "timesheet:view:any")) {
      if (!can(req.user, "timesheet:view:team")) {
        where.userId = req.user.id;
      } else {
        const visible = await visibleUserIds(User, req.user, { includeSelf: true });
        where.userId = { [Op.in]: visible };
      }
    }

    const entries = await TimesheetEntry.findAll({
      where,
      include: [
        { model: User, as: "user", attributes: ["id", "name", "department"] },
        { model: Project, as: "project", attributes: ["id", "title", "clientName"] },
      ],
      raw: true,
      nest: true,
    });

    const byProject = new Map();
    const byClient = new Map();
    const byMember = new Map();
    let totalHours = 0;
    let billableHours = 0;
    let nonBillableHours = 0;
    let totalBillableAmount = 0;

    for (const e of entries) {
      const hrs = Number(e.hours || 0);
      const amt = e.isBillable ? Number(e.billableAmount || 0) : 0;
      totalHours += hrs;
      if (e.isBillable) {
        billableHours += hrs;
        totalBillableAmount += amt;
      } else {
        nonBillableHours += hrs;
      }

      const projKey = e.project?.id || "unassigned";
      const projLabel = e.project?.title || "General / Internal";
      const clientLabel = e.clientName || e.project?.clientName || "Internal";

      if (!byProject.has(projKey)) {
        byProject.set(projKey, {
          projectId: e.project?.id || null,
          projectTitle: projLabel,
          clientName: clientLabel,
          totalHours: 0,
          billableHours: 0,
          billableAmount: 0,
        });
      }
      const pb = byProject.get(projKey);
      pb.totalHours += hrs;
      if (e.isBillable) pb.billableHours += hrs;
      pb.billableAmount += amt;

      if (!byClient.has(clientLabel)) {
        byClient.set(clientLabel, { clientName: clientLabel, totalHours: 0, billableHours: 0, billableAmount: 0 });
      }
      const cb = byClient.get(clientLabel);
      cb.totalHours += hrs;
      if (e.isBillable) cb.billableHours += hrs;
      cb.billableAmount += amt;

      const uid = Number(e.userId);
      if (!byMember.has(uid)) {
        byMember.set(uid, {
          userId: uid,
          name: e.user?.name || "Member",
          department: e.user?.department || "",
          totalHours: 0,
          billableHours: 0,
          billableAmount: 0,
        });
      }
      const mb = byMember.get(uid);
      mb.totalHours += hrs;
      if (e.isBillable) mb.billableHours += hrs;
      mb.billableAmount += amt;
    }

    const roundAll = (list) =>
      list.map((item) => ({
        ...item,
        totalHours: Number(item.totalHours.toFixed(2)),
        billableHours: Number(item.billableHours.toFixed(2)),
        billableAmount: Number(item.billableAmount.toFixed(2)),
      }));

    return res.status(200).json({
      success: true,
      data: {
        month: targetMonth,
        totals: {
          totalHours: Number(totalHours.toFixed(2)),
          billableHours: Number(billableHours.toFixed(2)),
          nonBillableHours: Number(nonBillableHours.toFixed(2)),
          utilizationPercent: totalHours > 0 ? Math.round((billableHours / totalHours) * 100) : 0,
          totalBillableAmount: Number(totalBillableAmount.toFixed(2)),
        },
        byProject: roundAll([...byProject.values()]),
        byClient: roundAll([...byClient.values()]),
        byMember: roundAll([...byMember.values()]),
      },
    });
  } catch (error) {
    console.error("Get timesheet summary error:", error);
    return res.status(500).json({ success: false, message: "Unable to load timesheet billing summary." });
  }
}

async function exportTimesheetsCsv(req, res) {
  try {
    const settings = await loadSettings();
    const todayStr = formatDateInTimezone(new Date(), settings.timezone);
    const { month, scope = "team" } = req.validatedQuery || {};
    const targetMonth = month || todayStr.slice(0, 7);
    const { startDate, endDate } = monthRange(targetMonth);

    const where = { workDate: { [Op.between]: [startDate, endDate] } };
    if (scope === "own") {
      where.userId = req.user.id;
    } else if (!can(req.user, "timesheet:view:any")) {
      if (!can(req.user, "timesheet:view:team")) where.userId = req.user.id;
      else {
        const visible = await visibleUserIds(User, req.user, { includeSelf: true });
        where.userId = { [Op.in]: visible };
      }
    }

    const entries = await TimesheetEntry.findAll({
      where,
      include: [
        { model: User, as: "user", attributes: ["name", "employeeId", "department"] },
        { model: Project, as: "project", attributes: ["title", "clientName"] },
        { model: Task, as: "task", attributes: ["title"] },
      ],
      order: [["workDate", "ASC"]],
    });

    const headers = [
      "Date",
      "Employee ID",
      "Employee Name",
      "Department",
      "Client",
      "Project",
      "Task",
      "Description",
      "Hours",
      "Billable",
      "Hourly Rate",
      "Billable Amount",
      "Status",
    ];
    const lines = [headers.map(escapeCsvCell).join(",")];
    for (const e of entries) {
      lines.push(
        [
          e.workDate,
          e.user?.employeeId || "",
          e.user?.name || "",
          e.user?.department || "",
          e.clientName || e.project?.clientName || "Internal",
          e.project?.title || "General",
          e.task?.title || "",
          e.workDescription,
          e.hours,
          e.isBillable ? "Yes" : "No",
          e.hourlyRate,
          e.billableAmount,
          e.status,
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="timesheets-${targetMonth}.csv"`);
    return res.status(200).send(lines.join("\r\n"));
  } catch (error) {
    console.error("Export timesheets CSV error:", error);
    return res.status(500).json({ success: false, message: "Unable to export timesheets." });
  }
}

module.exports = {
  listTimesheets,
  createTimesheetEntry,
  updateTimesheetEntry,
  reviewTimesheetEntry,
  deleteTimesheetEntry,
  getTimesheetBillingSummary,
  exportTimesheetsCsv,
};
