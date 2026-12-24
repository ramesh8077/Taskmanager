const { Op } = require("sequelize");
const db = require("../models");
const { can } = require("../lib/rbac");
const { isManager } = require("../lib/permissions");
const { visibleUserIds } = require("../lib/queryFilters");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  countLeaveDays,
  enumerateDateRange,
  isWorkingDay,
  buildBirthdayOccurrencesForMonth,
  resolveApprovalRecipients,
} = require("../lib/attendanceHelpers");
const { dispatchMultiChannelAlert, sendEmailChannel, logDelivery } = require("../lib/notificationDispatcher");

const { User, AttendanceSetting, AttendancePreference, AttendanceRecord, AttendanceHoliday, LeaveRequest, Notification } = db;

async function loadSettings(transaction) {
  const row = await AttendanceSetting.findOne({ order: [["id", "ASC"]], transaction });
  return row ? row.get({ plain: true }) : { ...DEFAULT_SETTINGS };
}

async function loadRequiredHolidaySet(startDate, endDate, userId, settings, transaction) {
  const holidays = await AttendanceHoliday.findAll({
    where: {
      holidayDate: { [Op.between]: [startDate, endDate] },
      isOptional: false,
    },
    attributes: ["holidayDate"],
    transaction,
    raw: true,
  });
  const set = new Set(holidays.map((h) => String(h.holidayDate)));
  if (settings.birthdayHolidayEnabled !== false && userId) {
    const pref = await AttendancePreference.findByPk(userId, { attributes: ["dateOfBirth"], transaction, raw: true });
    if (pref?.dateOfBirth) {
      const months = new Set(enumerateDateRange(startDate, endDate).map((d) => d.slice(0, 7)));
      for (const m of months) {
        for (const b of buildBirthdayOccurrencesForMonth(m, [{ userId, name: "Self", dateOfBirth: pref.dateOfBirth }], userId)) {
          if (b.dateStr >= startDate && b.dateStr <= endDate) set.add(b.dateStr);
        }
      }
    }
  }
  return set;
}

