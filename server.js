/**
 * Server Entry Point
 * 
 * Bootstraps the Express application:
 *   1. Loads environment variables.
 *   2. Configures essential middleware (CORS, JSON parsing, Cookie parsing).
 *   3. Authenticates & syncs the Sequelize database connection.
 *   4. Mounts route handlers.
 *   5. In production: also serves the Next.js frontend.
 *   6. Starts the HTTP server.
 */

require("dotenv").config();

const express = require("express");
const { createServer } = require("http");

const cors = require("cors");

const cookieParser = require("cookie-parser");
const path = require("path");
const appConfig = require("./src/config/app.config");
const db = require("./src/models");
const apiResponse = require("./src/middlewares/apiResponse");
const { emitDeadlineNotifications } = require("./src/controllers/ticketWorkflowController");
const { emitMissedCheckoutReminders } = require("./src/controllers/attendanceController");
const { sendDailyHrDigest, emitPendingLeaveReminders } = require("./src/lib/hrDigest");
const { runScheduledWorkReports } = require("./src/lib/workReportEmails");
const { postDailyCelebrationsToChat } = require("./src/lib/celebrations");
const { autoApplyUpcomingBirthdayLeaves } = require("./src/lib/birthdayLeaveAutoApply");
const { attachRealtimeNotifications } = require("./src/lib/realtimeNotifications");

// ─── Import Routes ──────────────────────────────────────────────────────────

const authRoutes = require("./src/routes/authRoutes");
const userRoutes = require("./src/routes/userRoutes");
const projectRoutes = require("./src/routes/projectRoutes");
const taskRoutes = require("./src/routes/taskRoutes");
const ticketRoutes = require("./src/routes/ticketRoutes");
const workItemsRoutes = require("./src/routes/workItemsRoutes");
const reportRoutes = require("./src/routes/reportRoutes");
const settingsRoutes = require("./src/routes/settingsRoutes");
const meetingRoutes = require("./src/routes/meetingRoutes");
const chatRoutes = require("./src/routes/chatRoutes");
const aiRoutes = require("./src/routes/aiRoutes");
const attendanceRoutes = require("./src/routes/attendanceRoutes");
const leaveRoutes = require("./src/routes/leaveRoutes");
const timesheetRoutes = require("./src/routes/timesheetRoutes");

// ─── Initialize Express App ─────────────────────────────────────────────────

const app = express();
app.set("trust proxy", 1);

// ─── Middleware ──────────────────────────────────────────────────────────────

// Enable CORS for all origins (tighten in production)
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
    credentials: true, // Required for cookies to be sent cross-origin
  })
);

// Parse incoming JSON payloads
app.use(express.json({ limit: "10mb" }));

// Parse URL-encoded form data
app.use(express.urlencoded({ extended: true }));

// Parse cookies from incoming requests (needed for JWT auth)
app.use(cookieParser());
app.use(apiResponse);

// ─── Health Check Route ─────────────────────────────────────────────────────

app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Team Task Manager API is running.",
    environment: appConfig.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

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

// ─── Database Sync & Server Start ────────────────────────────────────────────

const PORT = appConfig.PORT;

