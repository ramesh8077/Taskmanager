/**
 * Vercel Serverless Function — Express API Handler
 *
 * Wraps the Express backend so it runs as a Vercel Serverless Function.
 * All /api/* requests are routed here by vercel.json.
 *
 * DB connection is initialized once per cold start (singleton pattern).
 */

// Explicit imports so Vercel's bundler includes these packages
// (Sequelize loads mysql2 dynamically, which the bundler can't trace)
require("mysql2");

require("dotenv").config();

const express = require("express");

const cors = require("cors");

const cookieParser = require("cookie-parser");
const appConfig = require("../src/config/app.config");

// ─── Import Routes ──────────────────────────────────────────────────────────

const authRoutes = require("../src/routes/authRoutes");
const userRoutes = require("../src/routes/userRoutes");
const projectRoutes = require("../src/routes/projectRoutes");
const taskRoutes = require("../src/routes/taskRoutes");
const ticketRoutes = require("../src/routes/ticketRoutes");
const workItemsRoutes = require("../src/routes/workItemsRoutes");
const reportRoutes = require("../src/routes/reportRoutes");
const settingsRoutes = require("../src/routes/settingsRoutes");
const meetingRoutes = require("../src/routes/meetingRoutes");
const chatRoutes = require("../src/routes/chatRoutes");
const aiRoutes = require("../src/routes/aiRoutes");
const attendanceRoutes = require("../src/routes/attendanceRoutes");
const leaveRoutes = require("../src/routes/leaveRoutes");
const timesheetRoutes = require("../src/routes/timesheetRoutes");
const { verifyToken } = require("../src/middlewares/authMiddleware");
const { can } = require("../src/lib/rbac");
const { runScheduledWorkReports } = require("../src/lib/workReportEmails");
const { sendDailyHrDigest, emitPendingLeaveReminders } = require("../src/lib/hrDigest");
const { postDailyCelebrationsToChat } = require("../src/lib/celebrations");
const { autoApplyUpcomingBirthdayLeaves } = require("../src/lib/birthdayLeaveAutoApply");

// ─── Import Database ────────────────────────────────────────────────────────

const db = require("../src/models");
const apiResponse = require("../src/middlewares/apiResponse");

// ─── Initialize Express App ─────────────────────────────────────────────────

const app = express();
app.set("trust proxy", 1);

// ─── Middleware ──────────────────────────────────────────────────────────────

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || appConfig.CORS_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin is not allowed by CORS."));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);

app.use(express.json({
  limit: "10mb",
  verify(req, res, buffer) {
    req.rawBody = Buffer.from(buffer);
  },
}));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(apiResponse);

// ─── Database Singleton (one-time init per cold start) ──────────────────────

let dbReady = null;

function ensureDB() {
  if (!dbReady) {
    dbReady = db.sequelize
      .authenticate()
      .then(async () => {
        if (!appConfig.JWT_SECRET || appConfig.JWT_SECRET.length < 32) {
          throw new Error("JWT_SECRET must contain at least 32 characters.");
        }
        const [migrationRows] = await db.sequelize.query(
          "SELECT `migration_name` FROM `schema_migrations`"
        );
        const requiredMigrations = [
          "202609280001-rbac-foundation.js",
          "202609290001-task-progress.js",
          "202609290002-ticket-workflow.js",
          "202611020001-department-hierarchy.js",
          "202611020002-deadline-extension-requests.js",
          "202611030001-work-items-dashboard-indexes.js",
          "202611120001-employee-task-create-permission.js",
          "202611160002-push-subscriptions.js",
          "202611170001-meetings.js",
          "202611190001-google-meet-links.js",
          "202611170003-ticket-attachment-blobs.js",
          "202611240001-team-chat.js",
          "202611270001-user-deadline-permission.js",
          "202611270002-team-chat-enhancements.js",
          "202611270003-chat-attachment-chunks.js",
          "202611270004-chat-message-delete.js",
          "202611270005-chat-message-edit.js",
          "202611300001-attendance-module.js",
          "202611300002-attendance-enhancements.js",
          "202611300003-calendar-holidays-birthdays.js",
          "202611300004-chat-celebrations.js",
          "202612020001-enterprise-attendance-suite.js",
          "202612080001-late-cover-tracking.js",
        ];
        if (
          requiredMigrations.some(
            (migration) =>
              !migrationRows.some((row) => row.migration_name === migration)
          )
        ) {
          throw new Error("Database migrations are missing.");
        }
        console.log("✅ DB connected and migrations checked on Vercel");
      })
      .catch((err) => {
        console.error("❌ DB connection failed:", err.message);
        dbReady = null; // Reset so next request retries
        throw err;
      });
  }
  return dbReady;
}

