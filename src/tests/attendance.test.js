const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../models");
const attendanceController = require("../controllers/attendanceController");
const leaveController = require("../controllers/leaveController");
const { permissionsForPosition } = require("../lib/permissions");
const { shouldSendPushForNotification } = require("../lib/pushNotifications");
const {
  findTodaysCelebrations,
  buildCelebrationMessage,
  postDailyCelebrationsToChat,
} = require("../lib/celebrations");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  formatTimeInTimezone,
  parseLocalTimeToUtc,
  isSecondOrFourthSaturday,
  getSecondAndFourthSaturdays,
  buildBirthdayOccurrencesForMonth,
  countLeaveDays,
  resolveEffectiveRules,
  isLateCheckIn,
  isEarlyCheckOut,
  capDailyMinutes,
  computeMergedWorkMinutes,
  computeOvertimeAndDeficit,
  computeLateByMinutes,
  summarizeWorkModes,
  evaluateLateCover,
  isSessionStaleAcrossDay,
  isOfficeIpVerified,
  computeAttendanceStats,
  escapeCsvCell,
} = require("../lib/attendanceHelpers");
const {
  createCorrectionBody,
  createLeaveBody,
  updateAttendanceSettingsBody,
  createHolidayBody,
  createShiftBody,
} = require("../validators/attendanceSchemas");

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    sent: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.sent = payload;
      return this;
    },
  };
}

test("attendanceHelpers converts Asia/Kolkata times, detects late/early-out, and verifies office IPs", () => {
  const onTimeUtc = parseLocalTimeToUtc("2026-11-30", "09:45:00", "Asia/Kolkata");
  const lateUtc = parseLocalTimeToUtc("2026-11-30", "09:46:00", "Asia/Kolkata");
  const earlyOutUtc = parseLocalTimeToUtc("2026-11-30", "17:10:00", "Asia/Kolkata");
  const onTimeOutUtc = parseLocalTimeToUtc("2026-11-30", "17:30:00", "Asia/Kolkata");

  assert.equal(formatDateInTimezone(onTimeUtc, "Asia/Kolkata"), "2026-11-30");
  assert.equal(formatTimeInTimezone(onTimeUtc, "Asia/Kolkata"), "09:45:00");
  assert.equal(isLateCheckIn(onTimeUtc, DEFAULT_SETTINGS), false);
  assert.equal(isLateCheckIn(lateUtc, DEFAULT_SETTINGS), true);
  assert.equal(isEarlyCheckOut(earlyOutUtc, DEFAULT_SETTINGS), true);
  assert.equal(isEarlyCheckOut(onTimeOutUtc, DEFAULT_SETTINGS), false);

  assert.equal(capDailyMinutes(600, 8), 480);
  assert.deepEqual(computeOvertimeAndDeficit(540, 8), { overtimeMinutes: 60, deficitMinutes: 0 });
  assert.deepEqual(computeOvertimeAndDeficit(420, 8), { overtimeMinutes: 0, deficitMinutes: 60 });
  assert.equal(isOfficeIpVerified("192.168.1.42", "203.0.113.10, 192.168.1.*"), true);
  assert.equal(isOfficeIpVerified("10.0.0.5", "203.0.113.10, 192.168.1.*"), false);
  assert.equal(escapeCsvCell("=CMD()"), "\"'=CMD()\"");
});

test("resolveEffectiveRules prefers assigned shift, then department shift, then workspace defaults", () => {
  const deptShift = { id: 2, name: "Tech Shift", startTime: "10:00", endTime: "18:30", lateGraceMinutes: 10, dailyHoursCap: 8.5 };
  const userShift = { id: 3, name: "Night Shift", startTime: "20:00", endTime: "04:00", lateGraceMinutes: 5, dailyHoursCap: 8 };

  assert.equal(resolveEffectiveRules(DEFAULT_SETTINGS, null, null).officeStartTime, "09:30");
  assert.equal(resolveEffectiveRules(DEFAULT_SETTINGS, null, deptShift).officeStartTime, "10:00");
  assert.equal(resolveEffectiveRules(DEFAULT_SETTINGS, userShift, deptShift).shiftName, "Night Shift");
});

test("2nd/4th Saturday detection, birthday mapping, and festival schemas work accurately", () => {
  // Nov 2026: Saturdays are Nov 7 (1st), Nov 14 (2nd), Nov 21 (3rd), Nov 28 (4th)
  assert.equal(isSecondOrFourthSaturday("2026-11-07"), false);
  assert.equal(isSecondOrFourthSaturday("2026-11-14"), true);
  assert.equal(isSecondOrFourthSaturday("2026-11-21"), false);
  assert.equal(isSecondOrFourthSaturday("2026-11-28"), true);

  const sats = getSecondAndFourthSaturdays("2026-11");
  assert.deepEqual(sats.map((s) => s.holidayDate), ["2026-11-14", "2026-11-28"]);

  // Even on Mon-Sat schedule, 2nd & 4th Saturdays are excluded when secondFourthSaturdayOff is true
  assert.equal(countLeaveDays("2026-11-14", "2026-11-14", "FULL_DAY", "1,2,3,4,5,6", null, true), 0);
  assert.equal(countLeaveDays("2026-11-21", "2026-11-21", "FULL_DAY", "1,2,3,4,5,6", null, true), 1);

  const birthdays = buildBirthdayOccurrencesForMonth(
    "2026-11",
    [
      { userId: 1, name: "Ramesh", department: "Development", dateOfBirth: "1998-11-30" },
      { userId: 2, name: "Anita", department: "HR", dateOfBirth: "1995-12-05" },
    ],
    1
  );
  assert.equal(birthdays.length, 1);
  assert.equal(birthdays[0].dateStr, "2026-11-30");
  assert.equal(birthdays[0].isSelf, true);

  assert.equal(
    createHolidayBody.safeParse({ holidayDate: "2026-11-08", name: "Diwali", holidayType: "FESTIVAL" }).success,
    true
  );
});

test("countLeaveDays excludes weekends and required holidays", () => {
  const holidays = new Set(["2026-11-27"]);
  assert.equal(countLeaveDays("2026-11-30", "2026-11-30", "FULL_DAY", "1,2,3,4,5", holidays), 1);
  assert.equal(countLeaveDays("2026-11-26", "2026-11-30", "FULL_DAY", "1,2,3,4,5", holidays), 2);
  assert.equal(countLeaveDays("2026-11-27", "2026-11-27", "HALF_DAY", "1,2,3,4,5", holidays), 0);
  assert.equal(countLeaveDays("2026-11-30", "2026-11-30", "HALF_DAY", "1,2,3,4,5", holidays), 0.5);
});

