const { z } = require("zod");

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_REGEX = /^\d{4}-\d{2}$/;
const TIME_HM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIME_HMS_REGEX = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

const idParam = z.object({
  id: z.coerce.number().int().positive(),
});

const checkInBody = z.object({
  source: z.enum(["MANUAL", "AUTO"]).optional(),
  workMode: z.enum(["WFO", "WFH", "FIELD"]).optional(),
  locationLabel: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  gpsAccuracyMeters: z.coerce.number().min(0).max(50000).nullable().optional(),
  wifiSsid: z.string().trim().max(120).nullable().optional(),
  selfieImage: z
    .string()
    .max(2_200_000, "Selfie image is too large (max ~1.5MB).")
    .refine(
      (val) => /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(val),
      "Selfie must be a valid JPEG, PNG, or WebP base64 data URL."
    )
    .nullable()
    .optional(),
  faceMatchScore: z.coerce.number().min(0).max(100).nullable().optional(),
  faceDetected: z.boolean().optional(),
}).optional().default({});

const checkOutBody = z.object({
  notes: z.string().trim().max(500).optional(),
  eodSummary: z.string().trim().max(1500).optional(),
  postEodToChat: z.boolean().optional().default(false),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  gpsAccuracyMeters: z.coerce.number().min(0).max(50000).nullable().optional(),
}).optional().default({});

const breakStartBody = z.object({
  breakLabel: z.enum(["LUNCH", "SHORT", "OTHER"]).optional().default("SHORT"),
  notes: z.string().trim().max(500).optional(),
}).optional().default({});

const switchWorkModeBody = z.object({
  workMode: z.enum(["WFO", "WFH", "FIELD"]),
  locationLabel: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  gpsAccuracyMeters: z.coerce.number().min(0).max(50000).nullable().optional(),
  wifiSsid: z.string().trim().max(120).nullable().optional(),
});

const monthQuery = z.object({
  month: z.string().regex(MONTH_REGEX, "Month must be in YYYY-MM format.").optional(),
  userId: z.coerce.number().int().positive().optional(),
});

const recordsQuery = z.object({
  month: z.string().regex(MONTH_REGEX, "Month must be in YYYY-MM format.").optional(),
  search: z.string().trim().max(40).optional(),
  status: z.enum(["ALL", "PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "LATE"]).optional(),
  workMode: z.enum(["ALL", "WFO", "WFH", "FIELD"]).optional(),
  userId: z.coerce.number().int().positive().optional(),
});

const manualUpdateBody = z.object({
  userId: z.coerce.number().int().positive().optional(),
  attendanceDate: z.string().regex(DATE_REGEX, "Date must be in YYYY-MM-DD format."),
  status: z.enum(["PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "LATE"]),
  workMode: z.enum(["WFO", "WFH", "FIELD"]).optional(),
  notes: z.string().trim().max(1000).optional(),
});

const createCorrectionBody = z.object({
  attendanceDate: z.string().regex(DATE_REGEX, "Date must be in YYYY-MM-DD format."),
  correctionType: z.enum(["MISSED_CHECK_IN", "MISSED_CHECK_OUT", "CORRECT_SESSION"]),
  sessionId: z.coerce.number().int().positive().nullable().optional(),
  requestedCheckIn: z.string().regex(TIME_HMS_REGEX, "Time must be HH:MM or HH:MM:SS.").nullable().optional(),
  requestedCheckOut: z.string().regex(TIME_HMS_REGEX, "Time must be HH:MM or HH:MM:SS.").nullable().optional(),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(1000),
}).superRefine((data, ctx) => {
  if (data.correctionType === "MISSED_CHECK_IN" && !data.requestedCheckIn) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["requestedCheckIn"],
      message: "Requested check-in time is required.",
    });
  }
  if (data.correctionType === "MISSED_CHECK_OUT" && !data.requestedCheckOut) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["requestedCheckOut"],
      message: "Requested check-out time is required.",
    });
  }
  if (
    data.correctionType === "CORRECT_SESSION" &&
    !data.requestedCheckIn &&
    !data.requestedCheckOut
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["requestedCheckIn"],
      message: "Provide at least one requested check-in or check-out time.",
    });
  }
});

const reviewRequestBody = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  reviewNote: z.string().trim().max(1000).optional(),
});

