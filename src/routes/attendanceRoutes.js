const express = require("express");
const router = express.Router();
const attendanceController = require("../controllers/attendanceController");
const payrollController = require("../controllers/payrollController");
const { verifyToken, requirePermission } = require("../middlewares/authMiddleware");
const { validateRequest } = require("../middlewares/validate");
const {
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
  teamAttendanceQuery,
  availabilityQuery,
  createGeoFenceBody,
  verifySelfieBody,
  upsertPayrollProfileBody,
  payrollQuery,
  assignmentCheckQuery,
  leaveImpactQuery,
} = require("../validators/attendanceSchemas");

router.use(verifyToken);

router.get("/today", requirePermission("attendance:view:own"), attendanceController.getToday);
router.get("/dashboard-today", requirePermission("attendance:view:own"), attendanceController.getDashboardToday);
router.get(
  "/assignment-check",
  requirePermission("task:assign", "ticket:assign", "attendance:view:own"),
  validateRequest(assignmentCheckQuery, "query"),
  attendanceController.getAssignmentCheck
);
router.get(
  "/leave-impact",
  requirePermission("leave:apply:own", "leave:approve", "attendance:view:team"),
  validateRequest(leaveImpactQuery, "query"),
  attendanceController.getLeaveImpact
);
router.post(
  "/check-in",
  requirePermission("attendance:mark:own"),
  validateRequest(checkInBody),
  attendanceController.checkIn
);
router.post(
  "/break/start",
  requirePermission("attendance:mark:own"),
  validateRequest(breakStartBody),
  attendanceController.startBreak
);
router.post(
  "/break/end",
  requirePermission("attendance:mark:own"),
  attendanceController.endBreak
);
router.post(
  "/check-out",
  requirePermission("attendance:mark:own"),
  validateRequest(checkOutBody),
  attendanceController.checkOut
);
router.post(
  "/switch-mode",
  requirePermission("attendance:mark:own"),
  validateRequest(switchWorkModeBody),
  attendanceController.switchWorkMode
);

router.get(
  "/calendar",
  requirePermission("attendance:view:own"),
  validateRequest(monthQuery, "query"),
  attendanceController.getCalendar
);
router.get(
  "/records",
  requirePermission("attendance:view:own"),
  validateRequest(recordsQuery, "query"),
  attendanceController.getRecords
);
router.get(
  "/export",
  requirePermission("attendance:view:own"),
  validateRequest(recordsQuery, "query"),
  attendanceController.exportRecordsCsv
);
router.get(
  "/stats",
  requirePermission("attendance:view:own"),
  validateRequest(monthQuery, "query"),
  attendanceController.getStats
);

router.put(
  "/records/manual",
  requirePermission("attendance:manage:any"),
  validateRequest(manualUpdateBody),
  attendanceController.manualUpdateRecord
);

router.get(
  "/requests",
  requirePermission("attendance:view:own"),
  validateRequest(requestsQuery, "query"),
  attendanceController.listCorrectionRequests
);
router.post(
  "/requests",
  requirePermission("attendance:mark:own"),
  validateRequest(createCorrectionBody),
  attendanceController.createCorrectionRequest
);
router.put(
  "/requests/:id",
  requirePermission("attendance:approve"),
  validateRequest(idParam, "params"),
  validateRequest(reviewRequestBody),
  attendanceController.reviewCorrectionRequest
);

router.get("/settings", requirePermission("attendance:view:own"), attendanceController.getSettingsAndPreference);
router.put(
  "/preference",
  requirePermission("attendance:mark:own"),
  validateRequest(updatePreferenceBody),
  attendanceController.updatePreference
);
router.put(
  "/settings",
  requirePermission("attendance:settings:manage"),
  validateRequest(updateAttendanceSettingsBody),
  attendanceController.updateSettings
);

router.get("/holidays", requirePermission("attendance:view:own"), attendanceController.listHolidays);
router.post(
  "/holidays",
  requirePermission("attendance:settings:manage"),
  validateRequest(createHolidayBody),
  attendanceController.createHoliday
);
router.delete(
  "/holidays/:id",
  requirePermission("attendance:settings:manage"),
  validateRequest(idParam, "params"),
  attendanceController.deleteHoliday
);

