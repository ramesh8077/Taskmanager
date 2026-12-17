const { Op } = require("sequelize");
const db = require("../models");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  formatTimeInTimezone,
  isWorkingDay,
  resolveApprovalRecipients,
} = require("./attendanceHelpers");
const {
  dispatchMultiChannelAlert,
  sendEmailChannel,
  sendWhatsappChannel,
  logDelivery,
  blockingEmailStatuses,
} = require("./notificationDispatcher");

async function loadSettingsPlain() {
  const row = await db.AttendanceSetting.findOne({ order: [["id", "ASC"]] });
  return row ? row.get({ plain: true }) : { ...DEFAULT_SETTINGS };
}

async function buildDailyHrDigest({ targetDate = null, settings: providedSettings = null } = {}) {
  const settings = providedSettings || (await loadSettingsPlain());
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const dateStr = targetDate || formatDateInTimezone(new Date(), tz);

  const [users, records, approvedLeaves, holidays] = await Promise.all([
    db.User.findAll({
      where: { status: "ACTIVE", isActive: true },
      attributes: ["id", "name", "email", "department", "position", "employeeId"],
      order: [["name", "ASC"]],
      raw: true,
    }),
    db.AttendanceRecord.findAll({
      where: { attendanceDate: dateStr },
      raw: true,
    }),
    db.LeaveRequest.findAll({
      where: {
        status: "APPROVED",
        startDate: { [Op.lte]: dateStr },
        endDate: { [Op.gte]: dateStr },
      },
      attributes: ["userId", "leaveType", "durationType"],
      raw: true,
    }),
    db.AttendanceHoliday.findAll({
      where: { holidayDate: dateStr, isOptional: false },
      attributes: ["holidayDate", "name"],
      raw: true,
    }),
  ]);

  const holidaySet = new Set(holidays.map((h) => String(h.holidayDate)));
  const workingDay = isWorkingDay(
    dateStr,
    settings.workingDays,
    holidaySet,
    settings.secondFourthSaturdayOff !== false
  );

  const recordByUser = new Map(records.map((r) => [Number(r.userId), r]));
  const leaveByUser = new Map(approvedLeaves.map((l) => [Number(l.userId), l]));

  let totalPresent = 0;
  let onTime = 0;
  let late = 0;
  let halfDay = 0;
  let onLeave = 0;
  let absentWithoutNotice = 0;
  const lateMembers = [];
  const absentMembers = [];
  const byDepartment = new Map();

  for (const member of users) {
    const uid = Number(member.id);
    const dept = member.department || "Operations";
    if (!byDepartment.has(dept)) {
      byDepartment.set(dept, {
        department: dept,
        total: 0,
        present: 0,
        late: 0,
        onLeave: 0,
        absentWithoutNotice: 0,
      });
    }
    const deptBucket = byDepartment.get(dept);
    deptBucket.total += 1;

    const rec = recordByUser.get(uid);
    const leave = leaveByUser.get(uid);

    if (rec && (rec.status === "PRESENT" || rec.status === "LATE" || rec.status === "HALF_DAY")) {
      totalPresent += 1;
      deptBucket.present += 1;
      if (rec.status === "LATE") {
        late += 1;
        deptBucket.late += 1;
        lateMembers.push({ id: uid, name: member.name, department: dept, checkInAt: rec.firstCheckInAt });
      } else if (rec.status === "HALF_DAY") {
        halfDay += 1;
      } else {
        onTime += 1;
      }
    } else if (rec?.status === "LEAVE" || leave) {
      onLeave += 1;
      deptBucket.onLeave += 1;
    } else if (workingDay) {
      absentWithoutNotice += 1;
      deptBucket.absentWithoutNotice += 1;
      absentMembers.push({ id: uid, name: member.name, department: dept });
    }
  }

  const headline = `Total Present: ${totalPresent}, Late: ${late}, On Leave: ${onLeave}, Absent without notice: ${absentWithoutNotice}`;
  const deptLines = [...byDepartment.values()]
    .sort((a, b) => a.department.localeCompare(b.department))
    .map(
      (d) =>
        `• ${d.department}: ${d.present}/${d.total} Present (${d.late} Late, ${d.onLeave} Leave, ${d.absentWithoutNotice} Absent)`
    );

  const textMessage = [
    `📊 Daily HR Attendance Digest (${dateStr})`,
    headline,
    !workingDay ? "Note: Today is configured as a holiday / week-off." : "",
    "",
    "Department Breakdown:",
    ...deptLines,
    lateMembers.length ? `\nLate Arrivals: ${lateMembers.map((m) => m.name).join(", ")}` : "",
    absentMembers.length ? `Absent Without Notice: ${absentMembers.map((m) => m.name).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    date: dateStr,
    timezone: tz,
    isWorkingDay: workingDay,
    summary: {
      totalActive: users.length,
      totalPresent,
      onTime,
      late,
      halfDay,
      onLeave,
      absentWithoutNotice,
    },
    headline,
    textMessage,
    departments: [...byDepartment.values()],
    lateMembers,
    absentMembers,
  };
}

async function sendDailyHrDigest({ force = false, targetDate = null } = {}) {
  const settings = await loadSettingsPlain();
  if (!force && !settings.hrDigestEnabled) {
    return { skipped: true, reason: "HR digest disabled" };
  }

  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const now = new Date();
  const todayStr = targetDate || formatDateInTimezone(now, tz);
  const currentHm = formatTimeInTimezone(now, tz).slice(0, 5);
  const scheduledHm = settings.hrDigestTime || "10:30";

  if (!force && currentHm < scheduledHm) {
    return { skipped: true, reason: `Scheduled for ${scheduledHm} (${tz}), current ${currentHm}` };
  }

  const digestDedupe = `hr-digest:${todayStr}`;
  if (!force && db.NotificationLog) {
    const alreadySent = await db.NotificationLog.findOne({
      where: {
        eventType: "hr_daily_digest",
        channel: "EMAIL",
        status: { [Op.in]: blockingEmailStatuses() },
        dedupeKey: { [Op.like]: `${digestDedupe}:%` },
      },
      attributes: ["id"],
    });
    if (alreadySent) {
      return { skipped: true, reason: "Already sent for today" };
    }
  }

  const digest = await buildDailyHrDigest({ targetDate: todayStr, settings });

  const [recipients, prefs] = await Promise.all([
    db.User.findAll({
      where: {
        status: "ACTIVE",
        isActive: true,
        [Op.or]: [
          { department: "HR" },
          { position: { [Op.in]: ["MANAGER", "SUB_MANAGER", "TEAM_LEAD"] } },
        ],
      },
      attributes: ["id", "name", "email", "department", "position"],
      raw: true,
    }),
    db.AttendancePreference.findAll({ raw: true }),
  ]);

  const prefByUser = new Map(prefs.map((p) => [Number(p.userId), p]));
  let sentCount = 0;

  for (const recipient of recipients) {
    const isGlobal = recipient.department === "HR" || recipient.position === "MANAGER";
    const deptData = digest.departments.find((d) => d.department === recipient.department);
    const body = isGlobal
      ? digest.textMessage
      : deptData
        ? `📊 ${recipient.department} Attendance (${digest.date}): Present: ${deptData.present}/${deptData.total}, Late: ${deptData.late}, On Leave: ${deptData.onLeave}, Absent without notice: ${deptData.absentWithoutNotice}`
        : digest.headline;

    const dedupeKey = force
      ? `${digestDedupe}:manual:${recipient.id}:${Date.now()}`
      : `${digestDedupe}:${recipient.id}`;

    await dispatchMultiChannelAlert({
      user: recipient,
      pref: prefByUser.get(Number(recipient.id)) || null,
      settings,
      eventType: "hr_daily_digest",
      title: `Daily Attendance Digest · ${digest.date}`,
      message: isGlobal ? `${digest.headline}\n${digest.textMessage}` : body,
      link: "/dashboard/team-attendance",
      dedupeKey,
    });
    sentCount += 1;
  }

  // Extra configured HR emails
  const extraEmails = String(settings.hrDigestEmails || "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  for (const email of extraEmails) {
    if (recipients.some((r) => String(r.email).toLowerCase() === email.toLowerCase())) continue;
    const outcome = await sendEmailChannel({
      to: email,
      subject: `Daily HR Attendance Digest · ${digest.date}`,
      text: digest.textMessage,
    });
    await logDelivery({
      userId: null,
      channel: "EMAIL",
      eventType: "hr_daily_digest",
      recipient: email,
      subject: `Daily HR Attendance Digest · ${digest.date}`,
      message: digest.textMessage,
      status: outcome.status,
      errorMessage: outcome.error || null,
      dedupeKey: force ? `${digestDedupe}:extra:${email}:${Date.now()}` : `${digestDedupe}:extra:${email}`,
    });
    sentCount += 1;
  }

  // Extra configured WhatsApp numbers
  const extraPhones = String(settings.hrDigestWhatsappNumbers || "")
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
  for (const phone of extraPhones) {
    const outcome = await sendWhatsappChannel({
      to: phone,
      message: digest.textMessage,
    });
    await logDelivery({
      userId: null,
      channel: "WHATSAPP",
      eventType: "hr_daily_digest",
      recipient: phone,
      subject: `Daily HR Attendance Digest · ${digest.date}`,
      message: digest.textMessage,
      status: outcome.status,
      errorMessage: outcome.error || null,
      dedupeKey: force ? `${digestDedupe}:extra-wa:${phone}:${Date.now()}` : `${digestDedupe}:extra-wa:${phone}`,
    });
    sentCount += 1;
  }

  return { skipped: false, sentCount, digest };
}

async function emitPendingLeaveReminders() {
  const settings = await loadSettingsPlain();
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayStr = formatDateInTimezone(new Date(), tz);
  const cutoff = new Date(Date.now() - 18 * 60 * 60 * 1000);

  const pendingLeaves = await db.LeaveRequest.findAll({
    where: {
      status: "PENDING",
      createdAt: { [Op.lte]: cutoff },
    },
    include: [
      { model: db.User, as: "user", attributes: ["id", "name", "email", "department", "position", "reportsToId"] },
    ],
  });

  if (!pendingLeaves.length) return 0;

  const prefs = await db.AttendancePreference.findAll({ raw: true });
  const prefByUser = new Map(prefs.map((p) => [Number(p.userId), p]));

  let count = 0;
  for (const leave of pendingLeaves) {
    if (!leave.user) continue;
    const approvers = await resolveApprovalRecipients(leave.user, db.User);
    for (const approver of approvers) {
      const fullApprover = await db.User.findByPk(approver.id, {
        attributes: ["id", "name", "email", "department", "position"],
        raw: true,
      });
      if (!fullApprover) continue;
      await dispatchMultiChannelAlert({
        user: fullApprover,
        pref: prefByUser.get(Number(fullApprover.id)) || null,
        settings,
        eventType: "pending_leave_reminder",
        title: "Pending Leave Approval Reminder",
        message: `${leave.user.name}'s ${leave.leaveType.toLowerCase()} leave (${leave.startDate} to ${leave.endDate}, ${leave.totalDays}d) is awaiting your approval.`,
        link: "/dashboard/team-attendance",
        dedupeKey: `pending-leave-reminder:${leave.id}:${todayStr}:${fullApprover.id}`,
      });
      count += 1;
    }
  }
  return count;
}

module.exports = {
  buildDailyHrDigest,
  sendDailyHrDigest,
  emitPendingLeaveReminders,
};