const requestsQuery = z.object({
  status: z.enum(["ALL", "PENDING", "APPROVED", "REJECTED"]).optional(),
  scope: z.enum(["own", "team"]).optional(),
});

const updatePreferenceBody = z.object({
  autoCheckIn: z.boolean().optional(),
  preferredWorkMode: z.enum(["WFO", "WFH", "FIELD"]).optional(),
  shiftId: z.coerce.number().int().positive().nullable().optional(),
  dateOfBirth: z.string().regex(DATE_REGEX, "Birthday must be in YYYY-MM-DD format.").nullable().optional(),
  whatsappNumber: z.string().trim().max(32).nullable().optional(),
  notifyInApp: z.boolean().optional(),
  notifyEmail: z.boolean().optional(),
  notifyWhatsapp: z.boolean().optional(),
  faceProfilePhoto: z
    .string()
    .max(2_200_000, "Face profile image is too large.")
    .refine(
      (val) => /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(val),
      "Face profile photo must be a valid JPEG, PNG, or WebP base64 data URL."
    )
    .nullable()
    .optional(),
});

const updateAttendanceSettingsBody = z.object({
  officeStartTime: z.string().regex(TIME_HM_REGEX, "Start time must be HH:MM."),
  officeEndTime: z.string().regex(TIME_HM_REGEX, "End time must be HH:MM."),
  lateGraceMinutes: z.coerce.number().int().min(0).max(180),
  dailyHoursCap: z.coerce.number().min(1).max(24),
  timezone: z.string().trim().min(2).max(64),
  workingDays: z.string().regex(/^[0-6](,[0-6])*$/, "Working days must be comma-separated day numbers 0-6."),
  sickLeaveQuota: z.coerce.number().min(0).max(365),
  casualLeaveQuota: z.coerce.number().min(0).max(365),
  earnedLeaveQuota: z.coerce.number().min(0).max(365),
  lateToHalfDayThreshold: z.coerce.number().int().min(0).max(30).optional().default(0),
  allowLateCover: z.boolean().optional().default(true),
  maxLateCoverMinutes: z.coerce.number().int().min(0).max(360).optional().default(120),
  coverMinutePoolEnabled: z.boolean().optional().default(true),
  allowedOfficeIps: z.string().trim().max(500).nullable().optional(),
  missedCheckoutReminderMinutes: z.coerce.number().int().min(15).max(480).optional().default(60),
  secondFourthSaturdayOff: z.boolean().optional().default(true),
  birthdayHolidayEnabled: z.boolean().optional().default(true),
  geoFencingEnabled: z.boolean().optional().default(false),
  geoFenceEnforcement: z.enum(["FLAG", "BLOCK"]).optional().default("FLAG"),
  officeLatitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  officeLongitude: z.coerce.number().min(-180).max(180).nullable().optional(),
  officeRadiusMeters: z.coerce.number().int().min(10).max(50000).optional().default(200),
  ipRestrictionEnabled: z.boolean().optional().default(false),
  ipRestrictionMode: z.enum(["FLAG", "BLOCK"]).optional().default("FLAG"),
  allowedWifiSsids: z.string().trim().max(500).nullable().optional(),
  selfieRequiredOnCheckIn: z.boolean().optional().default(false),
  selfieRequiredMode: z.enum(["ALL", "WFO_ONLY", "FIELD_ONLY", "OUTSIDE_FENCE"]).optional().default("ALL"),
  faceVerificationEnabled: z.boolean().optional().default(false),
  hrDigestEnabled: z.boolean().optional().default(true),
  hrDigestTime: z.string().regex(TIME_HM_REGEX, "Digest time must be HH:MM.").optional().default("10:30"),
  hrDigestEmails: z.string().trim().max(1000).nullable().optional(),
  hrDigestWhatsappNumbers: z.string().trim().max(1000).nullable().optional(),
  emailNotificationsEnabled: z.boolean().optional().default(true),
  whatsappNotificationsEnabled: z.boolean().optional().default(false),
  pfWageCeiling: z.coerce.number().min(0).max(1000000).optional().default(15000),
  esicWageCeiling: z.coerce.number().min(0).max(1000000).optional().default(21000),
  defaultPtState: z.string().trim().min(2).max(32).optional().default("MH"),
});