router.get("/birthdays", requirePermission("attendance:view:own"), attendanceController.listBirthdays);
router.put(
  "/birthdays",
  requirePermission("attendance:settings:manage"),
  validateRequest(setMemberBirthdayBody),
  attendanceController.updateMemberBirthday
);
router.post(
  "/celebrations/sync",
  requirePermission("attendance:settings:manage"),
  attendanceController.syncDailyCelebrations
);

router.get("/shifts", requirePermission("attendance:view:own"), attendanceController.listShifts);
router.post(
  "/shifts",
  requirePermission("attendance:settings:manage"),
  validateRequest(createShiftBody),
  attendanceController.createShift
);
router.delete(
  "/shifts/:id",
  requirePermission("attendance:settings:manage"),
  validateRequest(idParam, "params"),
  attendanceController.deleteShift
);
router.put(
  "/shifts/assign",
  requirePermission("attendance:settings:manage"),
  validateRequest(assignUserShiftBody),
  attendanceController.assignUserShift
);

router.get(
  "/team",
  requirePermission("attendance:view:team", "attendance:view:any"),
  validateRequest(teamAttendanceQuery, "query"),
  attendanceController.getTeamOverview
);

router.get(
  "/team/availability",
  requirePermission("attendance:view:team", "attendance:view:any"),
  validateRequest(availabilityQuery, "query"),
  attendanceController.getTeamAvailability
);

// Geo-fencing routes
router.get("/geo-fences", requirePermission("attendance:view:own"), attendanceController.listGeoFences);
router.post(
  "/geo-fences",
  requirePermission("geofence:manage", "attendance:settings:manage"),
  validateRequest(createGeoFenceBody),
  attendanceController.createGeoFence
);
router.delete(
  "/geo-fences/:id",
  requirePermission("geofence:manage", "attendance:settings:manage"),
  validateRequest(idParam, "params"),
  attendanceController.deleteGeoFence
);

// Selfie / Face verification routes
router.get(
  "/sessions/:id/selfie",
  requirePermission("attendance:view:own"),
  validateRequest(idParam, "params"),
  attendanceController.getSessionSelfie
);
router.put(
  "/sessions/:id/verify-selfie",
  requirePermission("attendance:approve", "attendance:manage:any"),
  validateRequest(idParam, "params"),
  validateRequest(verifySelfieBody),
  attendanceController.verifySessionSelfie
);

// Shift Allowance Matrix
router.get(
  "/allowances/matrix",
  requirePermission("payroll:view:own", "attendance:view:own"),
  validateRequest(monthQuery, "query"),
  payrollController.getAllowanceMatrix
);

// Statutory Payroll (PF / ECR, ESIC, PT, Muster Roll)
router.get(
  "/payroll/summary",
  requirePermission("payroll:view:own"),
  validateRequest(payrollQuery, "query"),
  payrollController.getPayrollSummary
);
router.get(
  "/payroll/export",
  requirePermission("payroll:export"),
  validateRequest(payrollQuery, "query"),
  payrollController.exportStatutoryFile
);
router.get(
  "/payroll/profiles",
  requirePermission("payroll:view:own"),
  payrollController.listPayrollProfiles
);
router.put(
  "/payroll/profiles",
  requirePermission("payroll:manage"),
  validateRequest(upsertPayrollProfileBody),
  payrollController.upsertPayrollProfile
);

// Automated Daily HR Digest & Notification Delivery Logs
router.get(
  "/hr-digest/preview",
  requirePermission("digest:manage", "attendance:view:team"),
  attendanceController.previewHrDigest
);
router.post(
  "/hr-digest/send",
  requirePermission("digest:manage", "attendance:settings:manage"),
  attendanceController.triggerHrDigest
);
router.get(
  "/notifications/logs",
  requirePermission("digest:manage", "attendance:settings:manage"),
  attendanceController.listNotificationLogs
);
router.post(
  "/notifications/run-alerts",
  requirePermission("digest:manage", "attendance:settings:manage"),
  attendanceController.runAutomatedAlerts
);

router.get(
  "/reportable-users",
  requirePermission("attendance:view:own"),
  attendanceController.getReportableUsers
);
router.get(
  "/monthly-punching-report",
  requirePermission("attendance:view:own"),
  attendanceController.getMonthlyPunchingReport
);

module.exports = router;
