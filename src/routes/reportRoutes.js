const express = require("express");
const router = express.Router();
const { verifyToken, requirePermission } = require("../middlewares/authMiddleware");
const {
  getWorkspaceReport,
  previewWorkReportEmail,
  sendWorkReportEmailNow,
  getWorkReportEmailLogs,
} = require("../controllers/reportController");

router.get("/", verifyToken, requirePermission("report:view:any"), getWorkspaceReport);
router.get("/email/preview", verifyToken, requirePermission("report:view:any"), previewWorkReportEmail);
router.get("/email/logs", verifyToken, requirePermission("report:view:any"), getWorkReportEmailLogs);
router.post("/email/send", verifyToken, requirePermission("report:view:any"), sendWorkReportEmailNow);

module.exports = router;
