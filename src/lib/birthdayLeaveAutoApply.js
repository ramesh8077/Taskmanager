const { Op } = require("sequelize");
const db = require("../models");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  isWorkingDay,
  buildBirthdayOccurrencesForMonth,
  resolveApprovalRecipients,
} = require("./attendanceHelpers");
const { notifyLeaveSubmitted } = require("./leaveNotifications");

function addDaysToDateStr(dateStr, days) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Automatically submits a PERSONAL FULL_DAY leave request 1 day before an active
 * employee's birthday when birthdayHolidayEnabled is active and tomorrow is a working day.
 */
async function autoApplyUpcomingBirthdayLeaves({ now = new Date() } = {}) {
  const settingRow = await db.AttendanceSetting.findOne({ order: [["id", "ASC"]] });
  const settings = settingRow ? settingRow.get({ plain: true }) : { ...DEFAULT_SETTINGS };

  if (settings.birthdayHolidayEnabled === false) {
    return { applied: 0, skippedReason: "BIRTHDAY_HOLIDAY_DISABLED" };
  }

  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayStr = formatDateInTimezone(now, tz);
  const tomorrowStr = addDaysToDateStr(todayStr, 1);

  const holidays = await db.AttendanceHoliday.findAll({
    where: { holidayDate: tomorrowStr, isOptional: false },
    attributes: ["holidayDate"],
    raw: true,
  });
  const holidaySet = new Set(holidays.map((h) => String(h.holidayDate)));
  const tomorrowWorking = isWorkingDay(
    tomorrowStr,
    settings.workingDays,
    holidaySet,
    settings.secondFourthSaturdayOff !== false
  );
  if (!tomorrowWorking) {
    return { applied: 0, date: tomorrowStr, skippedReason: "NON_WORKING_DAY" };
  }

  const [users, prefs] = await Promise.all([
    db.User.findAll({
      where: { status: "ACTIVE", isActive: true },
      attributes: ["id", "name", "email", "department", "position", "reportsToId"],
      raw: true,
    }),
    db.AttendancePreference.findAll({
      attributes: ["userId", "dateOfBirth"],
      raw: true,
    }),
  ]);

  const dobByUser = new Map(prefs.map((p) => [Number(p.userId), p.dateOfBirth || null]));
  const memberBirthdays = users
    .filter((u) => dobByUser.get(Number(u.id)))
    .map((u) => ({
      userId: Number(u.id),
      name: u.name,
      dateOfBirth: dobByUser.get(Number(u.id)),
    }));

  if (!memberBirthdays.length) {
    return { applied: 0, date: tomorrowStr };
  }

  const occurrences = buildBirthdayOccurrencesForMonth(tomorrowStr.slice(0, 7), memberBirthdays, null)
    .filter((b) => b.dateStr === tomorrowStr);

  if (!occurrences.length) {
    return { applied: 0, date: tomorrowStr };
  }

  const userById = new Map(users.map((u) => [Number(u.id), u]));
  let applied = 0;

  for (const occ of occurrences) {
    const applicant = userById.get(Number(occ.userId));
    if (!applicant) continue;

    const createdOutcome = await db.sequelize.transaction(async (transaction) => {
      const existing = await db.LeaveRequest.findOne({
        where: {
          userId: applicant.id,
          status: { [Op.in]: ["PENDING", "APPROVED"] },
          startDate: { [Op.lte]: tomorrowStr },
          endDate: { [Op.gte]: tomorrowStr },
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (existing) return null;

      const leave = await db.LeaveRequest.create(
        {
          userId: applicant.id,
          leaveType: "PERSONAL",
          durationType: "FULL_DAY",
          startDate: tomorrowStr,
          endDate: tomorrowStr,
          totalDays: 1,
          reason: `Automated Birthday Leave (${tomorrowStr})`,
        },
        { transaction }
      );

      const recipients = await resolveApprovalRecipients(applicant, db.User, transaction);
      const notifications = recipients.map((recipient) => ({
        userId: recipient.id,
        type: "leave_request",
        title: "Automated Birthday Leave Submitted",
        message: `${applicant.name}'s birthday leave for tomorrow (${tomorrowStr}) has been automatically submitted.`,
        link: "/dashboard/team-attendance",
        dedupeKey: `birthday-leave-auto:${leave.id}:${recipient.id}`,
      }));

      notifications.push({
        userId: applicant.id,
        type: "leave_request",
        title: "Birthday Leave Auto-Applied",
        message: `Your birthday leave for tomorrow (${tomorrowStr}) was automatically submitted for approval.`,
        link: "/dashboard/attendance",
        dedupeKey: `birthday-leave-self:${leave.id}:${applicant.id}`,
      });

      await db.Notification.bulkCreate(notifications, { transaction, ignoreDuplicates: true });
      return { leave: leave.get({ plain: true }), recipients };
    });

    if (createdOutcome) {
      applied += 1;
      await notifyLeaveSubmitted({
        applicant,
        leave: createdOutcome.leave,
        recipients: createdOutcome.recipients,
        settings,
      });
    }
  }

  return { applied, date: tomorrowStr };
}

module.exports = {
  autoApplyUpcomingBirthdayLeaves,
};