const createHolidayBody = z.object({
  holidayDate: z.string().regex(DATE_REGEX, "Date must be YYYY-MM-DD."),
  name: z.string().trim().min(2, "Holiday name is required.").max(120),
  holidayType: z.enum(["PUBLIC", "COMPANY", "FESTIVAL"]).optional().default("PUBLIC"),
  isOptional: z.boolean().optional().default(false),
});

const setMemberBirthdayBody = z.object({
  userId: z.coerce.number().int().positive(),
  dateOfBirth: z.string().regex(DATE_REGEX, "Birthday must be in YYYY-MM-DD format.").nullable(),
});

const createShiftBody = z.object({
  name: z.string().trim().min(2, "Shift name is required.").max(80),
  department: z.string().trim().max(100).nullable().optional(),
  startTime: z.string().regex(TIME_HM_REGEX, "Start time must be HH:MM."),
  endTime: z.string().regex(TIME_HM_REGEX, "End time must be HH:MM."),
  lateGraceMinutes: z.coerce.number().int().min(0).max(180).default(15),
  dailyHoursCap: z.coerce.number().min(1).max(24).default(8),
  isDefault: z.boolean().optional().default(false),
  shiftType: z.enum(["DAY", "EVENING", "NIGHT", "ROTATIONAL", "HAZARDOUS", "FIELD"]).optional().default("DAY"),
  isNightShift: z.boolean().optional().default(false),
  isHazardous: z.boolean().optional().default(false),
  nightAllowancePerDay: z.coerce.number().min(0).max(100000).optional().default(0),
  fieldAllowancePerDay: z.coerce.number().min(0).max(100000).optional().default(0),
  hazardousAllowancePerDay: z.coerce.number().min(0).max(100000).optional().default(0),
  overtimeMultiplier: z.coerce.number().min(1).max(5).optional().default(1.5),
  minHoursForAllowance: z.coerce.number().min(0).max(24).optional().default(4),
});

const assignUserShiftBody = z.object({
  userId: z.coerce.number().int().positive(),
  shiftId: z.coerce.number().int().positive().nullable(),
});

const createLeaveBody = z.object({
  startDate: z.string().regex(DATE_REGEX, "Start date must be YYYY-MM-DD."),
  endDate: z.string().regex(DATE_REGEX, "End date must be YYYY-MM-DD."),
  leaveType: z.enum(["SICK", "CASUAL", "EARNED", "PERSONAL", "OTHER"]),
  durationType: z.enum(["FULL_DAY", "HALF_DAY"]).default("FULL_DAY"),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(1000),
}).superRefine((data, ctx) => {
  if (data.endDate < data.startDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["endDate"],
      message: "End date must be on or after start date.",
    });
  }
  if (data.durationType === "HALF_DAY" && data.startDate !== data.endDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["endDate"],
      message: "Half-day leave must be for a single date.",
    });
  }
});

const leavesQuery = z.object({
  status: z.enum(["ALL", "PENDING", "APPROVED", "REJECTED", "CANCELLED"]).optional(),
  scope: z.enum(["own", "team"]).optional(),
  year: z.coerce.number().int().min(2020).max(2100).optional(),
});

const teamAttendanceQuery = z.object({
  date: z.string().regex(DATE_REGEX, "Date must be YYYY-MM-DD.").optional(),
  month: z.string().regex(MONTH_REGEX, "Month must be YYYY-MM.").optional(),
});

const availabilityQuery = z.object({
  startDate: z.string().regex(DATE_REGEX, "Start date must be YYYY-MM-DD.").optional(),
  days: z.coerce.number().int().min(3).max(31).optional().default(7),
  department: z.string().trim().max(100).optional(),
  projectId: z.coerce.number().int().positive().optional(),
});

const createGeoFenceBody = z.object({
  name: z.string().trim().min(2, "Site name is required.").max(120),
  locationType: z.enum(["OFFICE", "CLIENT_SITE", "FIELD_SITE"]).default("OFFICE"),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  radiusMeters: z.coerce.number().int().min(10).max(50000).default(200),
  address: z.string().trim().max(300).nullable().optional(),
  assignedDepartment: z.string().trim().max(100).nullable().optional(),
  isActive: z.boolean().optional().default(true),
});