test("computeAttendanceStats accounts for holidays, overtime, breaks, comp-offs, and late penalties", () => {
  const onTime = parseLocalTimeToUtc("2026-11-27", "09:30:00", "Asia/Kolkata");
  const late = parseLocalTimeToUtc("2026-11-30", "10:15:00", "Asia/Kolkata");

  const stats = computeAttendanceStats({
    records: [
      {
        attendanceDate: "2026-11-27",
        status: "PRESENT",
        firstCheckInAt: onTime,
        totalMinutes: 540,
        breakMinutes: 30,
        overtimeMinutes: 60,
        isEarlyOut: false,
        isCompOffEligible: true,
      },
      {
        attendanceDate: "2026-11-30",
        status: "LATE",
        firstCheckInAt: late,
        totalMinutes: 120,
        breakMinutes: 15,
        overtimeMinutes: 0,
        isEarlyOut: true,
        isCompOffEligible: false,
      },
    ],
    monthStr: "2026-11",
    settings: { ...DEFAULT_SETTINGS, workingDays: "1,2,3,4,5", lateToHalfDayThreshold: 1 },
    todayDateStr: "2026-11-30",
    pendingRequestsCount: 2,
    holidayDates: ["2026-11-26"],
  });

  assert.equal(stats.totalWorkingDays, 20);
  assert.equal(stats.holidaysCount, 1);
  assert.equal(stats.totalOvertimeMinutes, 60);
  assert.equal(stats.totalBreakMinutes, 45);
  assert.equal(stats.earlyOutCount, 1);
  assert.equal(stats.compOffEarned, 1);
  assert.equal(stats.latePenaltyHalfDays, 1);
  assert.equal(stats.totalWeeklyHours, 10);
});

test("attendanceSchemas validate corrections, leaves, settings, holidays, and shifts", () => {
  assert.equal(
    createCorrectionBody.safeParse({
      attendanceDate: "2026-11-30",
      correctionType: "MISSED_CHECK_IN",
      requestedCheckIn: "09:30",
      reason: "Forgot morning punch",
    }).success,
    true
  );

  assert.equal(
    createLeaveBody.safeParse({
      startDate: "2026-11-30",
      endDate: "2026-12-01",
      leaveType: "SICK",
      durationType: "HALF_DAY",
      reason: "Doctor visit",
    }).success,
    false
  );

  assert.equal(
    updateAttendanceSettingsBody.safeParse({
      officeStartTime: "09:30",
      officeEndTime: "17:30",
      lateGraceMinutes: 15,
      dailyHoursCap: 8,
      timezone: "Asia/Kolkata",
      workingDays: "1,2,3,4,5",
      sickLeaveQuota: 10,
      casualLeaveQuota: 15,
      earnedLeaveQuota: 20,
      lateToHalfDayThreshold: 3,
      allowedOfficeIps: "192.168.1.*",
      missedCheckoutReminderMinutes: 60,
    }).success,
    true
  );

  assert.equal(
    createHolidayBody.safeParse({ holidayDate: "2026-12-25", name: "Christmas", holidayType: "PUBLIC" }).success,
    true
  );

  assert.equal(
    createShiftBody.safeParse({ name: "Evening", startTime: "14:00", endTime: "22:00", lateGraceMinutes: 10, dailyHoursCap: 8 }).success,
    true
  );
});

test("attendance permissions restrict admin/manual controls away from employees and interns", () => {
  const empPerms = permissionsForPosition({ position: "EMPLOYEE" }, []);
  assert.ok(empPerms.includes("attendance:view:own"));
  assert.ok(!empPerms.includes("attendance:manage:any"));
  assert.ok(!empPerms.includes("attendance:settings:manage"));

  const mgrPerms = permissionsForPosition({ position: "MANAGER" }, []);
  assert.ok(mgrPerms.includes("attendance:manage:any"));
  assert.ok(mgrPerms.includes("attendance:settings:manage"));
  assert.equal(shouldSendPushForNotification("missed_checkout_reminder"), true);
});

test("checkIn and break start/end transition WORK and BREAK sessions cleanly", async () => {
  const origTx = db.sequelize.transaction;
  const origSetting = db.AttendanceSetting.findOne;
  const origPref = db.AttendancePreference.findByPk;
  const origPrefFindAll = db.AttendancePreference.findAll;
  const origShiftFindOne = db.AttendanceShift.findOne;
  const origHolidayFindOne = db.AttendanceHoliday.findOne;
  const origSessionFindOne = db.AttendanceSession.findOne;
  const origSessionFindAll = db.AttendanceSession.findAll;
  const origSessionCreate = db.AttendanceSession.create;
  const origRecordFindOne = db.AttendanceRecord.findOne;
  const origRecordFindByPk = db.AttendanceRecord.findByPk;
  const origRecordCreate = db.AttendanceRecord.create;

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, casualLeaveQuota: 12 }),
    });
    db.AttendancePreference.findByPk = async () => null;
    db.AttendancePreference.findAll = async () => [];
    db.AttendanceShift.findOne = async () => null;
    db.AttendanceHoliday.findOne = async () => null;

    const sessions = [];
    const record = {
      id: 55,
      status: "PRESENT",
      workMode: "WFH",
      firstCheckInAt: new Date(Date.now() - 30 * 60000),
      lastCheckOutAt: null,
      totalMinutes: 0,
      breakMinutes: 0,
      async update(payload) {
        Object.assign(this, payload);
      },
    };

    const workSession = {
      id: 1,
      attendanceRecordId: 55,
      userId: 7,
      sessionType: "WORK",
      workMode: "WFH",
      checkInAt: record.firstCheckInAt,
      checkOutAt: null,
      durationMinutes: 0,
      source: "MANUAL",
      async update(payload) {
        Object.assign(this, payload);
      },
    };
    sessions.push(workSession);

    db.AttendanceSession.findOne = async ({ where }) => {
      if (where.sessionType === "BREAK") {
        return sessions.find((s) => s.sessionType === "BREAK" && !s.checkOutAt) || null;
      }
      return sessions.find((s) => !s.checkOutAt) || null;
    };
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
    db.AttendanceRecord.create = async () => record;

    // Start break
    const breakRes = createMockRes();
    await attendanceController.startBreak(
      { user: { id: 7, department: "Development" }, body: { breakLabel: "LUNCH" } },
      breakRes
    );
    assert.equal(breakRes.statusCode, 200);
    assert.equal(breakRes.body.data.isOnBreak, true);
    assert.equal(breakRes.body.data.activeBreakLabel, "LUNCH");

    // End break
    const endRes = createMockRes();
    await attendanceController.endBreak({ user: { id: 7, department: "Development" } }, endRes);
    assert.equal(endRes.statusCode, 200);
    assert.equal(endRes.body.data.isOnBreak, false);
    assert.equal(endRes.body.data.isCheckedIn, true);
    assert.equal(sessions.length, 3);
  } finally {
    db.sequelize.transaction = origTx;
    db.AttendanceSetting.findOne = origSetting;
    db.AttendancePreference.findByPk = origPref;
    db.AttendancePreference.findAll = origPrefFindAll;
    db.AttendanceShift.findOne = origShiftFindOne;
    db.AttendanceHoliday.findOne = origHolidayFindOne;
    db.AttendanceSession.findOne = origSessionFindOne;
    db.AttendanceSession.findAll = origSessionFindAll;
    db.AttendanceSession.create = origSessionCreate;
    db.AttendanceRecord.findOne = origRecordFindOne;
    db.AttendanceRecord.findByPk = origRecordFindByPk;
    db.AttendanceRecord.create = origRecordCreate;
  }
});