async function computeBalances(userId, year, settings, transaction) {
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayDate = formatDateInTimezone(new Date(), tz);
  const currentYear = Number(todayDate.slice(0, 4));
  const currentMonth = Number(todayDate.slice(5, 7));

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const [requests, userRecord] = await Promise.all([
    LeaveRequest.findAll({
      where: {
        userId,
        status: { [Op.in]: ["APPROVED", "PENDING"] },
        startDate: { [Op.between]: [yearStart, yearEnd] },
      },
      attributes: ["leaveType", "totalDays", "status", "startDate"],
      transaction,
      raw: true,
    }),
    User.findByPk(userId, {
      attributes: ["id", "createdAt"],
      transaction,
      raw: true,
    }).catch(() => null),
  ]);

  const annualSick = Number(settings.sickLeaveQuota ?? DEFAULT_SETTINGS.sickLeaveQuota ?? 0);
  const annualCasual = Number(settings.casualLeaveQuota ?? DEFAULT_SETTINGS.casualLeaveQuota ?? 0);
  const baseEarned = Number(settings.earnedLeaveQuota ?? DEFAULT_SETTINGS.earnedLeaveQuota ?? 0);
  const monthlyCasual = Number((annualCasual / 12).toFixed(2));

  const used = { SICK: 0, CASUAL: 0, EARNED: 0, PERSONAL: 0, OTHER: 0 };
  const pending = { SICK: 0, CASUAL: 0, EARNED: 0, PERSONAL: 0, OTHER: 0 };
  const approvedCasualByMonth = {};
  const pendingCasualByMonth = {};

  for (const row of requests) {
    const days = Number(row.totalDays || 0);
    if (row.status === "APPROVED") {
      used[row.leaveType] = Number(((used[row.leaveType] || 0) + days).toFixed(1));
      if (row.leaveType === "CASUAL" && row.startDate) {
        const m = Number(String(row.startDate).slice(5, 7));
        if (m >= 1 && m <= 12) {
          approvedCasualByMonth[m] = Number(((approvedCasualByMonth[m] || 0) + days).toFixed(2));
        }
      }
    }
    if (row.status === "PENDING") {
      pending[row.leaveType] = Number(((pending[row.leaveType] || 0) + days).toFixed(1));
      if (row.leaveType === "CASUAL" && row.startDate) {
        const m = Number(String(row.startDate).slice(5, 7));
        if (m >= 1 && m <= 12) {
          pendingCasualByMonth[m] = Number(((pendingCasualByMonth[m] || 0) + days).toFixed(2));
        }
      }
    }
  }

  let firstEligibleMonth = 1;
  if (userRecord?.createdAt) {
    const joinedDate = formatDateInTimezone(userRecord.createdAt, tz);
    const joinedYear = Number(joinedDate.slice(0, 4));
    const joinedMonth = Number(joinedDate.slice(5, 7));
    if (joinedYear > year) firstEligibleMonth = 13;
    else if (joinedYear === year) firstEligibleMonth = joinedMonth;
  }

  const lastCompletedMonth =
    year < currentYear ? 12 : year === currentYear ? currentMonth - 1 : 0;

  let autoEarnedAccrued = 0;
  let completedMonthsCount = 0;
  if (monthlyCasual > 0 && lastCompletedMonth >= firstEligibleMonth) {
    for (let m = firstEligibleMonth; m <= lastCompletedMonth; m += 1) {
      const taken = approvedCasualByMonth[m] || 0;
      const unused = Math.max(0, Number((monthlyCasual - taken).toFixed(2)));
      autoEarnedAccrued = Number((autoEarnedAccrued + unused).toFixed(2));
      completedMonthsCount += 1;
    }
  }

  const hasCurrentMonthCasual =
    monthlyCasual > 0 &&
    year === currentYear &&
    firstEligibleMonth <= currentMonth;
  const casualUsedThisMonth = Number((approvedCasualByMonth[currentMonth] || 0).toFixed(1));
  const casualPendingThisMonth = Number((pendingCasualByMonth[currentMonth] || 0).toFixed(1));
  const casualQuotaForPeriod = hasCurrentMonthCasual ? Number(monthlyCasual.toFixed(1)) : 0;
  const casualRemaining = hasCurrentMonthCasual
    ? Math.max(0, Number((monthlyCasual - casualUsedThisMonth).toFixed(1)))
    : 0;

  const totalEarnedQuota = Number((baseEarned + autoEarnedAccrued).toFixed(1));
  const earnedRemaining = Math.max(0, Number((totalEarnedQuota - used.EARNED).toFixed(1)));

  return {
    year,
    configured: Boolean(annualSick > 0 || annualCasual > 0 || baseEarned > 0),
    quotas: {
      SICK: Number(annualSick.toFixed(1)),
      CASUAL: casualQuotaForPeriod,
      EARNED: totalEarnedQuota,
    },
    annualQuotas: {
      SICK: Number(annualSick.toFixed(1)),
      CASUAL: Number(annualCasual.toFixed(1)),
      EARNED_BASE: Number(baseEarned.toFixed(1)),
    },
    monthlyCasualQuota: monthlyCasual,
    autoEarnedAccrued: Number(autoEarnedAccrued.toFixed(1)),
    earnedFromMonthsCount: completedMonthsCount,
    approvedCasualByMonth,
    pendingCasualByMonth,
    used: {
      ...used,
      CASUAL: casualUsedThisMonth,
      CASUAL_YEARLY: used.CASUAL,
    },
    pending: {
      ...pending,
      CASUAL: casualPendingThisMonth,
      CASUAL_YEARLY: pending.CASUAL,
    },
    remaining: {
      SICK: Math.max(0, Number((annualSick - used.SICK).toFixed(1))),
      CASUAL: casualRemaining,
      EARNED: earnedRemaining,
    },
  };
}

