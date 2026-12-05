const express = require("express");
const router = express.Router();
const leaveController = require("../controllers/leaveController");
const { verifyToken, requirePermission } = require("../middlewares/authMiddleware");
const { validateRequest } = require("../middlewares/validate");
const {
  idParam,
  createLeaveBody,
  leavesQuery,
  reviewRequestBody,
} = require("../validators/attendanceSchemas");

router.use(verifyToken);

router.get(
  "/",
  requirePermission("leave:apply:own", "leave:approve", "attendance:view:team"),
  validateRequest(leavesQuery, "query"),
  leaveController.listLeavesAndBalance
);
router.post(
  "/",
  requirePermission("leave:apply:own"),
  validateRequest(createLeaveBody),
  leaveController.applyLeave
);
router.put(
  "/:id",
  requirePermission("leave:approve"),
  validateRequest(idParam, "params"),
  validateRequest(reviewRequestBody),
  leaveController.reviewLeave
);
router.delete(
  "/:id",
  requirePermission("leave:apply:own"),
  validateRequest(idParam, "params"),
  leaveController.cancelLeave
);

module.exports = router;