test("reviewLeave rejects self-approval and approves team leave with attendance update", async () => {
  const origTx = db.sequelize.transaction;
  const origSetting = db.AttendanceSetting.findOne;
  const origPref = db.AttendancePreference.findByPk;
  const origHolidayFindAll = db.AttendanceHoliday.findAll;
  const origLeaveFind = db.LeaveRequest.findByPk;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origUserFindAll = db.User.findAll;
  const origRecordFindOne = db.AttendanceRecord.findOne;
  const origRecordCreate = db.AttendanceRecord.create;
  const origNotifCreate = db.Notification.create;

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, casualLeaveQuota: 12 }),
    });
    db.AttendancePreference.findByPk = async () => null;
    db.AttendanceHoliday.findAll = async () => [];

    db.LeaveRequest.findByPk = async () => ({
      id: 1,
      userId: 5,
      status: "PENDING",
      startDate: "2026-11-30",
      endDate: "2026-11-30",
      leaveType: "CASUAL",
      durationType: "FULL_DAY",
      totalDays: 1,
      reason: "Personal",
    });

    const selfRes = createMockRes();
    await leaveController.reviewLeave(
      {
        params: { id: 1 },
        body: { decision: "APPROVED" },
        user: { id: 5, name: "Lead", position: "TEAM_LEAD", reportsToId: 1 },
      },
      selfRes
    );
    assert.equal(selfRes.statusCode, 403);

    let updatedLeavePayload = null;
    const markedRecords = [];
    let sentNotification = null;

    db.LeaveRequest.findByPk = async () => ({
      id: 2,
      userId: 8,
      status: "PENDING",
      startDate: "2026-11-30",
      endDate: "2026-11-30",
      leaveType: "CASUAL",
      durationType: "FULL_DAY",
      totalDays: 1,
      reason: "Family event",
      async update(payload) {
        updatedLeavePayload = payload;
      },
    });
    db.LeaveRequest.findAll = async () => [];
    db.User.findAll = async () => [{ id: 8 }];
    db.AttendanceRecord.findOne = async () => null;
    db.AttendanceRecord.create = async (payload) => {
      markedRecords.push(payload);
      return payload;
    };
    db.Notification.create = async (payload) => {
      sentNotification = payload;
      return payload;
    };

    const mgrRes = createMockRes();
    await leaveController.reviewLeave(
      {
        params: { id: 2 },
        body: { decision: "APPROVED", reviewNote: "Approved" },
        user: { id: 1, name: "Boss", position: "MANAGER", reportsToId: null },
      },
      mgrRes
    );
    assert.equal(mgrRes.statusCode, 200);
    assert.equal(updatedLeavePayload.status, "APPROVED");
    assert.equal(markedRecords.length, 1);
    assert.equal(markedRecords[0].status, "LEAVE");
    assert.equal(sentNotification.type, "leave_reviewed");
  } finally {
    db.sequelize.transaction = origTx;
    db.AttendanceSetting.findOne = origSetting;
    db.AttendancePreference.findByPk = origPref;
    db.AttendanceHoliday.findAll = origHolidayFindAll;
    db.LeaveRequest.findByPk = origLeaveFind;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.User.findAll = origUserFindAll;
    db.AttendanceRecord.findOne = origRecordFindOne;
    db.AttendanceRecord.create = origRecordCreate;
    db.Notification.create = origNotifCreate;
  }
});

test("findTodaysCelebrations and postDailyCelebrationsToChat detect birthdays/anniversaries and deduplicate", async () => {
  const cels = findTodaysCelebrations({
    todayDate: "2026-11-30",
    timezone: "Asia/Kolkata",
    members: [
      { id: 1, name: "Ramesh", department: "Development", dateOfBirth: "1998-11-30", joinedAt: "2026-11-30T05:00:00Z" },
      { id: 2, name: "Anita", department: "HR", dateOfBirth: "1996-05-01", joinedAt: "2024-11-30T05:00:00Z" },
    ],
  });

  assert.equal(cels.length, 2);
  assert.equal(cels[0].type, "BIRTHDAY");
  assert.equal(cels[1].type, "ANNIVERSARY");
  assert.equal(cels[1].yearsCount, 2);
  assert.match(buildCelebrationMessage(cels[0]), /Happy Birthday, Ramesh/);
  assert.match(buildCelebrationMessage(cels[1]), /Happy 2nd Work Anniversary, Anita/);

  const origTx = db.sequelize.transaction;
  const origSetting = db.AttendanceSetting.findOne;
  const origUserFindAll = db.User.findAll;
  const origPrefFindAll = db.AttendancePreference.findAll;
  const origCelFindOrCreate = db.AttendanceCelebration.findOrCreate;
  const origChatCreate = db.ChatMessage.create;
  const origNotifBulk = db.Notification.bulkCreate;

  try {
    db.sequelize.transaction = async (fn) => fn({});
    db.AttendanceSetting.findOne = async () => ({ timezone: "Asia/Kolkata" });
    db.User.findAll = async () => [
      { id: 1, name: "Ramesh", department: "Development", joinedAt: new Date("2026-11-30T05:00:00Z") },
      { id: 2, name: "Anita", department: "HR", joinedAt: new Date("2024-01-10T05:00:00Z") },
    ];
    db.AttendancePreference.findAll = async () => [{ userId: 1, dateOfBirth: "1998-11-30" }];

    const seenKeys = new Set();
    const postedMsgs = [];
    db.AttendanceCelebration.findOrCreate = async ({ where, defaults }) => {
      const key = `${where.userId}:${where.celebrationType}:${where.celebrationDate}`;
      if (seenKeys.has(key)) return [{ id: 1, ...defaults, async update() {} }, false];
      seenKeys.add(key);
      return [{ id: 1, ...defaults, async update() {} }, true];
    };
    db.ChatMessage.create = async (payload) => {
      postedMsgs.push(payload);
      return { id: 99, ...payload };
    };
    db.Notification.bulkCreate = async () => [];

    // Use a date matching Nov 30 via force? Wait: postDailyCelebrationsToChat uses current date,
    // so set user 1's DOB/joinedAt dynamically to today's Asia/Kolkata date.
    const todayKolkata = formatDateInTimezone(new Date(), "Asia/Kolkata");
    db.AttendancePreference.findAll = async () => [{ userId: 1, dateOfBirth: `1998-${todayKolkata.slice(5)}` }];

    const firstRun = await postDailyCelebrationsToChat({ force: true });
    const secondRun = await postDailyCelebrationsToChat({ force: true });
    assert.equal(firstRun.posted, 1);
    assert.equal(secondRun.posted, 0);
    assert.equal(postedMsgs.length, 1);
    assert.equal(postedMsgs[0].messageType, "celebration");
  } finally {
    db.sequelize.transaction = origTx;
    db.AttendanceSetting.findOne = origSetting;
    db.User.findAll = origUserFindAll;
    db.AttendancePreference.findAll = origPrefFindAll;
    db.AttendanceCelebration.findOrCreate = origCelFindOrCreate;
    db.ChatMessage.create = origChatCreate;
    db.Notification.bulkCreate = origNotifBulk;
  }
});

const {
  getMemberMonthlyAttendanceSummary,
  checkAssignmentAvailability,
  computeLeaveImpact,
  getMonthlyWorkLogForCalendar,
} = require("../lib/attendanceLinkHelpers");
const { TOOL_DECLARATIONS } = require("../lib/aiAssistant");

