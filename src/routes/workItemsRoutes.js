const express = require("express");
const router = express.Router();
const { listWorkItems } = require("../controllers/workItemsController");
const { verifyToken } = require("../middlewares/authMiddleware");
const { validateRequest } = require("../middlewares/validate");
const { workItemListQuery } = require("../validators/schemas");
const { can } = require("../lib/rbac");

function requireViewPermission(req, res, next) {
  const { view } = req.validatedQuery;
  const hasAccess = view === "active"
    ? can(req.user, "task:view:own") || can(req.user, "ticket:view:own")
    : can(req.user, view === "tasks" ? "task:view:own" : "ticket:view:own");
  if (!hasAccess) {
    return res.status(403).json({
      ok: false,
      error: { code: "FORBIDDEN", message: "You do not have permission to view these items." },
      success: false,
      message: "You do not have permission to view these items.",
    });
  }
  return next();
}

router.get(
  "/",
  verifyToken,
  validateRequest(workItemListQuery, "query"),
  requireViewPermission,
  listWorkItems,
);

module.exports = router;
