const { Op } = require("sequelize");
const db = require("../models");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  isWorkingDay,
  isSecondOrFourthSaturday,
  getSecondAndFourthSaturdays,
  monthRange,
  enumerateDateRange,
  computeAttendanceStats,
  buildBirthdayOccurrencesForMonth,
} = require("./attendanceHelpers");

async function loadWorkspaceAttendanceSettings() {
  const row = await db.AttendanceSetting.findOne({ order: [["id", "ASC"]], raw: true });
  return row || { ...DEFAULT_SETTINGS };
}

async function loadLivePresenceMap(userIds = [], settingsInput = null) {
  const ids = [...new Set(userIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return new Map();

  const settings = settingsInput || (await loadWorkspaceAttendanceSettings());
  const timezone = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayDate = formatDateInTimezone(new Date(), timezone);

  const [records, openSessions, approvedLeaves, preferences] = await Promise.all([
    db.AttendanceRecord.findAll({
      where: { userId: { [Op.in]: ids }, attendanceDate: todayDate },
      attributes: ["userId", "status", "workMode", "firstCheckInAt", "lastCheckOutAt", "ipVerified"],
      raw: true,
    }),
    db.AttendanceSession.findAll({
      where: { userId: { [Op.in]: ids }, checkOutAt: null },
      attributes: ["userId", "sessionType", "workMode", "checkInAt"],
      raw: true,
    }),
    db.LeaveRequest.findAll({
      where: {
        userId: { [Op.in]: ids },
        status: "APPROVED",
        startDate: { [Op.lte]: todayDate },
        endDate: { [Op.gte]: todayDate },
      },
      attributes: ["userId", "leaveType", "durationType"],
      raw: true,
    }),
    db.AttendancePreference.findAll({
      where: { userId: { [Op.in]: ids } },
      attributes: ["userId", "preferredWorkMode"],
      raw: true,
    }),
  ]);

  const recordByUser = new Map(records.map((r) => [Number(r.userId), r]));
  const sessionByUser = new Map();
  for (const s of openSessions) {
    if (formatDateInTimezone(s.checkInAt, timezone) !== todayDate) continue;
    sessionByUser.set(Number(s.userId), s);
  }
  const leaveByUser = new Map(approvedLeaves.map((l) => [Number(l.userId), l]));
  const prefByUser = new Map(preferences.map((p) => [Number(p.userId), p]));

  const map = new Map();
  for (const uid of ids) {
    const record = recordByUser.get(uid);
    const openSession = sessionByUser.get(uid);
    const leave = leaveByUser.get(uid);
    const pref = prefByUser.get(uid);

    const isOnBreak = Boolean(openSession && openSession.sessionType === "BREAK");
    const isCheckedIn = Boolean(openSession);
    const status = leave && !record
      ? (leave.durationType === "HALF_DAY" ? "HALF_DAY" : "LEAVE")
      : record?.status || "ABSENT";

    map.set(uid, {
      date: todayDate,
      status,
      workMode: openSession?.workMode || record?.workMode || pref?.preferredWorkMode || "WFO",
      isCheckedIn,
      isOnBreak,
      ipVerified: Boolean(record?.ipVerified),
      firstCheckInAt: record?.firstCheckInAt || null,
      lastCheckOutAt: record?.lastCheckOutAt || null,
      label: isOnBreak
        ? "On Break"
        : isCheckedIn
          ? `Working (${openSession.workMode || "WFO"})`
          : status === "LEAVE"
            ? "On Leave"
            : status === "HALF_DAY"
              ? "Half Day"
              : status === "LATE"
                ? "Late (Out)"
                : status === "PRESENT"
                  ? "Checked Out"
                  : "Not Punched",
    });
  }

  return map;
}

async function getMemberMonthlyAttendanceSummary(userId, monthInput = null) {
  const settings = await loadWorkspaceAttendanceSettings();
  const timezone = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayDate = formatDateInTimezone(new Date(), timezone);
  const month = monthInput || todayDate.slice(0, 7);
  const { startDate, endDate } = monthRange(month);

  const [records, holidays, pref, recentLeaves, presenceMap] = await Promise.all([
    db.AttendanceRecord.findAll({
      where: {
        userId,
        attendanceDate: { [Op.between]: [startDate, endDate] },
      },
      raw: true,
    }),
    db.AttendanceHoliday.findAll({
      where: {
        holidayDate: { [Op.between]: [startDate, endDate] },
        isOptional: false,
      },
      attributes: ["holidayDate"],
      raw: true,
    }),
    db.AttendancePreference.findByPk(userId, { attributes: ["dateOfBirth"], raw: true }),
    db.LeaveRequest.findAll({
      where: { userId },
      attributes: ["id", "leaveType", "durationType", "startDate", "endDate", "totalDays", "status"],
      order: [["startDate", "DESC"]],
      limit: 5,
      raw: true,
    }),
    loadLivePresenceMap([userId], settings),
  ]);

  const holidayDates = new Set(holidays.map((h) => String(h.holidayDate)));
  if (settings.birthdayHolidayEnabled !== false && pref?.dateOfBirth) {
    for (const b of buildBirthdayOccurrencesForMonth(month, [{ userId, name: "Member", dateOfBirth: pref.dateOfBirth }], userId)) {
      holidayDates.add(b.dateStr);
    }
  }

  const stats = computeAttendanceStats({
    records,
    monthStr: month,
    settings,
    todayDateStr: todayDate,
    holidayDates: Array.from(holidayDates),
  });

  // Intentionally exclude monthly working hours per user requirement.
  return {
    month,
    today: presenceMap.get(Number(userId)) || null,
    attendanceRate: stats.attendanceRate,
    attendedDays: stats.attendedDays,
    eligibleWorkingDays: stats.eligibleWorkingDays,
    onTimeCheckIns: stats.onTimeCheckIns,
    attendedWithCheckIn: stats.attendedWithCheckIn,
    presentCount: stats.totalPresent,
    lateCount: stats.lateCount,
    leaveCount: stats.totalLeaves,
    halfDayCount: stats.totalHalfDays,
    absentCount: stats.totalAbsent,
    earlyOutCount: stats.earlyOutCount,
    recentLeaves,
  };
}

async function computeLeaveImpact({ userId, department, startDate, endDate }) {
  const startDt = new Date(`${startDate}T00:00:00Z`);
  const endDt = new Date(`${endDate}T23:59:59Z`);

  const [tasksDue, ticketsDue, participantRows, hostedMeetings, deptMembers] = await Promise.all([
    db.Task.findAll({
      where: {
        assignedTo: userId,
        status: { [Op.notIn]: ["Completed", "DONE"] },
        dueDate: { [Op.between]: [startDate, endDate] },
      },
      attributes: ["id", "title", "dueDate", "priority", "status"],
      order: [["dueDate", "ASC"]],
      limit: 15,
      raw: true,
    }),
    db.Ticket.findAll({
      where: {
        assignedTo: userId,
        status: { [Op.notIn]: ["Resolved", "Closed", "DONE"] },
        deadline: { [Op.between]: [startDate, endDate] },
      },
      attributes: ["id", "ticketId", "title", "deadline", "priority", "status"],
      order: [["deadline", "ASC"]],
      limit: 15,
      raw: true,
    }),
    db.MeetingParticipant.findAll({
      where: { userId },
      include: [
        {
          model: db.Meeting,
          as: "meeting",
          where: {
            status: { [Op.in]: ["SCHEDULED", "LIVE"] },
            scheduledAt: { [Op.between]: [startDt, endDt] },
          },
          attributes: ["id", "title", "scheduledAt", "durationMinutes"],
        },
      ],
    }),
    db.Meeting.findAll({
      where: {
        hostId: userId,
        status: { [Op.in]: ["SCHEDULED", "LIVE"] },
        scheduledAt: { [Op.between]: [startDt, endDt] },
      },
      attributes: ["id", "title", "scheduledAt", "durationMinutes"],
      raw: true,
    }),
    department
      ? db.User.findAll({
          where: {
            department,
            status: "ACTIVE",
            isActive: true,
            id: { [Op.ne]: userId },
          },
          attributes: ["id", "name"],
          raw: true,
        })
      : Promise.resolve([]),
  ]);

  const meetingsMap = new Map();
  for (const row of participantRows) {
    if (row.meeting) meetingsMap.set(row.meeting.id, row.meeting.get ? row.meeting.get({ plain: true }) : row.meeting);
  }
  for (const m of hostedMeetings) meetingsMap.set(m.id, m);

  const deptIds = deptMembers.map((m) => m.id);
  const deptLeaves = deptIds.length
    ? await db.LeaveRequest.findAll({
        where: {
          userId: { [Op.in]: deptIds },
          status: { [Op.in]: ["PENDING", "APPROVED"] },
          startDate: { [Op.lte]: endDate },
          endDate: { [Op.gte]: startDate },
        },
        include: [{ model: db.User, as: "user", attributes: ["id", "name", "position"] }],
        order: [["startDate", "ASC"]],
      })
    : [];

  return {
    tasksDue,
    ticketsDue,
    meetings: [...meetingsMap.values()].sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt)),
    departmentLeaves: deptLeaves.map((l) => ({
      id: l.id,
      userId: l.userId,
      name: l.user?.name || "Teammate",
      position: l.user?.position || "",
      startDate: l.startDate,
      endDate: l.endDate,
      status: l.status,
    })),
    departmentSize: deptMembers.length + 1,
  };
}