test("getMemberMonthlyAttendanceSummary omits monthly working hours and checkAssignmentAvailability detects clashes", async () => {
  const origSetting = db.AttendanceSetting.findOne;
  const origRecFindAll = db.AttendanceRecord.findAll;
  const origSessionFindAll = db.AttendanceSession.findAll;
  const origHolFindAll = db.AttendanceHoliday.findAll;
  const origHolFindOne = db.AttendanceHoliday.findOne;
  const origPrefFindByPk = db.AttendancePreference.findByPk;
  const origPrefFindAll = db.AttendancePreference.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origLeaveFindOne = db.LeaveRequest.findOne;

  try {
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, timezone: "Asia/Kolkata" }),
    });
    db.AttendanceRecord.findAll = async () => [
      { userId: 7, attendanceDate: "2026-12-01", status: "PRESENT", workMode: "WFO", firstCheckInAt: "2026-12-01T04:00:00Z", totalMinutes: 510 },
      { userId: 7, attendanceDate: "2026-12-02", status: "LATE", workMode: "WFH", firstCheckInAt: "2026-12-02T05:10:00Z", totalMinutes: 460 },
    ];
    db.AttendanceSession.findAll = async () => [];
    db.AttendanceHoliday.findAll = async () => [];
    db.AttendanceHoliday.findOne = async () => ({ id: 3, name: "Company Day", holidayType: "COMPANY", isOptional: false });
    db.AttendancePreference.findByPk = async () => ({ dateOfBirth: "1995-12-25" });
    db.AttendancePreference.findAll = async () => [{ userId: 7, preferredWorkMode: "WFH" }];
    db.LeaveRequest.findAll = async () => [];
    db.LeaveRequest.findOne = async () => ({
      id: 9,
      leaveType: "CASUAL",
      durationType: "FULL_DAY",
      startDate: "2026-12-10",
      endDate: "2026-12-11",
      status: "APPROVED",
    });

    const summary = await getMemberMonthlyAttendanceSummary(7, "2026-12");
    assert.equal(summary.month, "2026-12");
    assert.equal(summary.lateCount, 1);
    assert.equal("totalMinutes" in summary, false);
    assert.equal("hours" in summary, false);
    assert.equal("totalHours" in summary, false);

    const check = await checkAssignmentAvailability({ userId: 7, dateStr: "2026-12-10" });
    assert.ok(check.leave);
    assert.ok(check.holiday);
    assert.ok(check.warnings.some((w) => /leave/i.test(w)));
    assert.ok(check.warnings.some((w) => /holiday/i.test(w)));
  } finally {
    db.AttendanceSetting.findOne = origSetting;
    db.AttendanceRecord.findAll = origRecFindAll;
    db.AttendanceSession.findAll = origSessionFindAll;
    db.AttendanceHoliday.findAll = origHolFindAll;
    db.AttendanceHoliday.findOne = origHolFindOne;
    db.AttendancePreference.findByPk = origPrefFindByPk;
    db.AttendancePreference.findAll = origPrefFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.LeaveRequest.findOne = origLeaveFindOne;
  }
});

test("computeLeaveImpact collects clashing tasks, tickets, meetings, and teammate leaves, and AI assistant declares attendance tools", async () => {
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origMpFindAll = db.MeetingParticipant.findAll;
  const origMeetingFindAll = db.Meeting.findAll;
  const origUserFindAll = db.User.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;

  try {
    db.Task.findAll = async () => [{ id: 1, title: "Release build", dueDate: "2026-12-15", priority: "High", status: "Pending" }];
    db.Ticket.findAll = async () => [{ id: 2, ticketId: "TCK-2", title: "Fix SSO", deadline: "2026-12-15", priority: "Urgent", status: "Open" }];
    db.MeetingParticipant.findAll = async () => [{ meeting: { id: 4, title: "Sprint Sync", scheduledAt: "2026-12-15T10:00:00Z", durationMinutes: 30, status: "SCHEDULED" } }];
    db.Meeting.findAll = async () => [];
    db.User.findAll = async () => [{ id: 8, name: "Aman" }];
    db.LeaveRequest.findAll = async () => [
      { id: 11, userId: 8, user: { id: 8, name: "Aman", position: "EMPLOYEE" }, startDate: "2026-12-15", endDate: "2026-12-15", status: "APPROVED" },
    ];

    const impact = await computeLeaveImpact({
      userId: 7,
      department: "Development",
      startDate: "2026-12-15",
      endDate: "2026-12-16",
    });
    assert.equal(impact.tasksDue.length, 1);
    assert.equal(impact.ticketsDue.length, 1);
    assert.equal(impact.meetings.length, 1);
    assert.equal(impact.departmentLeaves.length, 1);
    assert.equal(impact.departmentLeaves[0].name, "Aman");

    const toolNames = TOOL_DECLARATIONS.map((t) => t.name);
    for (const expected of [
      "get_my_attendance_status",
      "mark_attendance_punch",
      "check_leave_impact_and_apply",
      "get_team_availability_and_workload",
    ]) {
      assert.ok(toolNames.includes(expected), `Missing AI tool ${expected}`);
    }
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.MeetingParticipant.findAll = origMpFindAll;
    db.Meeting.findAll = origMeetingFindAll;
    db.User.findAll = origUserFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
  }
});

test("getMonthlyWorkLogForCalendar maps tasks and tickets by deadline, active span, and completion date", async () => {
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origTimesheetFindAll = db.TimesheetEntry.findAll;

  try {
    db.Task.findAll = async () => [
      {
        id: 1,
        title: "Build Auth API",
        status: "Completed",
        priority: "High",
        progress: 100,
        startDate: "2026-12-01",
        dueDate: "2026-12-03",
        completedAt: "2026-12-02",
        updatedAt: "2026-12-02T11:00:00Z",
      },
      {
        id: 2,
        title: "Fix Calendar UI",
        status: "In-Progress",
        priority: "Medium",
        progress: 50,
        startDate: null,
        dueDate: "2026-12-06",
        completedAt: null,
        updatedAt: "2026-12-04T09:00:00Z",
      },
    ];
    db.Ticket.findAll = async () => [
      {
        id: 5,
        ticketId: "TCK-5",
        title: "Production CORS",
        status: "Open",
        priority: "URGENT",
        progress: 0,
        startDate: null,
        deadline: "2026-12-02",
        resolvedAt: null,
        updatedAt: "2026-12-02T10:00:00Z",
      },
    ];
    db.TimesheetEntry.findAll = async () => [
      { id: 9, workDate: "2026-12-02", workDescription: "Deployed JWT refresh", clientName: null, status: "SUBMITTED" },
    ];

    const workByDate = await getMonthlyWorkLogForCalendar({
      userId: 7,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      timezone: "Asia/Kolkata",
      todayDate: "2026-12-04",
    });

    assert.equal(workByDate["2026-12-01"].activeCount, 1);
    assert.equal(workByDate["2026-12-02"].completedCount, 1);
    assert.equal(workByDate["2026-12-02"].overdueCount, 1);
    assert.equal(workByDate["2026-12-02"].logs.length, 1);
    assert.equal(workByDate["2026-12-06"].dueCount, 1);
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.TimesheetEntry.findAll = origTimesheetFindAll;
  }
});

