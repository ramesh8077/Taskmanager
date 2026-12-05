const express = require("express");
const router = express.Router();
const timesheetController = require("../controllers/timesheetController");
const { verifyToken, requirePermission } = require("../middlewares/authMiddleware");
const { validateRequest } = require("../middlewares/validate");
const {
  idParam,
  createTimesheetBody,
  updateTimesheetBody,
  reviewTimesheetBody,
  timesheetQuery,
} = require("../validators/attendanceSchemas");

router.use(verifyToken);

router.get(
  "/",
  requirePermission("timesheet:view:own", "timesheet:view:team", "timesheet:view:any"),
  validateRequest(timesheetQuery, "query"),
  timesheetController.listTimesheets
);

router.get(
  "/summary",
  requirePermission("timesheet:view:own", "timesheet:view:team", "timesheet:view:any"),
  validateRequest(timesheetQuery, "query"),
  timesheetController.getTimesheetBillingSummary
);

router.get(
  "/export",
  requirePermission("timesheet:view:own", "timesheet:view:team", "timesheet:view:any"),
  validateRequest(timesheetQuery, "query"),
  timesheetController.exportTimesheetsCsv
);

router.post(
  "/",
  requirePermission("timesheet:log:own"),
  validateRequest(createTimesheetBody),
  timesheetController.createTimesheetEntry
);

router.put(
  "/:id",
  requirePermission("timesheet:log:own"),
  validateRequest(idParam, "params"),
  validateRequest(updateTimesheetBody),
  timesheetController.updateTimesheetEntry
);

router.put(
  "/:id/review",
  requirePermission("timesheet:approve"),
  validateRequest(idParam, "params"),
  validateRequest(reviewTimesheetBody),
  timesheetController.reviewTimesheetEntry
);

router.delete(
  "/:id",
  requirePermission("timesheet:log:own"),
  validateRequest(idParam, "params"),
  timesheetController.deleteTimesheetEntry
);

module.exports = router;
