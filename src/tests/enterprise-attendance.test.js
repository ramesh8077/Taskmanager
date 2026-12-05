const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../models");
const attendanceController = require("../controllers/attendanceController");
const timesheetController = require("../controllers/timesheetController");
const { permissionsForPosition } = require("../lib/permissions");
const {
  DEFAULT_SETTINGS,
  parseLocalTimeToUtc,
  isOfficeIpVerified,
  isWifiSsidVerified,
  calculateDistanceMeters,
  evaluateGeoFence,
  computeShiftAllowances,
} = require("../lib/attendanceHelpers");
const {
  calculateProfessionalTax,
  buildMusterRollAndStatutory,
  formatMusterRollCsv,
  formatEpfoEcrText,
  formatEsicCsv,
  formatPtChallanCsv,
} = require("../lib/statutoryPayroll");
const { buildDailyHrDigest } = require("../lib/hrDigest");
const { dispatchMultiChannelAlert } = require("../lib/notificationDispatcher");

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

test("1. Statutory Payroll computes Muster Roll, EPFO ECR, ESIC, and PT accurately", () => {
  assert.equal(calculateProfessionalTax(18000, "MH", "2026-11"), 200);
  assert.equal(calculateProfessionalTax(18000, "MH", "2026-02"), 300);
  assert.equal(calculateProfessionalTax(7000, "MH", "2026-11"), 0);
  assert.equal(calculateProfessionalTax(18000, "KA", "2026-11"), 200);
  assert.equal(calculateProfessionalTax(18000, "DL", "2026-11"), 0);

  const report = buildMusterRollAndStatutory({
    monthStr: "2026-11",
    members: [
      { id: 1, employeeId: "EMP-001", name: "Aarav Sharma", department: "Operations" },
    ],
    records: [
      {
        userId: 1,
        attendanceDate: "2026-11-02",
        status: "PRESENT",
        overtimeMinutes: 60,
        nightAllowanceAmount: 250,
        fieldAllowanceAmount: 0,
        hazardousAllowanceAmount: 0,
        totalAllowanceAmount: 250,
      },
      {
        userId: 1,
        attendanceDate: "2026-11-03",
        status: "ABSENT",
        overtimeMinutes: 0,
        totalAllowanceAmount: 0,
      },
    ],
    holidays: [],
    profilesByUser: new Map([
      [
        1,
        {
          uan: "100900112233",
          esicIpNumber: "3100112233",
          pan: "ABCDE1234F",
          ptState: "MH",
          basicSalary: 14000,
          daAmount: 0,
          hraAmount: 4000,
          otherAllowances: 0,
          pfApplicable: true,
          pfCapAtCeiling: true,
          esicApplicable: true,
          ptApplicable: true,
        },
      ],
    ]),
    settings: DEFAULT_SETTINGS,
    upToDateStr: "2026-11-03",
  });

  assert.equal(report.rows.length, 1);
  const row = report.rows[0];
  assert.equal(row.lopDays, 1);
  assert.equal(row.paidDays, 29);
  assert.equal(row.totalAllowance, 250);
  assert.ok(row.employeePf > 0);
  assert.ok(row.employeeEsic > 0);
  assert.equal(row.professionalTax, 200);

  const ecr = formatEpfoEcrText(report);
  assert.match(ecr, /^100900112233#~#AARAV SHARMA#~#/);
  assert.equal(ecr.split("#~#").length, 11);

  const musterCsv = formatMusterRollCsv(report);
  assert.match(musterCsv, /Employee ID/);
  assert.match(musterCsv, /EMP-001/);

  const esicCsv = formatEsicCsv(report);
  assert.match(esicCsv, /3100112233/);

  const ptCsv = formatPtChallanCsv(report);
  assert.match(ptCsv, /ABCDE1234F/);
});

test("2. Shift Allowance & Night-Shift Matrix auto-calculates night, field, and hazardous allowances", () => {
  const rules = {
    ...DEFAULT_SETTINGS,
    shiftType: "NIGHT",
    isNightShift: true,
    isHazardous: true,
    nightAllowancePerDay: 300,
    fieldAllowancePerDay: 200,
    hazardousAllowancePerDay: 400,
    minHoursForAllowance: 4,
  };

  // Below minimum hours (2h) -> 0
  const tooShort = computeShiftAllowances({
    workMinutes: 120,
    workMode: "FIELD",
    status: "PRESENT",
    effectiveRules: rules,
  });
  assert.equal(tooShort.totalAllowanceAmount, 0);

  // Above minimum hours (8h) in FIELD mode -> 300 + 200 + 400 = 900
  const full = computeShiftAllowances({
    workMinutes: 480,
    workMode: "FIELD",
    status: "PRESENT",
    effectiveRules: rules,
  });
  assert.equal(full.nightAllowanceAmount, 300);
  assert.equal(full.fieldAllowanceAmount, 200);
  assert.equal(full.hazardousAllowanceAmount, 400);
  assert.equal(full.totalAllowanceAmount, 900);
});

test("3. Team Availability & Capacity Heatmap flags deadline conflicts when leave overlaps task due date", async () => {
  const origSetting = db.AttendanceSetting.findOne;
  const origUserFindAll = db.User.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origHolidayFindAll = db.AttendanceHoliday.findAll;
  const origShiftFindAll = db.AttendanceShift.findAll;
  const origPrefFindAll = db.AttendancePreference.findAll;
  const origTaskFindAll = db.Task.findAll;

  try {
    db.AttendanceSetting.findOne = async () => null;
    db.User.findAll = async () => [
      { id: 10, name: "Neha", email: "neha@co.com", department: "Development", position: "EMPLOYEE", employeeId: "E10" },
      { id: 11, name: "Kabir", email: "kabir@co.com", department: "Development", position: "EMPLOYEE", employeeId: "E11" },
    ];
    db.LeaveRequest.findAll = async () => [
      { id: 99, userId: 10, status: "APPROVED", leaveType: "CASUAL", durationType: "FULL_DAY", startDate: "2026-12-03", endDate: "2026-12-03" },
    ];
    db.AttendanceHoliday.findAll = async () => [];
    db.AttendanceShift.findAll = async () => [];
    db.AttendancePreference.findAll = async () => [];
    db.Task.findAll = async () => [
      { id: 501, title: "Release v2", dueDate: "2026-12-03", priority: "Urgent", assignedTo: 10, projectId: 1 },
    ];

    const res = createMockRes();
    await attendanceController.getTeamAvailability(
      {
        user: { id: 1, position: "MANAGER", department: "Operations" },
        validatedQuery: { startDate: "2026-12-03", days: 3 },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    const day1 = res.body.data.dailyCapacity[0];
    assert.equal(day1.date, "2026-12-03");
    assert.equal(day1.onLeaveCount, 1);
    assert.equal(day1.availableCount, 1);
    assert.equal(day1.capacityPercent, 50);
    assert.equal(day1.heatLevel, "LOW");
    assert.equal(day1.conflictCount, 1);
    assert.equal(res.body.data.members[0].cells[0].deadlineConflict, true);
  } finally {
    db.AttendanceSetting.findOne = origSetting;
    db.User.findAll = origUserFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.AttendanceHoliday.findAll = origHolidayFindAll;
    db.AttendanceShift.findAll = origShiftFindAll;
    db.AttendancePreference.findAll = origPrefFindAll;
    db.Task.findAll = origTaskFindAll;
  }
});

test("4. Daily HR Digest formats exact attendance summary counts", async () => {
  const origUserFindAll = db.User.findAll;
  const origRecFindAll = db.AttendanceRecord.findAll;
  const origLeaveFindAll = db.LeaveRequest.findAll;
  const origHolFindAll = db.AttendanceHoliday.findAll;

  try {
    db.User.findAll = async () => [
      { id: 1, name: "U1", department: "Development" },
      { id: 2, name: "U2", department: "Development" },
      { id: 3, name: "U3", department: "HR" },
      { id: 4, name: "U4", department: "Sales" },
    ];
    db.AttendanceRecord.findAll = async () => [
      { userId: 1, status: "PRESENT", firstCheckInAt: new Date() },
      { userId: 2, status: "LATE", firstCheckInAt: new Date() },
    ];
    db.LeaveRequest.findAll = async () => [{ userId: 3, leaveType: "SICK", durationType: "FULL_DAY" }];
    db.AttendanceHoliday.findAll = async () => [];

    const digest = await buildDailyHrDigest({
      targetDate: "2026-12-02",
      settings: DEFAULT_SETTINGS,
    });

    assert.equal(
      digest.headline,
      "Total Present: 2, Late: 1, On Leave: 1, Absent without notice: 1"
    );
    assert.equal(digest.absentMembers[0].name, "U4");
  } finally {
    db.User.findAll = origUserFindAll;
    db.AttendanceRecord.findAll = origRecFindAll;
    db.LeaveRequest.findAll = origLeaveFindAll;
    db.AttendanceHoliday.findAll = origHolFindAll;
  }
});

test("5 & 6. Geo-fencing Haversine, CIDR IP/Wi-Fi verification, and Selfie BLOCK enforcement work accurately", async () => {
  // Distance between Mumbai HQ and ~50m away vs ~5km away
  const distClose = calculateDistanceMeters(19.0760, 72.8777, 19.0763, 72.8779);
  const distFar = calculateDistanceMeters(19.0760, 72.8777, 19.1200, 72.9000);
  assert.ok(distClose < 100);
  assert.ok(distFar > 4000);

  const geoOk = evaluateGeoFence({
    latitude: 19.0763,
    longitude: 72.8779,
    workMode: "WFO",
    sites: [{ id: 1, name: "Mumbai HQ", locationType: "OFFICE", latitude: 19.0760, longitude: 72.8777, radiusMeters: 200, isActive: true }],
    settings: { ...DEFAULT_SETTINGS, geoFencingEnabled: true },
  });
  assert.equal(geoOk.geoVerified, true);
  assert.equal(geoOk.geoStatus, "VERIFIED");

  const geoFail = evaluateGeoFence({
    latitude: 19.1200,
    longitude: 72.9000,
    workMode: "WFO",
    sites: [{ id: 1, name: "Mumbai HQ", locationType: "OFFICE", latitude: 19.0760, longitude: 72.8777, radiusMeters: 200, isActive: true }],
    settings: { ...DEFAULT_SETTINGS, geoFencingEnabled: true },
  });
  assert.equal(geoFail.geoVerified, false);
  assert.equal(geoFail.geoStatus, "OUTSIDE_FENCE");

  assert.equal(isOfficeIpVerified("192.168.10.45", "192.168.10.0/24"), true);
  assert.equal(isOfficeIpVerified("192.168.11.45", "192.168.10.0/24"), false);
  assert.equal(isWifiSsidVerified("Corp-5G", "Corp-WiFi, Corp-5G"), true);
  assert.equal(isWifiSsidVerified("Home-WiFi", "Corp-WiFi, Corp-5G"), false);

  // checkIn blocked when IP restriction is BLOCK
  const origTx = db.sequelize.transaction;
  const origSetting = db.AttendanceSetting.findOne;
  const origPref = db.AttendancePreference.findByPk;
  const origShift = db.AttendanceShift.findOne;
  const origSession = db.AttendanceSession.findOne;

  try {
    db.sequelize.transaction = async (fn) => fn({ LOCK: { UPDATE: "UPDATE" } });
    db.AttendanceSetting.findOne = async () => ({
      get: () => ({
        ...DEFAULT_SETTINGS,
        ipRestrictionEnabled: true,
        ipRestrictionMode: "BLOCK",
        allowedOfficeIps: "203.0.113.10",
      }),
    });
    db.AttendancePreference.findByPk = async () => null;
    db.AttendanceShift.findOne = async () => null;
    db.AttendanceSession.findOne = async () => null;

    const blockedRes = createMockRes();
    await attendanceController.checkIn(
      {
        user: { id: 9, name: "Emp", department: "Development" },
        body: { workMode: "WFO" },
        ip: "10.10.10.5",
        headers: {},
      },
      blockedRes
    );
    assert.equal(blockedRes.statusCode, 403);
    assert.equal(blockedRes.body.code, "IP_RESTRICTION_BLOCKED");
  } finally {
    db.sequelize.transaction = origTx;
    db.AttendanceSetting.findOne = origSetting;
    db.AttendancePreference.findByPk = origPref;
    db.AttendanceShift.findOne = origShift;
    db.AttendanceSession.findOne = origSession;
  }
});

test("7. RBAC strictly separates Employee, Team Lead, and Manager permissions", () => {
  const emp = permissionsForPosition({ position: "EMPLOYEE" }, []);
  assert.ok(emp.includes("timesheet:log:own"));
  assert.ok(emp.includes("payroll:view:own"));
  assert.ok(!emp.includes("payroll:export"));
  assert.ok(!emp.includes("timesheet:approve"));
  assert.ok(!emp.includes("geofence:manage"));
  assert.ok(!emp.includes("digest:manage"));

  const lead = permissionsForPosition({ position: "TEAM_LEAD" }, []);
  assert.ok(lead.includes("timesheet:view:team"));
  assert.ok(lead.includes("timesheet:approve"));
  assert.ok(!lead.includes("payroll:export"));
  assert.ok(!lead.includes("geofence:manage"));

  const mgr = permissionsForPosition({ position: "MANAGER" }, []);
  assert.ok(mgr.includes("payroll:export"));
  assert.ok(mgr.includes("payroll:manage"));
  assert.ok(mgr.includes("geofence:manage"));
  assert.ok(mgr.includes("digest:manage"));
  assert.ok(mgr.includes("timesheet:view:any"));
});

test("8. Multi-channel Notification Dispatcher logs In-App, Email, and WhatsApp alerts", async () => {
  const origNotifFindOrCreate = db.Notification.findOrCreate;
  const origLogFindOne = db.NotificationLog.findOne;
  const origLogCreate = db.NotificationLog.create;

  const logs = [];
  try {
    db.Notification.findOrCreate = async ({ defaults }) => [{ id: 1, ...defaults }, true];
    db.NotificationLog.findOne = async () => null;
    db.NotificationLog.create = async (payload) => {
      logs.push(payload);
      return payload;
    };

    const res = await dispatchMultiChannelAlert({
      user: { id: 3, name: "Ravi", email: "ravi@co.com" },
      pref: { whatsappNumber: "+919999988888", notifyInApp: true, notifyEmail: true, notifyWhatsapp: true },
      settings: { ...DEFAULT_SETTINGS, emailNotificationsEnabled: true, whatsappNotificationsEnabled: true },
      eventType: "late_arrival",
      title: "Late Check-In Alert",
      message: "Checked in at 10:15",
      dedupeKey: "late:3:2026-12-02",
    });

    assert.equal(res.length, 3);
    assert.deepEqual(
      logs.map((l) => l.channel),
      ["IN_APP", "EMAIL", "WHATSAPP"]
    );
  } finally {
    db.Notification.findOrCreate = origNotifFindOrCreate;
    db.NotificationLog.findOne = origLogFindOne;
    db.NotificationLog.create = origLogCreate;
  }
});

test("9. Project / Task-Based Timesheets compute client billing and utilization", async () => {
  const origSetting = db.AttendanceSetting.findOne;
  const origTsFindAll = db.TimesheetEntry.findAll;

  try {
    db.AttendanceSetting.findOne = async () => null;
    db.TimesheetEntry.findAll = async () => [
      {
        userId: 5,
        hours: 6,
        isBillable: true,
        billableAmount: 12000,
        clientName: "Acme Corp",
        user: { id: 5, name: "Priya", department: "Development" },
        project: { id: 2, title: "Portal Redesign", clientName: "Acme Corp" },
      },
      {
        userId: 5,
        hours: 2,
        isBillable: false,
        billableAmount: 0,
        clientName: null,
        user: { id: 5, name: "Priya", department: "Development" },
        project: { id: null, title: null, clientName: null },
      },
    ];

    const res = createMockRes();
    await timesheetController.getTimesheetBillingSummary(
      {
        user: { id: 1, position: "MANAGER", permissions: ["timesheet:view:any"] },
        validatedQuery: { month: "2026-12", scope: "all" },
      },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.totals.totalHours, 8);
    assert.equal(res.body.data.totals.billableHours, 6);
    assert.equal(res.body.data.totals.utilizationPercent, 75);
    assert.equal(res.body.data.totals.totalBillableAmount, 12000);
  } finally {
    db.AttendanceSetting.findOne = origSetting;
    db.TimesheetEntry.findAll = origTsFindAll;
  }
});