test("getToday auto-closes stale open session from past date and exposes missedCheckOut prompt", async () => {
  const origSetting = db.AttendanceSetting.findOne;
  const origPrefPk = db.AttendancePreference.findByPk;
  const origPrefAll = db.AttendancePreference.findAll;
  const origShiftOne = db.AttendanceShift.findOne;
  const origHolidayAll = db.AttendanceHoliday.findAll;
  const origHolidayOne = db.AttendanceHoliday.findOne;
  const origSessionAll = db.AttendanceSession.findAll;
  const origRecordOne = db.AttendanceRecord.findOne;
  const origRecordPk = db.AttendanceRecord.findByPk;
  const origReqOne = db.AttendanceRequest.findOne;

  let closedPayload = null;
  let updatedPrevNotes = null;
  let findOneCall = 0;

  try {
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, timezone: "Asia/Kolkata" }),
    });
    db.AttendancePreference.findByPk = async () => null;
    db.AttendancePreference.findAll = async () => [];
    db.AttendanceShift.findOne = async () => null;
    db.AttendanceHoliday.findAll = async () => [];
    db.AttendanceHoliday.findOne = async () => null;

    const staleSession = {
      id: 91,
      attendanceRecordId: 50,
      userId: 7,
      sessionType: "WORK",
      workMode: "WFO",
      checkInAt: new Date("2026-12-02T04:00:00Z"),
      checkOutAt: null,
      durationMinutes: 0,
      notes: null,
      async update(values) {
        closedPayload = values;
        Object.assign(this, values);
        return this;
      },
    };
    const prevRecord = {
      id: 50,
      userId: 7,
      attendanceDate: "2026-12-02",
      status: "PRESENT",
      workMode: "WFO",
      notes: null,
      async update(values) {
        if (values.notes) updatedPrevNotes = values.notes;
        Object.assign(this, values);
        return this;
      },
    };

    db.AttendanceSession.findAll = async ({ where }) => {
      if (where && where.checkOutAt === null) return [staleSession];
      return [staleSession];
    };
    db.AttendanceRecord.findByPk = async () => prevRecord;
    db.AttendanceRecord.findOne = async () => {
      findOneCall += 1;
      if (findOneCall === 1) return null; // today record does not exist
      return { id: 50, attendanceDate: "2026-12-02", firstCheckInAt: staleSession.checkInAt };
    };
    db.AttendanceRequest.findOne = async () => null;

    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await attendanceController.getToday({ user: { id: 7, department: "Development" } }, res);

    assert.equal(res.statusCode, 200);
    assert.ok(closedPayload?.checkOutAt instanceof Date);
    assert.equal(closedPayload.durationMinutes, 0);
    assert.match(updatedPrevNotes || "", /Missed check-out/i);
    assert.equal(res.body.data.isCheckedIn, false);
    assert.equal(res.body.data.totalMinutes, 0);
    assert.equal(res.body.data.missedCheckOut.date, "2026-12-02");
  } finally {
    db.AttendanceSetting.findOne = origSetting;
    db.AttendancePreference.findByPk = origPrefPk;
    db.AttendancePreference.findAll = origPrefAll;
    db.AttendanceShift.findOne = origShiftOne;
    db.AttendanceHoliday.findAll = origHolidayAll;
    db.AttendanceHoliday.findOne = origHolidayOne;
    db.AttendanceSession.findAll = origSessionAll;
    db.AttendanceRecord.findOne = origRecordOne;
    db.AttendanceRecord.findByPk = origRecordPk;
    db.AttendanceRequest.findOne = origReqOne;
  }
});

test("endBreak records at least 1m for >=1s break and getRecords returns breakCount and liveBreakMinutes", async () => {
  const origTx = db.sequelize.transaction;
  const origSetting = db.AttendanceSetting.findOne;
  const origPrefPk = db.AttendancePreference.findByPk;
  const origPrefAll = db.AttendancePreference.findAll;
  const origShiftOne = db.AttendanceShift.findOne;
  const origHolidayAll = db.AttendanceHoliday.findAll;
  const origHolidayOne = db.AttendanceHoliday.findOne;
  const origSessionFindOne = db.AttendanceSession.findOne;
  const origSessionFindAll = db.AttendanceSession.findAll;
  const origSessionCreate = db.AttendanceSession.create;
  const origRecordPk = db.AttendanceRecord.findByPk;
  const origRecordOne = db.AttendanceRecord.findOne;
  const origRecordAll = db.AttendanceRecord.findAll;
  const origReqOne = db.AttendanceRequest.findOne;

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({ ...DEFAULT_SETTINGS, casualLeaveQuota: 12 }),
    });
    db.AttendancePreference.findByPk = async () => null;
    db.AttendancePreference.findAll = async () => [];
    db.AttendanceShift.findOne = async () => null;
    db.AttendanceHoliday.findAll = async () => [];
    db.AttendanceHoliday.findOne = async () => null;
    db.AttendanceRequest.findOne = async () => null;

    const tenSecondsAgo = new Date(Date.now() - 10_000);
    const todayIso = formatDateInTimezone(new Date(), "Asia/Kolkata");
    const openBreak = {
      id: 2,
      attendanceRecordId: 88,
      userId: 7,
      sessionType: "BREAK",
      breakLabel: "SHORT",
      workMode: "WFO",
      checkInAt: tenSecondsAgo,
      checkOutAt: null,
      durationMinutes: 0,
      async update(values) {
        Object.assign(this, values);
        return this;
      },
    };
    const record = {
      id: 88,
      userId: 7,
      attendanceDate: todayIso,
      status: "PRESENT",
      workMode: "WFO",
      firstCheckInAt: new Date(Date.now() - 600_000),
      lastCheckOutAt: null,
      totalMinutes: 10,
      breakMinutes: 0,
      notes: null,
      async update(values) {
        Object.assign(this, values);
        return this;
      },
    };
    const sessions = [
      { id: 1, sessionType: "WORK", workMode: "WFO", checkInAt: record.firstCheckInAt, checkOutAt: tenSecondsAgo, durationMinutes: 10 },
      openBreak,
    ];

    db.AttendanceSession.findOne = async () => openBreak;
    db.AttendanceSession.findAll = async ({ where }) => {
      if (where && where.checkOutAt === null) return [];
      return sessions;
    };
    db.AttendanceSession.create = async (payload) => {
      const s = { id: 3, ...payload };
      sessions.push(s);
      return s;
    };
    db.AttendanceRecord.findByPk = async () => record;
    db.AttendanceRecord.findOne = async ({ where }) => (where?.attendanceDate === todayIso ? record : null);
    db.AttendanceRecord.findAll = async () => [
      {
        get: () => ({
          ...record,
          sessions: sessions.map((s) => ({ ...s })),
        }),
      },
    ];

    const endRes = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await attendanceController.endBreak({ user: { id: 7, department: "Development" } }, endRes);
    assert.equal(endRes.statusCode, 200);
    assert.equal(openBreak.durationMinutes, 1);
    assert.equal(record.breakMinutes, 1);

    const recRes = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await attendanceController.getRecords({ user: { id: 7, department: "Development" }, validatedQuery: {} }, recRes);
    assert.equal(recRes.statusCode, 200);
    assert.equal(recRes.body.data.records[0].breakMinutes, 1);
    assert.equal(recRes.body.data.records[0].breakCount, 1);
    assert.ok(recRes.body.data.records[0].liveBreakMinutes >= 1);
  } finally {
    db.sequelize.transaction = origTx;
    db.AttendanceSetting.findOne = origSetting;
    db.AttendancePreference.findByPk = origPrefPk;
    db.AttendancePreference.findAll = origPrefAll;
    db.AttendanceShift.findOne = origShiftOne;
    db.AttendanceHoliday.findAll = origHolidayAll;
    db.AttendanceHoliday.findOne = origHolidayOne;
    db.AttendanceSession.findOne = origSessionFindOne;
    db.AttendanceSession.findAll = origSessionFindAll;
    db.AttendanceSession.create = origSessionCreate;
    db.AttendanceRecord.findByPk = origRecordPk;
    db.AttendanceRecord.findOne = origRecordOne;
    db.AttendanceRecord.findAll = origRecordAll;
    db.AttendanceRequest.findOne = origReqOne;
  }
});