const startServer = async () => {
  try {
    if (!appConfig.JWT_SECRET || appConfig.JWT_SECRET.length < 32) {
      throw new Error("JWT_SECRET must contain at least 32 characters.");
    }
    // Test database connection
    await db.sequelize.authenticate();
    console.log("✅ Database connection established successfully.");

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
      "202611160002-push-subscriptions.js",
      "202611170001-meetings.js",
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
      "202612160001-attendance-streak-history.js",
      "202612080001-late-cover-tracking.js",
    ];
    const missingMigrations = requiredMigrations.filter(
      (migration) => !migrationRows.some((row) => row.migration_name === migration)
    );
    if (missingMigrations.length) {
      throw new Error("Database migrations are missing. Run `npm run db:migrate` before starting the server.");
    }
    console.log("✅ Database migrations are current.");
    emitDeadlineNotifications().catch((error) => {
      console.error("Unable to generate ticket deadline notifications:", error);
    });
    emitMissedCheckoutReminders().catch((error) => {
      console.error("Unable to generate missed check-out reminders:", error);
    });
    emitPendingLeaveReminders().catch((error) => {
      console.error("Unable to generate pending leave reminders:", error);
    });
    sendDailyHrDigest({ force: false }).catch((error) => {
      console.error("Unable to send daily HR digest:", error);
    });
    runScheduledWorkReports().catch((error) => {
      console.error("Unable to run scheduled work reports:", error);
    });
    postDailyCelebrationsToChat().catch((error) => {
      console.error("Unable to post daily celebrations:", error);
    });
    autoApplyUpcomingBirthdayLeaves().catch((error) => {
      console.error("Unable to auto-apply upcoming birthday leaves:", error);
    });
    setInterval(() => {
      emitDeadlineNotifications().catch((error) => {
        console.error("Unable to generate ticket deadline notifications:", error);
      });
      emitMissedCheckoutReminders().catch((error) => {
        console.error("Unable to generate missed check-out reminders:", error);
      });
      emitPendingLeaveReminders().catch((error) => {
        console.error("Unable to generate pending leave reminders:", error);
      });
      postDailyCelebrationsToChat().catch((error) => {
        console.error("Unable to post daily celebrations:", error);
      });
      autoApplyUpcomingBirthdayLeaves().catch((error) => {
        console.error("Unable to auto-apply upcoming birthday leaves:", error);
      });
    }, 60 * 60 * 1000).unref();
    // Check every 5 minutes so the 10:30 AM Daily HR Digest and To-Do / EOD / Monthly emails dispatch promptly
    setInterval(() => {
      sendDailyHrDigest({ force: false }).catch((error) => {
        console.error("Unable to send scheduled daily HR digest:", error);
      });
      runScheduledWorkReports().catch((error) => {
        console.error("Unable to run scheduled work reports:", error);
      });
    }, 5 * 60 * 1000).unref();

    if (appConfig.NODE_ENV === "production") {
      await setupNextJS();
    } else {
      app.use((req, res) => {
        res.status(404).json({
          success: false,
          message: `Route ${req.originalUrl} not found. Backend API sirf /api routes par kaam karti hai.`,
        });
      });
    }

    // Start Express server — bind to 0.0.0.0 for Railway/Docker compatibility
    const httpServer = createServer(app);
    attachRealtimeNotifications(httpServer);
    httpServer.listen(PORT, "0.0.0.0", () => {
      console.log(`\n🚀 Server is running on http://0.0.0.0:${PORT}`);
      console.log(`📡 Environment: ${appConfig.NODE_ENV}`);
      console.log(`🔐 Auth     → /api/auth`);
      console.log(`👥 Users    → /api/users`);
      console.log(`📁 Projects → /api/projects`);
      console.log(`✅ Tasks    → /api/tasks`);
      console.log(`🎫 Tickets  → /api/tickets\n`);
    });

} catch (error) {
  console.error("❌ Unable to start server:");
  console.dir(error, { depth: null });
  process.exit(1);
}
};

/**
 * Setup Next.js as request handler within Express (Production only)
 * 
 * Express handles /api/* routes (defined above).
 * Everything else is forwarded to Next.js (pages, static assets, etc.)
 */
async function setupNextJS() {
  try {
    const next = require("next");
    const frontendDir = path.join(__dirname, "frontend");

    const nextApp = next({
      dev: false,
      dir: frontendDir,
    });

    await nextApp.prepare();
    console.log("✅ Next.js frontend prepared successfully.");

    const nextHandler = nextApp.getRequestHandler();

    // Serve all non-API routes through Next.js
    app.all("*", (req, res) => {
      return nextHandler(req, res);
    });
  } catch (error) {
    console.error("⚠️ Next.js setup failed, serving API only:", error.message);
    // Fallback: just add 404 handler for non-API routes
    // app.use((req, res) => {
    //   res.status(404).json({
    //     success: false,
    //     message: `Route ${req.originalUrl} not found.`,
    //   });
    // });
  }
}

startServer();