async function listLeavesAndBalance(req, res) {
  try {
    const settings = await loadSettings();
    const todayDate = formatDateInTimezone(new Date(), settings.timezone);
    const { status, scope, year } = req.validatedQuery || {};
    const targetYear = year || Number(todayDate.slice(0, 4));
    const isTeamScope = scope === "team";

    if (isTeamScope && !can(req.user, "leave:approve") && !can(req.user, "attendance:view:team")) {
      return res.status(403).json({ success: false, message: "You do not have permission to view team leaves." });
    }

    const where = {};
    if (status && status !== "ALL") {
      where.status = status;
    }

    if (isTeamScope) {
      const visible = await visibleUserIds(User, req.user, { includeSelf: false });
      if (!visible.length && !isManager(req.user)) {
        const balances = await computeBalances(req.user.id, targetYear, settings);
        return res.status(200).json({ success: true, data: { balances, leaves: [] } });
      }
      where.userId = isManager(req.user)
        ? { [Op.ne]: req.user.id }
        : { [Op.in]: visible };
    } else {
      where.userId = req.user.id;
    }

    const [balances, leaves] = await Promise.all([
      computeBalances(req.user.id, targetYear, settings),
      LeaveRequest.findAll({
        where,
        include: [
          { model: User, as: "user", attributes: ["id", "name", "email", "department", "position", "employeeId"] },
          { model: User, as: "reviewer", attributes: ["id", "name", "position"] },
        ],
        order: [["createdAt", "DESC"]],
        limit: 100,
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: { balances, leaves },
    });
  } catch (error) {
    console.error("List leaves error:", error);
    return res.status(500).json({ success: false, message: "Unable to load leave records." });
  }
}

async function applyLeave(req, res) {
  try {
    const { startDate, endDate, leaveType, durationType, reason } = req.body;
    const outcome = await db.sequelize.transaction(async (transaction) => {
      const settings = await loadSettings(transaction);
      const holidaySet = await loadRequiredHolidaySet(startDate, endDate, req.user.id, settings, transaction);
      const totalDays = countLeaveDays(
        startDate,
        endDate,
        durationType,
        settings.workingDays,
        holidaySet,
        settings.secondFourthSaturdayOff !== false
      );
      if (totalDays <= 0) {
        return { error: "NO_WORKING_DAYS" };
      }

      const overlap = await LeaveRequest.findOne({
        where: {
          userId: req.user.id,
          status: { [Op.in]: ["PENDING", "APPROVED"] },
          startDate: { [Op.lte]: endDate },
          endDate: { [Op.gte]: startDate },
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (overlap) {
        return { error: "OVERLAP" };
      }

      const year = Number(startDate.slice(0, 4));
      const targetMonth = Number(startDate.slice(5, 7));
      const balances = await computeBalances(req.user.id, year, settings, transaction);
      if (leaveType === "CASUAL") {
        const usedInTargetMonth = Number(balances.approvedCasualByMonth?.[targetMonth] || 0);
        const pendingInTargetMonth = Number(balances.pendingCasualByMonth?.[targetMonth] || 0);
        const available = Number(balances.monthlyCasualQuota || 0) - usedInTargetMonth - pendingInTargetMonth;
        if (totalDays > Math.max(0, Number(available.toFixed(2)))) {
          return { error: "INSUFFICIENT_BALANCE", available: Math.max(0, Number(available.toFixed(1))) };
        }
      } else if (leaveType === "SICK" || leaveType === "EARNED") {
        const available = Number(balances.remaining[leaveType] || 0) - Number(balances.pending[leaveType] || 0);
        if (totalDays > available) {
          return { error: "INSUFFICIENT_BALANCE", available: Math.max(0, available) };
        }
      }

      const created = await LeaveRequest.create(
        {
          userId: req.user.id,
          leaveType,
          durationType,
          startDate,
          endDate,
          totalDays,
          reason,
        },
        { transaction }
      );

      const recipients = await resolveApprovalRecipients(req.user, User, transaction);
      if (recipients.length) {
        await Notification.bulkCreate(
          recipients.map((recipient) => ({
            userId: recipient.id,
            type: "leave_request",
            title: "Leave application submitted",
            message: `${req.user.name} applied for ${totalDays} day(s) of ${leaveType.toLowerCase()} leave (${startDate} to ${endDate}).`,
            link: "/dashboard/team-attendance",
            dedupeKey: `leave-request:${created.id}:${recipient.id}`,
          })),
          { transaction, ignoreDuplicates: true }
        );
      }

      return { leave: created, recipients, settings };
    });

    if (outcome?.error === "NO_WORKING_DAYS") {
      return res.status(400).json({
        success: false,
        message: "Selected dates do not include any configured working days.",
      });
    }
    if (outcome?.error === "OVERLAP") {
      return res.status(409).json({
        success: false,
        message: "You already have a pending or approved leave overlapping these dates.",
      });
    }
    if (outcome?.error === "INSUFFICIENT_BALANCE") {
      return res.status(400).json({
        success: false,
        message: `Insufficient ${leaveType.toLowerCase()} leave balance (${outcome.available} day(s) available).`,
      });
    }

    const tasks = [];

    if (outcome?.recipients?.length) {
      tasks.push(
        ...outcome.recipients.map(async (recipient) => {
          const pref = await AttendancePreference.findByPk(recipient.id, { raw: true });
          return dispatchMultiChannelAlert({
            user: recipient,
            pref,
            settings: outcome.settings,
            eventType: "leave_request",
            title: "Leave application submitted",
            message: `${req.user.name} applied for ${outcome.leave.totalDays} day(s) of ${leaveType.toLowerCase()} leave (${startDate} to ${endDate}).`,
            link: "/dashboard/team-attendance",
            dedupeKey: `leave-request-ext:${outcome.leave.id}:${recipient.id}`,
            channels: ["EMAIL", "WHATSAPP"],
          });
        })
      );
    }

    const leaveAdminEmails = String(
      process.env.LEAVE_NOTIFICATION_EMAIL || process.env.WORK_REPORT_EMAIL || ""
    )
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const recipientEmails = new Set(
      (outcome?.recipients || []).map((r) => String(r.email || "").trim().toLowerCase()).filter(Boolean)
    );
    const applicantEmail = String(req.user.email || "").trim();
    const dynamicFrom = applicantEmail ? `${req.user.name} (${req.user.position}) <${applicantEmail}>` : null;
    const leaveSubject = `[TaskManager] Leave Application · ${req.user.name} (${outcome.leave.totalDays}d ${leaveType})`;
    const leaveReviewUrl = `${(process.env.APP_URL || process.env.FRONTEND_URL || "").replace(/\/+$/, "")}/dashboard/team-attendance`;
    const applicantPosition = req.user.position || "Member";
    const applicantDepartment = req.user.department || "General";
    const leaveText = [
      `Dear ${process.env.WORK_REPORT_ADMIN_NAME || "Kanika Mam"},`,
      ``,
      `I hope you are doing well.`,
      ``,
      `I have submitted a leave application for your review. The details are as follows:`,
      ``,
      `Employee: ${req.user.name} (${applicantPosition} · ${applicantDepartment})`,
      `Email: ${applicantEmail || "N/A"}`,
      `Leave Type: ${leaveType}`,
      `Duration: ${durationType}`,
      `Dates: ${startDate} to ${endDate} (${outcome.leave.totalDays} day(s))`,
      `Reason: ${reason || "No reason provided"}`,
      ``,
      `You can review the request in Team Attendance:`,
      leaveReviewUrl,
      ``,
      `I kindly request you to review and approve my leave.`,
      ``,
      `Thank you.`,
      ``,
      `Best regards,`,
      `${req.user.name}`,
      `${applicantPosition}, ${applicantDepartment}`,
    ].join("\n");

    for (const targetEmail of leaveAdminEmails) {
      if (recipientEmails.has(targetEmail.toLowerCase())) continue;
      tasks.push(
        (async () => {
          const emailOutcome = await sendEmailChannel({
            to: targetEmail,
            from: dynamicFrom,
            replyTo: applicantEmail || null,
            subject: leaveSubject,
            text: leaveText,
          });
          await logDelivery({
            userId: req.user.id,
            channel: "EMAIL",
            eventType: "leave_request",
            recipient: targetEmail,
            subject: leaveSubject,
            message: leaveText,
            status: emailOutcome.status,
            errorMessage: emailOutcome.error || null,
            dedupeKey: `leave-request-admin:${outcome.leave.id}:${targetEmail.toLowerCase()}`,
            metadata: {
              leaveId: outcome.leave.id,
              userId: req.user.id,
              from: applicantEmail || undefined,
              leaveType,
              startDate,
              endDate,
              totalDays: outcome.leave.totalDays,
            },
          });
        })()
      );
    }

    if (tasks.length) {
      await Promise.allSettled(tasks).catch((err) =>
        console.error("Leave apply external alert failed:", err.message)
      );
    }

    return res.status(201).json({
      success: true,
      message: "Leave application submitted.",
      data: { leave: outcome.leave },
    });
  } catch (error) {
    console.error("Apply leave error:", error);
    return res.status(500).json({ success: false, message: "Unable to submit leave application." });
  }
}

async function reviewLeave(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const { decision, reviewNote } = req.body;

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const leave = await LeaveRequest.findByPk(id, {
        include: [{ model: User, as: "user", attributes: ["id", "name", "email", "department", "position", "reportsToId"] }],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!leave) return { error: "NOT_FOUND" };
      if (leave.status !== "PENDING") return { error: "ALREADY_REVIEWED" };

      const isSelf = Number(leave.userId) === Number(req.user.id);
      if (isSelf && !(isManager(req.user) && !req.user.reportsToId)) {
        return { error: "SELF_APPROVAL_FORBIDDEN" };
      }

      if (!isManager(req.user)) {
        const visible = await visibleUserIds(User, req.user, { includeSelf: false });
        if (!visible.includes(Number(leave.userId))) {
          return { error: "FORBIDDEN" };
        }
      }

      const settings = await loadSettings(transaction);

      if (decision === "APPROVED") {
        const year = Number(String(leave.startDate).slice(0, 4));
        const targetMonth = Number(String(leave.startDate).slice(5, 7));
        const balances = await computeBalances(leave.userId, year, settings, transaction);
        if (leave.leaveType === "CASUAL") {
          const usedInTargetMonth = Number(balances.approvedCasualByMonth?.[targetMonth] || 0);
          const available = Math.max(0, Number((Number(balances.monthlyCasualQuota || 0) - usedInTargetMonth).toFixed(2)));
          if (Number(leave.totalDays) > available) {
            return { error: "INSUFFICIENT_BALANCE" };
          }
        } else if (leave.leaveType === "SICK" || leave.leaveType === "EARNED") {
          if (Number(leave.totalDays) > Number(balances.remaining[leave.leaveType] || 0)) {
            return { error: "INSUFFICIENT_BALANCE" };
          }
        }

        const holidaySet = await loadRequiredHolidaySet(leave.startDate, leave.endDate, leave.userId, settings, transaction);
        const dates = enumerateDateRange(leave.startDate, leave.endDate).filter((dateStr) =>
          isWorkingDay(dateStr, settings.workingDays, holidaySet, settings.secondFourthSaturdayOff !== false)
        );
        const markStatus = leave.durationType === "HALF_DAY" ? "HALF_DAY" : "LEAVE";

        for (const dateStr of dates) {
          const existing = await AttendanceRecord.findOne({
            where: { userId: leave.userId, attendanceDate: dateStr },
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
          if (existing) {
            await existing.update(
              {
                status: markStatus,
                notes: leave.reason,
                updatedById: req.user.id,
              },
              { transaction }
            );
          } else {
            await AttendanceRecord.create(
              {
                userId: leave.userId,
                attendanceDate: dateStr,
                status: markStatus,
                totalMinutes: 0,
                notes: leave.reason,
                updatedById: req.user.id,
              },
              { transaction }
            );
          }
        }
      }

      await leave.update(
        {
          status: decision,
          reviewedById: req.user.id,
          reviewNote: reviewNote || null,
          reviewedAt: new Date(),
        },
        { transaction }
      );

      await Notification.create(
        {
          userId: leave.userId,
          type: "leave_reviewed",
          title: `Leave request ${decision.toLowerCase()}`,
          message: `Your leave request (${leave.startDate} to ${leave.endDate}) was ${decision.toLowerCase()} by ${req.user.name}.`,
          link: "/dashboard/attendance",
          dedupeKey: `leave-reviewed:${leave.id}:${leave.userId}`,
        },
        { transaction }
      );

      return { leave, settings };
    });

    if (outcome?.error === "NOT_FOUND") {
      return res.status(404).json({ success: false, message: "Leave application not found." });
    }
    if (outcome?.error === "ALREADY_REVIEWED") {
      return res.status(409).json({ success: false, message: "This leave application has already been reviewed." });
    }
    if (outcome?.error === "SELF_APPROVAL_FORBIDDEN" || outcome?.error === "FORBIDDEN") {
      return res.status(403).json({ success: false, message: "You do not have permission to review this leave." });
    }
    if (outcome?.error === "INSUFFICIENT_BALANCE") {
      return res.status(409).json({ success: false, message: "Employee no longer has enough leave balance." });
    }

    if (outcome?.leave?.user) {
      AttendancePreference.findByPk(outcome.leave.userId, { raw: true })
        .then((pref) =>
          dispatchMultiChannelAlert({
            user: outcome.leave.user,
            pref,
            settings: outcome.settings,
            eventType: "leave_reviewed",
            title: `Leave request ${decision.toLowerCase()}`,
            message: `Your leave request (${outcome.leave.startDate} to ${outcome.leave.endDate}) was ${decision.toLowerCase()} by ${req.user.name}.`,
            link: "/dashboard/attendance",
            dedupeKey: `leave-reviewed-ext:${outcome.leave.id}:${outcome.leave.userId}`,
            channels: ["EMAIL", "WHATSAPP"],
          })
        )
        .catch((err) => console.error("Leave review external alert failed:", err.message));
    }

    return res.status(200).json({
      success: true,
      message: `Leave application ${decision.toLowerCase()}.`,
      data: { leave: outcome.leave },
    });
  } catch (error) {
    console.error("Review leave error:", error);
    return res.status(500).json({ success: false, message: "Unable to review leave application." });
  }
}

async function cancelLeave(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const leave = await LeaveRequest.findOne({
      where: { id, userId: req.user.id },
    });
    if (!leave) {
      return res.status(404).json({ success: false, message: "Leave application not found." });
    }
    if (leave.status !== "PENDING") {
      return res.status(409).json({ success: false, message: "Only pending leave applications can be cancelled." });
    }
    await leave.update({ status: "CANCELLED" });
    return res.status(200).json({
      success: true,
      message: "Leave application cancelled.",
      data: { leave },
    });
  } catch (error) {
    console.error("Cancel leave error:", error);
    return res.status(500).json({ success: false, message: "Unable to cancel leave application." });
  }
}

module.exports = {
  computeBalances,
  listLeavesAndBalance,
  applyLeave,
  reviewLeave,
  cancelLeave,
};