test("getMonthlyWorkLogForCalendar tracks multi-day delivery span, overdue carry-over, and extended deadlines", async () => {
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origTimesheetFindAll = db.TimesheetEntry.findAll;
  const origHistFindAll = db.DeadlineHistory.findAll;
  const origExtReqFindAll = db.DeadlineExtensionRequest.findAll;

  try {
    db.Task.findAll = async () => [
      {
        id: 101,
        title: "3-Day Feature",
        status: "In-Progress",
        priority: "High",
        progress: 60,
        startDate: "2026-12-03",
        dueDate: "2026-12-05",
        completedAt: null,
        createdAt: "2026-12-03T05:00:00Z",
        updatedAt: "2026-12-04T10:00:00Z",
      },
      {
        id: 102,
        title: "Overdue Bugfix",
        status: "Pending",
        priority: "Urgent",
        progress: 20,
        startDate: null,
        dueDate: "2026-12-04",
        completedAt: null,
        createdAt: "2026-12-03T06:00:00Z",
        updatedAt: "2026-12-04T08:00:00Z",
      },
      {
        id: 103,
        title: "Extended Integration",
        status: "In-Progress",
        priority: "Medium",
        progress: 40,
        startDate: "2026-12-05",
        dueDate: "2026-12-08",
        completedAt: null,
        createdAt: "2026-12-04T09:00:00Z",
        updatedAt: "2026-12-05T09:00:00Z",
      },
    ];
    db.Ticket.findAll = async () => [];
    db.TimesheetEntry.findAll = async () => [];
    db.DeadlineHistory.findAll = async () => [
      {
        id: 501,
        taskId: 103,
        ticketId: null,
        oldDeadline: "2026-12-06",
        newDeadline: "2026-12-08",
        changedAt: "2026-12-05T10:00:00Z",
        reason: "Waiting on API keys",
      },
    ];
    db.DeadlineExtensionRequest.findAll = async () => [
      {
        id: 601,
        taskId: 102,
        currentDeadline: "2026-12-04",
        requestedDeadline: "2026-12-07",
        reason: "Needs QA verification",
        createdAt: "2026-12-05T08:00:00Z",
      },
    ];

    const workByDate = await getMonthlyWorkLogForCalendar({
      userId: 7,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      timezone: "Asia/Kolkata",
      todayDate: "2026-12-05",
    });

    const day3 = workByDate["2026-12-03"].items.find((i) => i.id === 101);
    const day4 = workByDate["2026-12-04"].items.find((i) => i.id === 101);
    const day5 = workByDate["2026-12-05"].items.find((i) => i.id === 101);
    assert.equal(day3.relation, "ACTIVE_SPAN");
    assert.equal(day3.dayIndex, 1);
    assert.equal(day3.totalSpanDays, 3);
    assert.equal(day4.relation, "ACTIVE_SPAN");
    assert.equal(day4.dayIndex, 2);
    assert.equal(day5.relation, "DUE");
    assert.equal(day5.isDeliveryDay, true);
    assert.equal(day5.dayIndex, 3);

    const overdueOnDue = workByDate["2026-12-04"].items.find((i) => i.id === 102);
    const overdueOnToday = workByDate["2026-12-05"].items.find((i) => i.id === 102);
    assert.equal(overdueOnDue.relation, "OVERDUE");
    assert.equal(overdueOnDue.daysOverdue, 1);
    assert.equal(overdueOnDue.pendingExtensionTo, "2026-12-07");
    assert.equal(overdueOnToday.relation, "OVERDUE");
    assert.equal(overdueOnToday.isOverdueCarry, true);

    const movedDay = workByDate["2026-12-06"].items.find((i) => i.id === 103);
    const extendedDue = workByDate["2026-12-08"].items.find((i) => i.id === 103);
    assert.equal(movedDay.relation, "DEADLINE_MOVED");
    assert.equal(movedDay.movedToDate, "2026-12-08");
    assert.equal(extendedDue.relation, "DUE");
    assert.equal(extendedDue.wasExtended, true);
    assert.equal(extendedDue.originalDueDate, "2026-12-06");
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.TimesheetEntry.findAll = origTimesheetFindAll;
    db.DeadlineHistory.findAll = origHistFindAll;
    db.DeadlineExtensionRequest.findAll = origExtReqFindAll;
  }
});

test("computeBalances respects Manager quotas and rolls unused monthly casual leaves into Earned Leave", async () => {
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origUserFindByPk = db.User.findByPk;

  try {
    const todayIst = formatDateInTimezone(new Date(), "Asia/Kolkata");
    const year = Number(todayIst.slice(0, 4));
    const currentMonth = Number(todayIst.slice(5, 7));

    db.LeaveRequest.findAll = async () => [];
    db.User.findByPk = async () => ({ id: 7, createdAt: `${year}-01-05T05:00:00Z` });

    const unconfigured = await leaveController.computeBalances(7, year, {
      ...DEFAULT_SETTINGS,
      sickLeaveQuota: 0,
      casualLeaveQuota: 0,
      earnedLeaveQuota: 0,
    });
    assert.equal(unconfigured.configured, false);
    assert.equal(unconfigured.remaining.SICK, 0);
    assert.equal(unconfigured.remaining.CASUAL, 0);
    assert.equal(unconfigured.remaining.EARNED, 0);

    // Suppose user joined in Jan 2025 (full completed year -> 12 months) and took 2 CASUAL leaves in 2025
    db.User.findByPk = async () => ({ id: 7, createdAt: "2025-01-05T05:00:00Z" });
    db.LeaveRequest.findAll = async () => [
      { leaveType: "CASUAL", totalDays: 1, status: "APPROVED", startDate: "2025-04-10" },
      { leaveType: "CASUAL", totalDays: 1, status: "APPROVED", startDate: "2025-07-14" },
      { leaveType: "EARNED", totalDays: 1, status: "APPROVED", startDate: "2025-11-03" },
    ];
    const pastYearBalances = await leaveController.computeBalances(7, 2025, {
      ...DEFAULT_SETTINGS,
      sickLeaveQuota: 6,
      casualLeaveQuota: 12, // 1 per month
      earnedLeaveQuota: 0,
    });
    assert.equal(pastYearBalances.configured, true);
    assert.equal(pastYearBalances.monthlyCasualQuota, 1);
    assert.equal(pastYearBalances.autoEarnedAccrued, 10); // 12 months - 2 casual leaves taken = 10 earned
    assert.equal(pastYearBalances.quotas.EARNED, 10);
    assert.equal(pastYearBalances.remaining.EARNED, 9); // 10 earned - 1 earned used = 9 left
    assert.equal(pastYearBalances.remaining.SICK, 6);

    if (currentMonth >= 2) {
      const prevMonthStr = String(currentMonth - 1).padStart(2, "0");
      db.User.findByPk = async () => ({ id: 7, createdAt: `${year}-${prevMonthStr}-04T05:00:00Z` });
      db.LeaveRequest.findAll = async () => [];
      const curYearBalances = await leaveController.computeBalances(7, year, {
        ...DEFAULT_SETTINGS,
        sickLeaveQuota: 5,
        casualLeaveQuota: 12,
        earnedLeaveQuota: 0,
      });
      assert.equal(curYearBalances.remaining.CASUAL, 1);
      assert.equal(curYearBalances.autoEarnedAccrued, 1);
      assert.equal(curYearBalances.remaining.EARNED, 1);
    }
  } finally {
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.User.findByPk = origUserFindByPk;
  }
});