// Middleware: ensure DB is ready before handling any request
app.use(async (req, res, next) => {
  try {
    await ensureDB();
    next();
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: "DATABASE_UNAVAILABLE", message: "The API is temporarily unavailable." },
      success: false,
      message: "The API is temporarily unavailable.",
    });
  }
});

// ─── Health Check ───────────────────────────────────────────────────────────

app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Team Task Manager API is running on Vercel!",
    timestamp: new Date().toISOString(),
  });
});

function isVercelCronRequest(req) {
  return String(req.headers["user-agent"] || "").toLowerCase().startsWith("vercel-cron");
}

async function authorizeWorkReportCron(req, res) {
  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  const authHeader = String(req.headers.authorization || "").trim();
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";

  if (cronSecret && bearer === cronSecret) return true;
  if (!cronSecret && isVercelCronRequest(req)) return true;
  if (cronSecret && isVercelCronRequest(req)) {
    res.status(401).json({
      success: false,
      message: "Cron secret mismatch. Set CRON_SECRET on Vercel and redeploy.",
    });
    return false;
  }

  const looksLikeJwt = bearer.split(".").length === 3;
  if (!req.cookies?.token && !looksLikeJwt) {
    res.status(401).json({
      success: false,
      message: "Unauthorized cron trigger. Configure CRON_SECRET on Vercel or authenticate as Manager.",
    });
    return false;
  }

  let allowed = false;
  await verifyToken(req, res, () => {
    allowed = can(req.user, "report:view:any");
  });
  if (allowed) return true;
  if (!res.headersSent) {
    res.status(401).json({
      success: false,
      message: "Unauthorized cron trigger. Configure CRON_SECRET on Vercel or authenticate as Manager.",
    });
  }
  return false;
}

async function handleWorkReportCron(req, res) {
  const authorized = await authorizeWorkReportCron(req, res);
  if (!authorized) return;

  try {
    const [workReports, hrDigest, celebrations, pendingLeaveReminders, birthdayLeaves] = await Promise.all([
      runScheduledWorkReports({ slot: req.query?.slot || null }),
      sendDailyHrDigest({ force: false }).catch((err) => ({ error: err.message })),
      postDailyCelebrationsToChat().catch((err) => ({ error: err.message })),
      emitPendingLeaveReminders().catch((err) => ({ error: err.message })),
      autoApplyUpcomingBirthdayLeaves().catch((err) => ({ error: err.message })),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        slot: req.query?.slot || "scheduled",
        workReports,
        hrDigest,
        celebrations,
        pendingLeaveReminders,
        birthdayLeaves,
      },
    });
  } catch (error) {
    console.error("Vercel Cron Work Reports Error:", error);
    return res.status(500).json({ success: false, message: "Cron execution failed." });
  }
}

app.get("/api/cron/work-reports", handleWorkReportCron);
app.post("/api/cron/work-reports", handleWorkReportCron);

// ─── API Routes ─────────────────────────────────────────────────────────────

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/projects", projectRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/tickets", ticketRoutes);
app.use("/api/work-items", workItemsRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/meetings", meetingRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/leaves", leaveRoutes);
app.use("/api/timesheets", timesheetRoutes);

// ─── 404 Handler ────────────────────────────────────────────────────────────

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `API route ${req.originalUrl} not found.`,
  });
});

app.use((error, req, res, next) => {
  console.error("Request middleware failed:", error);
  if (res.headersSent) return next(error);
  return res.status(500).json({
    ok: false,
    error: { code: "REQUEST_FAILED", message: "The request could not be completed." },
    success: false,
    message: "The request could not be completed.",
  });
});

// ─── Export for Vercel ──────────────────────────────────────────────────────

module.exports = app;
  