async function loadMemberWorkloadMap(userIds = [], todayDateInput = null, timezoneInput = DEFAULT_SETTINGS.timezone) {
  const ids = [...new Set(userIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return new Map();

  const todayDate = todayDateInput || formatDateInTimezone(new Date(), timezoneInput || DEFAULT_SETTINGS.timezone);
  const map = new Map(
    ids.map((uid) => [
      uid,
      {
        activeTasks: 0,
        inProgressTasks: 0,
        pendingTasks: 0,
        overdueTasks: 0,
        openTickets: 0,
        overdueTickets: 0,
        totalActiveWork: 0,
        totalOverdueWork: 0,
        loadLevel: "LIGHT",
      },
    ])
  );

  const [openTasks, openTickets] = await Promise.all([
    db.Task?.findAll
      ? db.Task.findAll({
          where: {
            assignedTo: { [Op.in]: ids },
            status: { [Op.notIn]: ["Completed", "DONE"] },
          },
          attributes: ["assignedTo", "status", "dueDate"],
          raw: true,
        }).catch(() => [])
      : Promise.resolve([]),
    db.Ticket?.findAll
      ? db.Ticket.findAll({
          where: {
            assignedTo: { [Op.in]: ids },
            status: { [Op.notIn]: ["Resolved", "Closed", "DONE"] },
          },
          attributes: ["assignedTo", "status", "deadline"],
          raw: true,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);

  for (const t of openTasks || []) {
    const uid = Number(t.assignedTo);
    const entry = map.get(uid);
    if (!entry) continue;
    entry.activeTasks += 1;
    if (["In-Progress", "IN_PROGRESS", "IN_REVIEW"].includes(t.status)) {
      entry.inProgressTasks += 1;
    } else {
      entry.pendingTasks += 1;
    }
    const due = t.dueDate ? String(t.dueDate).slice(0, 10) : null;
    if (due && due < todayDate) {
      entry.overdueTasks += 1;
    }
  }

  for (const k of openTickets || []) {
    const uid = Number(k.assignedTo);
    const entry = map.get(uid);
    if (!entry) continue;
    entry.openTickets += 1;
    const due = k.deadline ? String(k.deadline).slice(0, 10) : null;
    if (due && due < todayDate) {
      entry.overdueTickets += 1;
    }
  }

  for (const entry of map.values()) {
    entry.totalActiveWork = entry.activeTasks + entry.openTickets;
    entry.totalOverdueWork = entry.overdueTasks + entry.overdueTickets;
    entry.loadLevel =
      entry.totalOverdueWork >= 2 || entry.totalActiveWork >= 6
        ? "HEAVY"
        : entry.totalOverdueWork >= 1 || entry.totalActiveWork >= 3
          ? "MODERATE"
          : "LIGHT";
  }

  return map;
}

async function checkAssignmentAvailability({ userId, dateStr }) {
  const settings = await loadWorkspaceAttendanceSettings();
  const timezone = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayDate = formatDateInTimezone(new Date(), timezone);
  const targetDate = dateStr || todayDate;
  const monthStr = targetDate.slice(0, 7);

  const [presenceMap, workloadMap, leaveMatch, dbHoliday, pref] = await Promise.all([
    loadLivePresenceMap([userId], settings),
    loadMemberWorkloadMap([userId], todayDate, timezone),
    db.LeaveRequest.findOne({
      where: {
        userId,
        status: { [Op.in]: ["APPROVED", "PENDING"] },
        startDate: { [Op.lte]: targetDate },
        endDate: { [Op.gte]: targetDate },
      },
      attributes: ["id", "leaveType", "durationType", "startDate", "endDate", "status"],
      raw: true,
    }),
    db.AttendanceHoliday.findOne({
      where: { holidayDate: targetDate },
      attributes: ["id", "name", "holidayType", "isOptional"],
      raw: true,
    }),
    db.AttendancePreference.findByPk(userId, { attributes: ["dateOfBirth"], raw: true }),
  ]);

  let holiday = dbHoliday;
  if (!holiday && settings.secondFourthSaturdayOff !== false && isSecondOrFourthSaturday(targetDate)) {
    holiday = getSecondAndFourthSaturdays(monthStr).find((s) => s.holidayDate === targetDate) || null;
  }

  let isBirthday = false;
  if (settings.birthdayHolidayEnabled !== false && pref?.dateOfBirth) {
    isBirthday = buildBirthdayOccurrencesForMonth(
      monthStr,
      [{ userId, name: "Member", dateOfBirth: pref.dateOfBirth }],
      userId
    ).some((b) => b.dateStr === targetDate);
  }

  const isWeeklyOff = !isWorkingDay(
    targetDate,
    settings.workingDays,
    null,
    settings.secondFourthSaturdayOff !== false
  );

  const workload = workloadMap.get(Number(userId)) || {
    activeTasks: 0,
    inProgressTasks: 0,
    pendingTasks: 0,
    overdueTasks: 0,
    openTickets: 0,
    overdueTickets: 0,
    totalActiveWork: 0,
    totalOverdueWork: 0,
    loadLevel: "LIGHT",
  };

  const warnings = [];
  if (leaveMatch) {
    warnings.push(
      `Has ${leaveMatch.status.toLowerCase()} ${leaveMatch.leaveType.toLowerCase()} leave (${leaveMatch.startDate} to ${leaveMatch.endDate}).`
    );
  }
  if (holiday) {
    warnings.push(`${targetDate} is a holiday (${holiday.name}).`);
  } else if (isBirthday) {
    warnings.push(`${targetDate} is this member's Birthday holiday.`);
  } else if (isWeeklyOff) {
    warnings.push(`${targetDate} is a weekly off day.`);
  }
  if (workload.loadLevel === "HEAVY") {
    warnings.push(
      `High workload: ${workload.activeTasks} active task(s), ${workload.overdueTasks} overdue, ${workload.openTickets} open ticket(s).`
    );
  } else if (workload.totalOverdueWork > 0) {
    warnings.push(
      `Has ${workload.totalOverdueWork} overdue work item(s) (${workload.activeTasks} active task(s)).`
    );
  }

  return {
    date: targetDate,
    today: presenceMap.get(Number(userId)) || null,
    workload,
    leave: leaveMatch || null,
    holiday: holiday || null,
    isBirthday,
    isWeeklyOff,
    warnings,
  };
}

const WORK_RELATION_RANK = {
  OVERDUE: 0,
  DUE: 1,
  COMPLETED: 2,
  DEADLINE_MOVED: 3,
  ACTIVE_SPAN: 4,
};

function diffDateDays(earlierDateStr, laterDateStr) {
  if (!earlierDateStr || !laterDateStr) return 0;
  const a = Date.parse(`${earlierDateStr}T00:00:00Z`);
  const b = Date.parse(`${laterDateStr}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

function emptyDayWorkBucket() {
  return {
    completedCount: 0,
    dueCount: 0,
    overdueCount: 0,
    activeCount: 0,
    movedCount: 0,
    items: [],
    logs: [],
  };
}

function pushDayWorkEntry(workByDate, dateStr, entry) {
  if (!workByDate[dateStr]) {
    workByDate[dateStr] = emptyDayWorkBucket();
  }
  const bucket = workByDate[dateStr];
  const existing = bucket.items.find((i) => i.type === entry.type && i.id === entry.id);
  if (existing) {
    if ((WORK_RELATION_RANK[entry.relation] ?? 9) < (WORK_RELATION_RANK[existing.relation] ?? 9)) {
      existing.relation = entry.relation;
      existing.isOverdueCarry = Boolean(entry.isOverdueCarry);
      existing.movedToDate = entry.movedToDate ?? existing.movedToDate;
    }
    existing.isDeadlineDay = existing.isDeadlineDay || entry.isDeadlineDay;
    existing.isDeliveryDay = existing.isDeliveryDay || entry.isDeliveryDay;
    if (entry.dayIndex && !existing.dayIndex) existing.dayIndex = entry.dayIndex;
    if (entry.totalSpanDays && !existing.totalSpanDays) existing.totalSpanDays = entry.totalSpanDays;
    return;
  }
  bucket.items.push(entry);
}

async function getMonthlyWorkLogForCalendar({ userId, startDate, endDate, timezone, todayDate }) {
  const monthStartDt = new Date(`${startDate}T00:00:00Z`);
  const monthEndDt = new Date(`${endDate}T23:59:59Z`);
  const includesToday = Boolean(todayDate && todayDate >= startDate && todayDate <= endDate);

  const taskOr = [
    { dueDate: { [Op.between]: [startDate, endDate] } },
    { completedAt: { [Op.between]: [startDate, endDate] } },
    {
      [Op.and]: [
        { startDate: { [Op.lte]: endDate } },
        { dueDate: { [Op.gte]: startDate } },
      ],
    },
    {
      [Op.and]: [
        { startDate: null },
        { createdAt: { [Op.lte]: monthEndDt } },
        { dueDate: { [Op.gte]: startDate } },
      ],
    },
  ];
  if (includesToday) {
    taskOr.push({
      [Op.and]: [
        { dueDate: { [Op.lt]: todayDate } },
        { status: { [Op.notIn]: ["Completed", "DONE"] } },
      ],
    });
  }

  const ticketOr = [
    { deadline: { [Op.between]: [startDate, endDate] } },
    { resolvedAt: { [Op.between]: [monthStartDt, monthEndDt] } },
    {
      [Op.and]: [
        { startDate: { [Op.lte]: endDate } },
        { deadline: { [Op.gte]: startDate } },
      ],
    },
    {
      [Op.and]: [
        { startDate: null },
        { createdAt: { [Op.lte]: monthEndDt } },
        { deadline: { [Op.gte]: startDate } },
      ],
    },
  ];
  if (includesToday) {
    ticketOr.push({
      [Op.and]: [
        { deadline: { [Op.lt]: todayDate } },
        { status: { [Op.notIn]: ["Resolved", "Closed", "DONE"] } },
      ],
    });
  }

  const [tasks, tickets, timesheets] = await Promise.all([
    db.Task.findAll({
      where: {
        assignedTo: userId,
        [Op.or]: taskOr,
      },
      attributes: [
        "id",
        "title",
        "status",
        "priority",
        "progress",
        "startDate",
        "dueDate",
        "completedAt",
        "createdAt",
        "updatedAt",
      ],
      raw: true,
    }),
    db.Ticket.findAll({
      where: {
        [Op.and]: [
          { [Op.or]: [{ assignedTo: userId }, { resolvedBy: userId }] },
          { [Op.or]: ticketOr },
        ],
      },
      attributes: [
        "id",
        "ticketId",
        "title",
        "status",
        "priority",
        "progress",
        "startDate",
        "deadline",
        "resolvedAt",
        "createdAt",
        "updatedAt",
      ],
      raw: true,
    }),
    db.TimesheetEntry
      ? db.TimesheetEntry.findAll({
          where: {
            userId,
            workDate: { [Op.between]: [startDate, endDate] },
          },
          attributes: ["id", "workDate", "workDescription", "clientName", "status"],
          order: [["createdAt", "ASC"]],
          raw: true,
        })
      : [],
  ]);

  const taskIds = [...new Set(tasks.map((t) => Number(t.id)).filter(Boolean))];
  const ticketIds = [...new Set(tickets.map((k) => Number(k.id)).filter(Boolean))];
  const historyOr = [];
  if (taskIds.length) historyOr.push({ taskId: { [Op.in]: taskIds } });
  if (ticketIds.length) historyOr.push({ ticketId: { [Op.in]: ticketIds } });

  const [deadlineHistoryRows, pendingExtensionRows] = await Promise.all([
    historyOr.length && db.DeadlineHistory?.findAll
      ? db.DeadlineHistory.findAll({
          where: { [Op.or]: historyOr },
          attributes: ["id", "taskId", "ticketId", "oldDeadline", "newDeadline", "changedAt", "reason"],
          order: [["changedAt", "ASC"], ["id", "ASC"]],
          raw: true,
        }).catch(() => [])
      : Promise.resolve([]),
    taskIds.length && db.DeadlineExtensionRequest?.findAll
      ? db.DeadlineExtensionRequest.findAll({
          where: { taskId: { [Op.in]: taskIds }, status: "PENDING" },
          attributes: ["id", "taskId", "currentDeadline", "requestedDeadline", "reason", "createdAt"],
          order: [["createdAt", "DESC"], ["id", "DESC"]],
          raw: true,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);

  const historyByKey = new Map();
  for (const h of deadlineHistoryRows || []) {
    const key = h.taskId ? `task:${h.taskId}` : h.ticketId ? `ticket:${h.ticketId}` : null;
    if (!key) continue;
    if (!historyByKey.has(key)) historyByKey.set(key, []);
    historyByKey.get(key).push(h);
  }

  const pendingExtByTask = new Map();
  for (const reqRow of pendingExtensionRows || []) {
    const tid = Number(reqRow.taskId);
    if (tid && !pendingExtByTask.has(tid)) pendingExtByTask.set(tid, reqRow);
  }

  const workByDate = {};
  const tz = timezone || DEFAULT_SETTINGS.timezone;

  const mapWorkItem = ({
    type,
    row,
    referenceId,
    isDone,
    due,
    spanStart,
    completedDate,
  }) => {
    const itemKey = `${type}:${Number(row.id)}`;
    const histList = historyByKey.get(itemKey) || [];
    const firstHist = histList[0] || null;
    const latestHist = histList.length ? histList[histList.length - 1] : null;
    const pendingExt = type === "task" ? pendingExtByTask.get(Number(row.id)) || null : null;

    const createdDate = row.createdAt ? formatDateInTimezone(row.createdAt, tz) : null;
    const originalDueDate = firstHist?.oldDeadline ? String(firstHist.oldDeadline).slice(0, 10) : null;
    const previousDueDate = latestHist?.oldDeadline ? String(latestHist.oldDeadline).slice(0, 10) : null;

    let effectiveStart = spanStart;
    if (!effectiveStart && due && createdDate && createdDate <= due) {
      if (diffDateDays(createdDate, due) <= 14) {
        effectiveStart = createdDate;
      }
    }
    if (!effectiveStart && due && originalDueDate && originalDueDate < due && diffDateDays(originalDueDate, due) <= 30) {
      effectiveStart = originalDueDate;
    }

    const totalSpanDays =
      effectiveStart && due && effectiveStart <= due
        ? diffDateDays(effectiveStart, due) + 1
        : null;
    const isOverdueNow = Boolean(!isDone && due && todayDate && due < todayDate);
    const daysOverdue = isOverdueNow ? Math.max(1, diffDateDays(due, todayDate)) : 0;

    const baseItem = {
      type,
      id: Number(row.id),
      referenceId,
      title: row.title,
      status: row.status,
      priority: row.priority,
      progress: Number(row.progress || 0),
      startDate: effectiveStart || null,
      dueDate: due,
      completedDate,
      wasExtended: histList.length > 0,
      originalDueDate,
      previousDueDate,
      extensionCount: histList.length,
      extensionReason: latestHist?.reason || null,
      pendingExtensionTo: pendingExt?.requestedDeadline ? String(pendingExt.requestedDeadline).slice(0, 10) : null,
      pendingExtensionReason: pendingExt?.reason || null,
      isOverdue: isOverdueNow,
      daysOverdue,
      totalSpanDays,
    };

    if (completedDate && completedDate >= startDate && completedDate <= endDate) {
      pushDayWorkEntry(workByDate, completedDate, {
        ...baseItem,
        relation: "COMPLETED",
        isDeadlineDay: due === completedDate,
        isDeliveryDay: due === completedDate,
        dayIndex: totalSpanDays,
      });
    }

    if (due && due >= startDate && due <= endDate) {
      const relation = isDone
        ? "COMPLETED"
        : isOverdueNow
          ? "OVERDUE"
          : "DUE";
      pushDayWorkEntry(workByDate, due, {
        ...baseItem,
        relation,
        isDeadlineDay: true,
        isDeliveryDay: true,
        dayIndex: totalSpanDays,
      });
    }

    if (isOverdueNow && includesToday && todayDate !== due) {
      pushDayWorkEntry(workByDate, todayDate, {
        ...baseItem,
        relation: "OVERDUE",
        isDeadlineDay: false,
        isDeliveryDay: false,
        isOverdueCarry: true,
      });
    }

    for (const h of histList) {
      const oldD = h.oldDeadline ? String(h.oldDeadline).slice(0, 10) : null;
      const newD = h.newDeadline ? String(h.newDeadline).slice(0, 10) : null;
      if (!oldD || oldD === due || oldD < startDate || oldD > endDate) continue;
      pushDayWorkEntry(workByDate, oldD, {
        ...baseItem,
        relation: "DEADLINE_MOVED",
        isDeadlineDay: false,
        isDeliveryDay: false,
        movedToDate: newD || due,
        movedReason: h.reason || null,
      });
    }

    if (effectiveStart && due && effectiveStart <= due) {
      const clampedStart = effectiveStart > startDate ? effectiveStart : startDate;
      const effectiveEnd = isDone && completedDate && completedDate < due ? completedDate : due;
      const clampedEnd = effectiveEnd < endDate ? effectiveEnd : endDate;
      if (clampedStart <= clampedEnd) {
        for (const dayStr of enumerateDateRange(clampedStart, clampedEnd)) {
          if (dayStr === completedDate || dayStr === due) continue;
          const dayIndex = diffDateDays(effectiveStart, dayStr) + 1;
          pushDayWorkEntry(workByDate, dayStr, {
            ...baseItem,
            relation: "ACTIVE_SPAN",
            isDeadlineDay: false,
            isDeliveryDay: false,
            dayIndex,
          });
        }
      }
    }
  };

  for (const t of tasks) {
    const isDone = ["Completed", "DONE"].includes(t.status);
    const due = t.dueDate ? String(t.dueDate).slice(0, 10) : null;
    const spanStart = t.startDate ? String(t.startDate).slice(0, 10) : null;
    const completedDate = t.completedAt
      ? String(t.completedAt).slice(0, 10)
      : isDone && t.updatedAt
        ? formatDateInTimezone(t.updatedAt, tz)
        : null;
    mapWorkItem({
      type: "task",
      row: t,
      referenceId: `TASK-${t.id}`,
      isDone,
      due,
      spanStart,
      completedDate,
    });
  }

  for (const k of tickets) {
    const isDone = ["Resolved", "Closed", "DONE"].includes(k.status);
    const due = k.deadline ? String(k.deadline).slice(0, 10) : null;
    const spanStart = k.startDate ? String(k.startDate).slice(0, 10) : null;
    const completedDate = k.resolvedAt
      ? formatDateInTimezone(k.resolvedAt, tz)
      : isDone && k.updatedAt
        ? formatDateInTimezone(k.updatedAt, tz)
        : null;
    mapWorkItem({
      type: "ticket",
      row: k,
      referenceId: k.ticketId || `TCK-${k.id}`,
      isDone,
      due,
      spanStart,
      completedDate,
    });
  }

  for (const log of timesheets || []) {
    const d = String(log.workDate).slice(0, 10);
    if (!workByDate[d]) {
      workByDate[d] = emptyDayWorkBucket();
    }
    workByDate[d].logs.push({
      id: Number(log.id),
      description: log.workDescription,
      clientName: log.clientName || null,
      status: log.status,
    });
  }

  for (const bucket of Object.values(workByDate)) {
    bucket.items.sort(
      (a, b) => (WORK_RELATION_RANK[a.relation] ?? 9) - (WORK_RELATION_RANK[b.relation] ?? 9)
    );
    bucket.completedCount = bucket.items.filter((i) => i.relation === "COMPLETED").length;
    bucket.overdueCount = bucket.items.filter((i) => i.relation === "OVERDUE").length;
    bucket.dueCount = bucket.items.filter((i) => i.relation === "DUE").length;
    bucket.activeCount = bucket.items.filter((i) => i.relation === "ACTIVE_SPAN").length;
    bucket.movedCount = bucket.items.filter((i) => i.relation === "DEADLINE_MOVED").length;
  }

  return workByDate;
}

module.exports = {
  loadLivePresenceMap,
  loadMemberWorkloadMap,
  getMemberMonthlyAttendanceSummary,
  computeLeaveImpact,
  checkAssignmentAvailability,
  getMonthlyWorkLogForCalendar,
};