test("loadMemberWorkloadMap aggregates active, processing, overdue tasks and open tickets with loadLevel", async () => {
  const { loadMemberWorkloadMap } = require("../lib/attendanceLinkHelpers");
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;

  try {
    db.Task.findAll = async () => [
      { assignedTo: 10, status: "In-Progress", dueDate: "2026-12-05" },
      { assignedTo: 10, status: "Pending", dueDate: "2026-12-06" },
      { assignedTo: 10, status: "Pending", dueDate: "2026-12-09" },
      { assignedTo: 10, status: "In-Progress", dueDate: "2026-12-10" },
      { assignedTo: 10, status: "Pending", dueDate: "2026-12-11" },
      { assignedTo: 11, status: "In-Progress", dueDate: "2026-12-10" },
    ];
    db.Ticket.findAll = async () => [
      { assignedTo: 10, status: "Open", deadline: "2026-12-12" },
    ];

    const workloadMap = await loadMemberWorkloadMap([10, 11, 12], "2026-12-07", "Asia/Kolkata");
    const m10 = workloadMap.get(10);
    assert.equal(m10.activeTasks, 5);
    assert.equal(m10.inProgressTasks, 2);
    assert.equal(m10.pendingTasks, 3);
    assert.equal(m10.overdueTasks, 2);
    assert.equal(m10.openTickets, 1);
    assert.equal(m10.totalActiveWork, 6);
    assert.equal(m10.loadLevel, "HEAVY");

    const m11 = workloadMap.get(11);
    assert.equal(m11.activeTasks, 1);
    assert.equal(m11.overdueTasks, 0);
    assert.equal(m11.loadLevel, "LIGHT");

    const m12 = workloadMap.get(12);
    assert.equal(m12.totalActiveWork, 0);
    assert.equal(m12.loadLevel, "LIGHT");
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
  }
});

test("evaluateLateCover handles 09:45 grace, full Cover, 15/30 Partial Cover, WFO+WFH split modes, and midnight WFH", () => {
  const onTimeGrace = parseLocalTimeToUtc("2026-12-08", "09:45:00", "Asia/Kolkata");
  assert.equal(computeLateByMinutes(onTimeGrace, DEFAULT_SETTINGS), 0);
  const graceEval = evaluateLateCover({ firstCheckInAt: onTimeGrace, workMinutes: 465, settings: DEFAULT_SETTINGS });
  assert.equal(graceEval.coverStatus, "NONE");
  assert.equal(graceEval.lateByMinutes, 0);

  const lateCheckIn = parseLocalTimeToUtc("2026-12-08", "10:00:00", "Asia/Kolkata");
  assert.equal(computeLateByMinutes(lateCheckIn, DEFAULT_SETTINGS), 30);

  const partial = evaluateLateCover({ firstCheckInAt: lateCheckIn, workMinutes: 465, settings: DEFAULT_SETTINGS });
  assert.equal(partial.coverStatus, "PARTIAL");
  assert.equal(partial.lateByMinutes, 30);
  assert.equal(partial.lateCoveredMinutes, 15);
  assert.equal(partial.remainingCoverMinutes, 15);

  const covered = evaluateLateCover({ firstCheckInAt: lateCheckIn, workMinutes: 480, settings: DEFAULT_SETTINGS });
  assert.equal(covered.coverStatus, "COVERED");
  assert.equal(covered.lateCoveredMinutes, 30);
  assert.equal(covered.remainingCoverMinutes, 0);

  const uncovered = evaluateLateCover({ firstCheckInAt: lateCheckIn, workMinutes: 450, settings: DEFAULT_SETTINGS });
  assert.equal(uncovered.coverStatus, "UNCOVERED");
  assert.equal(uncovered.lateCoveredMinutes, 0);

  assert.equal(
    summarizeWorkModes([
      { sessionType: "WORK", workMode: "WFO" },
      { sessionType: "BREAK", workMode: "WFO" },
      { sessionType: "WORK", workMode: "WFH" },
    ]),
    "WFO+WFH"
  );

  // Midnight-crossing WFH check-in at 23:00 IST, still open at 00:45 IST -> NOT stale
  const lateWfhIn = parseLocalTimeToUtc("2026-12-08", "23:00:00", "Asia/Kolkata");
  const afterMidnight = parseLocalTimeToUtc("2026-12-09", "00:45:00", "Asia/Kolkata");
  const morningNextDay = parseLocalTimeToUtc("2026-12-09", "06:00:00", "Asia/Kolkata");
  assert.equal(isSessionStaleAcrossDay(lateWfhIn, afterMidnight, DEFAULT_SETTINGS), false);
  assert.equal(isSessionStaleAcrossDay(lateWfhIn, morningNextDay, DEFAULT_SETTINGS), true);

  const poolStats = computeAttendanceStats({
    records: [
      {
        attendanceDate: "2026-12-01",
        status: "PRESENT",
        coverStatus: "COVERED",
        lateByMinutes: 30,
        lateCoveredMinutes: 30,
        firstCheckInAt: lateCheckIn,
        totalMinutes: 480,
        overtimeMinutes: 0,
        deficitMinutes: 0,
      },
      {
        attendanceDate: "2026-12-02",
        status: "PRESENT",
        coverStatus: "PARTIAL",
        lateByMinutes: 30,
        lateCoveredMinutes: 15,
        firstCheckInAt: lateCheckIn,
        totalMinutes: 465,
        overtimeMinutes: 0,
        deficitMinutes: 15,
      },
      {
        attendanceDate: "2026-12-03",
        status: "PRESENT",
        coverStatus: "NONE",
        firstCheckInAt: onTimeGrace,
        totalMinutes: 510,
        overtimeMinutes: 30,
        deficitMinutes: 0,
      },
    ],
    monthStr: "2026-12",
    settings: { ...DEFAULT_SETTINGS, lateToHalfDayThreshold: 1 },
    todayDateStr: "2026-12-03",
  });
  assert.equal(poolStats.coverCount, 1);
  assert.equal(poolStats.partialCoverCount, 1);
  assert.equal(poolStats.lateCount, 0);
  assert.equal(poolStats.latePenaltyHalfDays, 0);
  assert.equal(poolStats.totalDeficitMinutes, 15);
  assert.equal(poolStats.totalOvertimeMinutes, 30);
  assert.equal(poolStats.netMinuteBalance, 15);
});