const verifySelfieBody = z.object({
  decision: z.enum(["VERIFIED", "FLAGGED"]),
});

const upsertPayrollProfileBody = z.object({
  userId: z.coerce.number().int().positive(),
  uan: z.string().trim().max(20).nullable().optional(),
  pfMemberId: z.string().trim().max(40).nullable().optional(),
  esicIpNumber: z.string().trim().max(25).nullable().optional(),
  pan: z.string().trim().max(16).nullable().optional(),
  ptState: z.string().trim().min(2).max(32).default("MH"),
  basicSalary: z.coerce.number().min(0).max(10000000),
  daAmount: z.coerce.number().min(0).max(10000000).default(0),
  hraAmount: z.coerce.number().min(0).max(10000000).default(0),
  otherAllowances: z.coerce.number().min(0).max(10000000).default(0),
  pfApplicable: z.boolean().default(true),
  pfCapAtCeiling: z.boolean().default(true),
  esicApplicable: z.boolean().default(true),
  ptApplicable: z.boolean().default(true),
  bankAccountNo: z.string().trim().max(40).nullable().optional(),
  ifscCode: z.string().trim().max(20).nullable().optional(),
});

const payrollQuery = z.object({
  month: z.string().regex(MONTH_REGEX, "Month must be in YYYY-MM format.").optional(),
  department: z.string().trim().max(100).optional(),
  format: z.enum(["muster", "ecr", "esic", "pt"]).optional(),
});

const createTimesheetBody = z.object({
  workDate: z.string().regex(DATE_REGEX, "Work date must be YYYY-MM-DD."),
  projectId: z.coerce.number().int().positive().nullable().optional(),
  taskId: z.coerce.number().int().positive().nullable().optional(),
  clientName: z.string().trim().max(150).nullable().optional(),
  workDescription: z.string().trim().min(3, "Work description must be at least 3 characters.").max(1000),
  hours: z.coerce.number().min(0.25).max(24),
  isBillable: z.boolean().optional().default(true),
  hourlyRate: z.coerce.number().min(0).max(1000000).optional(),
  status: z.enum(["DRAFT", "SUBMITTED"]).optional().default("SUBMITTED"),
});

const updateTimesheetBody = createTimesheetBody.partial();

const reviewTimesheetBody = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  reviewNote: z.string().trim().max(1000).optional(),
});

const timesheetQuery = z.object({
  month: z.string().regex(MONTH_REGEX, "Month must be YYYY-MM.").optional(),
  date: z.string().regex(DATE_REGEX, "Date must be YYYY-MM-DD.").optional(),
  scope: z.enum(["own", "team", "all"]).optional().default("own"),
  userId: z.coerce.number().int().positive().optional(),
  projectId: z.coerce.number().int().positive().optional(),
  status: z.enum(["ALL", "DRAFT", "SUBMITTED", "APPROVED", "REJECTED"]).optional().default("ALL"),
});

const assignmentCheckQuery = z.object({
  userId: z.coerce.number().int().positive(),
  date: z.string().regex(DATE_REGEX, "Date must be YYYY-MM-DD.").optional(),
});

const leaveImpactQuery = z.object({
  startDate: z.string().regex(DATE_REGEX, "Start date must be YYYY-MM-DD."),
  endDate: z.string().regex(DATE_REGEX, "End date must be YYYY-MM-DD."),
  userId: z.coerce.number().int().positive().optional(),
});

module.exports = {
  idParam,
  checkInBody,
  checkOutBody,
  breakStartBody,
  switchWorkModeBody,
  monthQuery,
  recordsQuery,
  manualUpdateBody,
  createCorrectionBody,
  reviewRequestBody,
  requestsQuery,
  updatePreferenceBody,
  updateAttendanceSettingsBody,
  createHolidayBody,
  setMemberBirthdayBody,
  createShiftBody,
  assignUserShiftBody,
  createLeaveBody,
  leavesQuery,
  teamAttendanceQuery,
  availabilityQuery,
  createGeoFenceBody,
  verifySelfieBody,
  upsertPayrollProfileBody,
  payrollQuery,
  createTimesheetBody,
  updateTimesheetBody,
  reviewTimesheetBody,
  timesheetQuery,
  assignmentCheckQuery,
  leaveImpactQuery,
};