test("auto check-in always defaults to WFO (Office) and switchWorkMode changes mode without checking out", async () => {
  const origTx = db.sequelize.transaction;
  const origSetting = db.AttendanceSetting.findOne;
  const origPref = db.AttendancePreference.findByPk;
  const origPrefAll = db.AttendancePreference.findAll;
  const origShiftFindOne = db.AttendanceShift.findOne;
  const origHolidayFindOne = db.AttendanceHoliday.findOne;
  const origSessionFindOne = db.AttendanceSession.findOne;
  const origSessionFindAll = db.AttendanceSession.findAll;
  const origSessionCreate = db.AttendanceSession.create;
  const origRecordFindOne = db.AttendanceRecord.findOne;
  const origRecordFindByPk = db.AttendanceRecord.findByPk;
  const origRecordCreate = db.AttendanceRecord.create;
  const origGeoAll = db.GeoFenceLocation.findAll;
  const origReqOne = db.AttendanceRequest.findOne;

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.AttendanceSetting.findOne = async () => ({ get: () => ({ ...DEFAULT_SETTINGS }) });
    db.AttendancePreference.findByPk = async () => ({
      userId: 7,
      autoCheckIn: true,
      preferredWorkMode: "WFH",
      get() { return this; },
    });
    db.AttendancePreference.findAll = async () => [];
    db.AttendanceShift.findOne = async () => null;
    db.AttendanceHoliday.findOne = async () => null;
    db.GeoFenceLocation.findAll = async () => [];
    db.AttendanceRequest.findOne = async () => null;

    const sessions = [];
    let record = null;

    db.AttendanceRecord.findOne = async () => record;
    db.AttendanceRecord.findByPk = async () => record;
    db.AttendanceRecord.create = async (data) => {
      record = {
        id: 88,
        ...data,
        async update(payload) {
          Object.assign(this, payload);
          return this;
        },
      };
      return record;
    };
    db.AttendanceSession.findOne = async ({ where }) => {
      if (where && where.checkOutAt === null) {
        return [...sessions].reverse().find((s) => !s.checkOutAt) || null;
      }
      return null;
    };
    db.AttendanceSession.findAll = async ({ where }) => {
      if (where && where.checkOutAt === null) return sessions.filter((s) => !s.checkOutAt);
      return sessions;
    };
    db.AttendanceSession.create = async (data) => {
      const next = {
        id: sessions.length + 1,
        ...data,
        async update(payload) {
          Object.assign(this, payload);
          return this;
        },
      };
      sessions.push(next);
      return next;
    };

    const makeRes = () => ({
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    });

    const resAuto = makeRes();
    await attendanceController.checkIn(
      { user: { id: 7, department: "Development" }, body: { source: "AUTO", workMode: "WFH" }, headers: {} },
      resAuto
    );
    assert.equal(resAuto.statusCode, 200);
    assert.equal(resAuto.body.data.workMode, "WFO");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].workMode, "WFO");

    const resSwitch = makeRes();
    await attendanceController.switchWorkMode(
      { user: { id: 7, department: "Development" }, body: { workMode: "WFH" }, headers: {} },
      resSwitch
    );
    assert.equal(resSwitch.statusCode, 200);
    assert.equal(resSwitch.body.data.isCheckedIn, true);
    assert.equal(resSwitch.body.data.workMode, "WFH");
    assert.equal(resSwitch.body.data.workModesSummary, "WFO+WFH");
    assert.equal(sessions.length, 2);
    assert.ok(sessions[0].checkOutAt instanceof Date);
    assert.equal(sessions[1].checkOutAt, null);
    assert.equal(sessions[1].workMode, "WFH");
  } finally {
    db.sequelize.transaction = origTx;
    db.AttendanceSetting.findOne = origSetting;
    db.AttendancePreference.findByPk = origPref;
    db.AttendancePreference.findAll = origPrefAll;
    db.AttendanceShift.findOne = origShiftFindOne;
    db.AttendanceHoliday.findOne = origHolidayFindOne;
    db.AttendanceSession.findOne = origSessionFindOne;
    db.AttendanceSession.findAll = origSessionFindAll;
    db.AttendanceSession.create = origSessionCreate;
    db.AttendanceRecord.findOne = origRecordFindOne;
    db.AttendanceRecord.findByPk = origRecordFindByPk;
    db.AttendanceRecord.create = origRecordCreate;
    db.GeoFenceLocation.findAll = origGeoAll;
    db.AttendanceRequest.findOne = origReqOne;
  }
});

test("computeMergedWorkMinutes deduplicates overlapping sessions (2026-12-11 09:28-17:40 & 09:28-17:38 -> 8h 12m)", () => {
  const s1In = parseLocalTimeToUtc("2026-12-11", "09:28:00", "Asia/Kolkata");
  const s1Out = parseLocalTimeToUtc("2026-12-11", "17:40:00", "Asia/Kolkata");
  const s2In = parseLocalTimeToUtc("2026-12-11", "09:28:00", "Asia/Kolkata");
  const s2Out = parseLocalTimeToUtc("2026-12-11", "17:38:00", "Asia/Kolkata");

  const merged = computeMergedWorkMinutes([
    { sessionType: "WORK", checkInAt: s1In, checkOutAt: s1Out, durationMinutes: 492 },
    { sessionType: "WORK", checkInAt: s2In, checkOutAt: s2Out, durationMinutes: 490 },
  ]);
  assert.equal(merged, 492);

  // Non-overlapping WFO + WFH sessions still sum fully
  const wfoIn = parseLocalTimeToUtc("2026-12-11", "09:30:00", "Asia/Kolkata");
  const wfoOut = parseLocalTimeToUtc("2026-12-11", "16:00:00", "Asia/Kolkata");
  const wfhIn = parseLocalTimeToUtc("2026-12-11", "20:00:00", "Asia/Kolkata");
  const wfhOut = parseLocalTimeToUtc("2026-12-11", "21:30:00", "Asia/Kolkata");

  const splitSum = computeMergedWorkMinutes([
    { sessionType: "WORK", checkInAt: wfoIn, checkOutAt: wfoOut, durationMinutes: 390 },
    { sessionType: "WORK", checkInAt: wfhIn, checkOutAt: wfhOut, durationMinutes: 90 },
  ]);
  assert.equal(splitSum, 480);
});

test("getMonthlyWorkLogForCalendar strictly scopes tickets to userId inside Op.and (prevents Op.or overwrite)", async () => {
  const { Op } = db.Sequelize;
  const origTaskFindAll = db.Task.findAll;
  const origTicketFindAll = db.Ticket.findAll;
  const origTimesheetFindAll = db.TimesheetEntry.findAll;

  let capturedTicketWhere = null;
  let capturedTaskWhere = null;

  try {
    db.Task.findAll = async ({ where }) => {
      capturedTaskWhere = where;
      return [];
    };
    db.Ticket.findAll = async ({ where }) => {
      capturedTicketWhere = where;
      return [];
    };
    db.TimesheetEntry.findAll = async () => [];

    await getMonthlyWorkLogForCalendar({
      userId: 42,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      timezone: "Asia/Kolkata",
      todayDate: "2026-12-15",
    });

    assert.equal(capturedTaskWhere.assignedTo, 42);
    assert.ok(Array.isArray(capturedTicketWhere[Op.and]));
    assert.equal(capturedTicketWhere[Op.and].length, 2);
    assert.deepEqual(capturedTicketWhere[Op.and][0], {
      [Op.or]: [{ assignedTo: 42 }, { resolvedBy: 42 }],
    });
    assert.ok(Array.isArray(capturedTicketWhere[Op.and][1][Op.or]));
  } finally {
    db.Task.findAll = origTaskFindAll;
    db.Ticket.findAll = origTicketFindAll;
    db.TimesheetEntry.findAll = origTimesheetFindAll;
  }
});
