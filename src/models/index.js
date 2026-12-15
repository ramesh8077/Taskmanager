/**
 * Models Index File
 * 
 * This is the central hub for Sequelize:
 *   1. Creates the Sequelize instance connected to MySQL.
 *   2. Imports all models and registers them with the instance.
 *   3. Defines all inter-model associations (relationships).
 *   4. Exports the `db` object for use across the application.
 */

const { Sequelize } = require("sequelize");
const dbConfig = require("../config/db.config");

// ─── 1. Create Sequelize Instance ────────────────────────────────────────────

const sequelize = new Sequelize(dbConfig.DB, dbConfig.USER, dbConfig.PASSWORD, {
  host: dbConfig.HOST,
  port: dbConfig.PORT,
  dialect: dbConfig.dialect,
  dialectModule: require("mysql2"),
  pool: dbConfig.pool,
  dialectOptions: dbConfig.dialectOptions,
  logging: dbConfig.logging,
});

// ─── 2. Initialize Models ───────────────────────────────────────────────────

const db = {};

db.Sequelize = Sequelize;   // Class reference (for DataTypes, Op, etc.)
db.sequelize = sequelize;    // Instance reference (for queries, sync, etc.)

// Register models
db.User = require("./user.model")(sequelize);
db.Project = require("./project.model")(sequelize);
db.Task = require("./task.model")(sequelize);
db.TaskHistory = require("./taskHistory.model")(sequelize);
db.Ticket = require("./ticket.model")(sequelize);
db.TicketComment = require("./ticketComment.model")(sequelize);
db.TicketHistory = require("./ticketHistory.model")(sequelize);
db.TicketAttachment = require("./ticketAttachment.model")(sequelize);
db.Notification = require("./notification.model")(sequelize);
db.ChatMessage = require("./chatMessage.model")(sequelize);
db.ChatAttachment = require("./chatAttachment.model")(sequelize);
db.ChatAttachmentChunk = require("./chatAttachmentChunk.model")(sequelize);
db.ChatMessageReceipt = require("./chatMessageReceipt.model")(sequelize);
db.ChatMessageHidden = require("./chatMessageHidden.model")(sequelize);
db.PushSubscription = require("./pushSubscription.model")(sequelize);
db.Meeting = require("./meeting.model")(sequelize);
db.MeetingParticipant = require("./meetingParticipant.model")(sequelize);
db.MeetingAttendance = require("./meetingAttendance.model")(sequelize);
db.DeadlineHistory = require("./deadlineHistory.model")(sequelize);
db.DeadlineExtensionRequest = require("./deadlineExtensionRequest.model")(sequelize);
db.ActivityLog = require("./activityLog.model")(sequelize);
db.Role = require("./role.model")(sequelize);
db.Permission = require("./permission.model")(sequelize);
db.RolePermission = require("./rolePermission.model")(sequelize);
db.AttendanceSetting = require("./attendanceSetting.model")(sequelize);
db.AttendancePreference = require("./attendancePreference.model")(sequelize);
db.AttendanceRecord = require("./attendanceRecord.model")(sequelize);
db.AttendanceSession = require("./attendanceSession.model")(sequelize);
db.AttendanceRequest = require("./attendanceRequest.model")(sequelize);
db.LeaveRequest = require("./leaveRequest.model")(sequelize);
db.AttendanceHoliday = require("./attendanceHoliday.model")(sequelize);
db.AttendanceShift = require("./attendanceShift.model")(sequelize);
db.AttendanceCelebration = require("./attendanceCelebration.model")(sequelize);
db.GeoFenceLocation = require("./geoFenceLocation.model")(sequelize);
db.EmployeePayrollProfile = require("./employeePayrollProfile.model")(sequelize);
db.TimesheetEntry = require("./timesheetEntry.model")(sequelize);
db.NotificationLog = require("./notificationLog.model")(sequelize);

// ─── 3. Define Associations ─────────────────────────────────────────────────

/**
 * USER ↔ PROJECT (One-to-Many)
 * 
 * - A User (Admin) can create many Projects.
 * - Each Project belongs to exactly one User (the creator/Admin).
 * 
 * FK: projects.created_by → users.id
 */
db.User.hasMany(db.Project, {
  foreignKey: "createdBy",
  as: "projects",           // User.getProjects(), include: { as: "projects" }
  onDelete: "CASCADE",      // If user is deleted, delete their projects too
  onUpdate: "CASCADE",
});

db.User.belongsTo(db.User, {
  foreignKey: "createdById",
  as: "createdByUser",
});
db.User.belongsTo(db.User, {
  foreignKey: "reportsToId",
  as: "reportsTo",
});
db.User.hasMany(db.User, {
  foreignKey: "createdById",
  as: "managedUsers",
});
db.User.hasMany(db.User, {
  foreignKey: "reportsToId",
  as: "directReports",
});

db.Project.belongsTo(db.User, {
  foreignKey: "createdBy",
  as: "creator",            // Project.getCreator(), include: { as: "creator" }
});

/**
 * PROJECT ↔ TASK (One-to-Many)
 * 
 * - A Project can have many Tasks.
 * - A Task may optionally belong to a Project.
 * 
 * FK: tasks.project_id → projects.id
 */
db.Project.hasMany(db.Task, {
  foreignKey: "projectId",
  as: "tasks",              // Project.getTasks(), include: { as: "tasks" }
  onDelete: "CASCADE",      // If project is deleted, delete its tasks too
  onUpdate: "CASCADE",
});

db.Task.belongsTo(db.Project, {
  foreignKey: "projectId",
  as: "project",            // Task.getProject(), include: { as: "project" }
});

/**
 * USER ↔ TASK (One-to-Many) — Assignment
 * 
 * - A User (Member) can be assigned many Tasks.
 * - Each Task is assigned to exactly one User.
 * 
 * FK: tasks.assigned_to → users.id
 */
db.User.hasMany(db.Task, {
  foreignKey: "assignedTo",
  as: "assignedTasks",      // User.getAssignedTasks()
  onDelete: "SET NULL",     // If user is deleted, unassign their tasks (don't delete)
  onUpdate: "CASCADE",
});

db.Task.belongsTo(db.User, {
  foreignKey: "assignedTo",
  as: "assignee",           // Task.getAssignee(), include: { as: "assignee" }
});

db.User.hasMany(db.Task, {
  foreignKey: "assignedById",
  as: "assignedTasksByUser",
});
db.Task.belongsTo(db.User, {
  foreignKey: "assignedById",
  as: "assignedByUser",
});
db.Task.belongsTo(db.User, {
  foreignKey: "createdById",
  as: "creator",
});
db.Task.hasMany(db.DeadlineHistory, {
  foreignKey: "taskId",
  as: "deadlineHistory",
});
db.DeadlineHistory.belongsTo(db.Task, {
  foreignKey: "taskId",
  as: "task",
});
db.Ticket.hasMany(db.DeadlineHistory, {
  foreignKey: "ticketId",
  as: "deadlineHistory",
});
db.DeadlineHistory.belongsTo(db.Ticket, {
  foreignKey: "ticketId",
  as: "ticket",
});
db.User.hasMany(db.DeadlineHistory, {
  foreignKey: "changedById",
  as: "deadlineChanges",
});
db.DeadlineHistory.belongsTo(db.User, {
  foreignKey: "changedById",
  as: "changedByUser",
});
db.Task.hasMany(db.DeadlineExtensionRequest, {
  foreignKey: "taskId",
  as: "deadlineExtensionRequests",
});
db.DeadlineExtensionRequest.belongsTo(db.Task, {
  foreignKey: "taskId",
  as: "task",
});
db.User.hasMany(db.DeadlineExtensionRequest, {
  foreignKey: "requestedById",
  as: "deadlineRequests",
});
db.DeadlineExtensionRequest.belongsTo(db.User, {
  foreignKey: "requestedById",
  as: "requester",
});
db.User.hasMany(db.DeadlineExtensionRequest, {
  foreignKey: "reviewedById",
  as: "reviewedDeadlineRequests",
});
db.DeadlineExtensionRequest.belongsTo(db.User, {
  foreignKey: "reviewedById",
  as: "reviewer",
});
db.User.hasMany(db.ActivityLog, { foreignKey: "actorId", as: "activityLogs" });
db.ActivityLog.belongsTo(db.User, { foreignKey: "actorId", as: "actor" });

db.Role.belongsToMany(db.Permission, {
  through: db.RolePermission,
  foreignKey: "roleId",
  otherKey: "permissionId",
  as: "permissions",
});
db.Permission.belongsToMany(db.Role, {
  through: db.RolePermission,
  foreignKey: "permissionId",
  otherKey: "roleId",
  as: "roles",
});
db.Role.hasMany(db.RolePermission, { foreignKey: "roleId", as: "roleGrants" });
db.RolePermission.belongsTo(db.Role, { foreignKey: "roleId", as: "role" });
db.Permission.hasMany(db.RolePermission, {
  foreignKey: "permissionId",
  as: "permissionGrants",
});
db.RolePermission.belongsTo(db.Permission, {
  foreignKey: "permissionId",
  as: "permission",
});

/**
 * TASK ↔ TASK_HISTORY (One-to-Many)
 * 
 * - A Task can have many history entries.
 * - Each history entry belongs to exactly one Task.
 * 
 * FK: task_history.task_id → tasks.id
 */
db.Task.hasMany(db.TaskHistory, {
  foreignKey: "taskId",
  as: "history",
  onDelete: "CASCADE",
  onUpdate: "CASCADE",
});

db.TaskHistory.belongsTo(db.Task, {
  foreignKey: "taskId",
  as: "task",
});

/**
 * USER ↔ TASK_HISTORY (One-to-Many)
 * 
 * - A User can make many history entries (changes).
 * - Each history entry tracks who made the change.
 * 
 * FK: task_history.changed_by → users.id
 */
db.User.hasMany(db.TaskHistory, {
  foreignKey: "changedBy",
  as: "changes",
  onDelete: "SET NULL",
  onUpdate: "CASCADE",
});

db.TaskHistory.belongsTo(db.User, {
  foreignKey: "changedBy",
  as: "changedByUser",
});

/**
 * TICKET ASSOCIATIONS
 */
db.User.hasMany(db.Ticket, {
  foreignKey: "createdBy",
  as: "createdTickets",
});
db.Ticket.belongsTo(db.User, {
  foreignKey: "createdBy",
  as: "creator",
});

db.User.hasMany(db.Ticket, {
  foreignKey: "assignedTo",
  as: "assignedTickets",
});
db.Ticket.belongsTo(db.User, {
  foreignKey: "assignedTo",
  as: "assignee",
});

/**
 * TICKET COMMENT ASSOCIATIONS
 */
db.Ticket.hasMany(db.TicketComment, {
  foreignKey: "ticketId",
  as: "comments",
  onDelete: "CASCADE",
});
db.TicketComment.belongsTo(db.Ticket, {
  foreignKey: "ticketId",
  as: "ticket",
});

db.User.hasMany(db.TicketComment, {
  foreignKey: "userId",
  as: "ticketComments",
});
db.TicketComment.belongsTo(db.User, {
  foreignKey: "userId",
  as: "user",
});

/**
 * TICKET HISTORY ASSOCIATIONS
 */
db.Ticket.hasMany(db.TicketHistory, {
  foreignKey: "ticketId",
  as: "history",
  onDelete: "CASCADE",
});
db.TicketHistory.belongsTo(db.Ticket, {
  foreignKey: "ticketId",
  as: "ticket",
});

db.User.hasMany(db.TicketHistory, {
  foreignKey: "changedBy",
  as: "ticketChanges",
});
db.TicketHistory.belongsTo(db.User, {
  foreignKey: "changedBy",
  as: "changedByUser",
});
db.Ticket.belongsTo(db.User, { foreignKey: "resolvedBy", as: "resolver" });
db.User.hasMany(db.Ticket, { foreignKey: "resolvedBy", as: "resolvedTickets" });
db.Ticket.belongsTo(db.Project, { foreignKey: "projectId", as: "project" });
db.Ticket.belongsTo(db.Task, { foreignKey: "taskId", as: "relatedTask" });

db.Ticket.hasMany(db.TicketAttachment, {
  foreignKey: "ticketId",
  as: "attachments",
  onDelete: "CASCADE",
});
db.TicketAttachment.belongsTo(db.Ticket, { foreignKey: "ticketId", as: "ticket" });
db.TicketAttachment.belongsTo(db.User, { foreignKey: "uploadedBy", as: "uploader" });
db.User.hasMany(db.TicketAttachment, { foreignKey: "uploadedBy", as: "ticketAttachments" });
db.User.hasMany(db.Notification, { foreignKey: "userId", as: "notifications", onDelete: "CASCADE" });
db.Notification.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.ChatMessage, { foreignKey: "userId", as: "chatMessages" });
db.ChatMessage.belongsTo(db.User, { foreignKey: "userId", as: "author" });
db.ChatMessage.belongsTo(db.ChatMessage, { foreignKey: "replyToId", as: "replyTo" });
db.ChatMessage.hasMany(db.ChatMessage, { foreignKey: "replyToId", as: "replies" });
db.ChatMessage.hasMany(db.ChatAttachment, { foreignKey: "messageId", as: "attachments", onDelete: "CASCADE" });
db.ChatAttachment.belongsTo(db.ChatMessage, { foreignKey: "messageId", as: "chatMessage" });
db.ChatAttachment.hasMany(db.ChatAttachmentChunk, { foreignKey: "attachmentId", as: "chunks", onDelete: "CASCADE" });
db.ChatAttachmentChunk.belongsTo(db.ChatAttachment, { foreignKey: "attachmentId", as: "attachment" });
db.ChatAttachment.belongsTo(db.User, { foreignKey: "uploadedBy", as: "uploader" });
db.User.hasMany(db.ChatAttachment, { foreignKey: "uploadedBy", as: "chatAttachments" });
db.ChatMessage.hasMany(db.ChatMessageReceipt, { foreignKey: "messageId", as: "receipts", onDelete: "CASCADE" });
db.ChatMessageReceipt.belongsTo(db.ChatMessage, { foreignKey: "messageId", as: "chatMessage" });
db.ChatMessageReceipt.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.ChatMessageReceipt, { foreignKey: "userId", as: "chatReceipts" });
db.ChatMessage.hasMany(db.ChatMessageHidden, { foreignKey: "messageId", as: "hiddenEntries", onDelete: "CASCADE" });
db.ChatMessageHidden.belongsTo(db.ChatMessage, { foreignKey: "messageId", as: "chatMessage" });
db.ChatMessageHidden.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.ChatMessageHidden, { foreignKey: "userId", as: "hiddenChatMessages" });
db.User.hasMany(db.PushSubscription, { foreignKey: "userId", as: "pushSubscriptions", onDelete: "CASCADE" });
db.PushSubscription.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.Meeting, { foreignKey: "hostId", as: "hostedMeetings" });
db.Meeting.belongsTo(db.User, { foreignKey: "hostId", as: "host" });
db.Meeting.hasMany(db.MeetingParticipant, { foreignKey: "meetingId", as: "participants", onDelete: "CASCADE" });
db.MeetingParticipant.belongsTo(db.Meeting, { foreignKey: "meetingId", as: "meeting" });
db.MeetingParticipant.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.MeetingParticipant, { foreignKey: "userId", as: "meetingMemberships" });
db.Meeting.hasMany(db.MeetingAttendance, { foreignKey: "meetingId", as: "attendance", onDelete: "CASCADE" });
db.MeetingAttendance.belongsTo(db.Meeting, { foreignKey: "meetingId", as: "meeting" });
db.MeetingAttendance.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.MeetingAttendance, { foreignKey: "userId", as: "meetingAttendance" });

db.User.hasOne(db.AttendancePreference, { foreignKey: "userId", as: "attendancePreference", onDelete: "CASCADE" });
db.AttendancePreference.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.AttendanceSetting.belongsTo(db.User, { foreignKey: "updatedById", as: "updatedBy" });
db.User.hasMany(db.AttendanceRecord, { foreignKey: "userId", as: "attendanceRecords", onDelete: "CASCADE" });
db.AttendanceRecord.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.AttendanceRecord.belongsTo(db.User, { foreignKey: "updatedById", as: "updatedBy" });
db.AttendanceRecord.hasMany(db.AttendanceSession, { foreignKey: "attendanceRecordId", as: "sessions", onDelete: "CASCADE" });
db.AttendanceSession.belongsTo(db.AttendanceRecord, { foreignKey: "attendanceRecordId", as: "record" });
db.AttendanceSession.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.User.hasMany(db.AttendanceSession, { foreignKey: "userId", as: "attendanceSessions", onDelete: "CASCADE" });
db.User.hasMany(db.AttendanceRequest, { foreignKey: "userId", as: "attendanceRequests", onDelete: "CASCADE" });
db.AttendanceRequest.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.AttendanceRequest.belongsTo(db.User, { foreignKey: "reviewedById", as: "reviewer" });
db.AttendanceRequest.belongsTo(db.AttendanceSession, { foreignKey: "sessionId", as: "session" });
db.User.hasMany(db.LeaveRequest, { foreignKey: "userId", as: "leaveRequests", onDelete: "CASCADE" });
db.LeaveRequest.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.LeaveRequest.belongsTo(db.User, { foreignKey: "reviewedById", as: "reviewer" });
db.AttendanceShift.hasMany(db.AttendancePreference, { foreignKey: "shiftId", as: "preferences" });
db.AttendancePreference.belongsTo(db.AttendanceShift, { foreignKey: "shiftId", as: "shift" });
db.AttendanceShift.belongsTo(db.User, { foreignKey: "createdById", as: "creator" });
db.AttendanceHoliday.belongsTo(db.User, { foreignKey: "createdById", as: "creator" });
db.AttendanceCelebration.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.AttendanceCelebration.belongsTo(db.ChatMessage, { foreignKey: "chatMessageId", as: "chatMessage" });

db.GeoFenceLocation.belongsTo(db.User, { foreignKey: "createdById", as: "creator" });
db.User.hasOne(db.EmployeePayrollProfile, { foreignKey: "userId", as: "payrollProfile", onDelete: "CASCADE" });
db.EmployeePayrollProfile.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.EmployeePayrollProfile.belongsTo(db.User, { foreignKey: "updatedById", as: "updatedBy" });
db.AttendanceShift.hasMany(db.AttendanceRecord, { foreignKey: "shiftId", as: "attendanceRecords" });
db.AttendanceRecord.belongsTo(db.AttendanceShift, { foreignKey: "shiftId", as: "shift" });

db.User.hasMany(db.TimesheetEntry, { foreignKey: "userId", as: "timesheetEntries", onDelete: "CASCADE" });
db.TimesheetEntry.belongsTo(db.User, { foreignKey: "userId", as: "user" });
db.TimesheetEntry.belongsTo(db.User, { foreignKey: "reviewedById", as: "reviewer" });
db.TimesheetEntry.belongsTo(db.AttendanceRecord, { foreignKey: "attendanceRecordId", as: "attendanceRecord" });
db.AttendanceRecord.hasMany(db.TimesheetEntry, { foreignKey: "attendanceRecordId", as: "timesheetEntries" });
db.TimesheetEntry.belongsTo(db.Project, { foreignKey: "projectId", as: "project" });
db.Project.hasMany(db.TimesheetEntry, { foreignKey: "projectId", as: "timesheetEntries" });
db.TimesheetEntry.belongsTo(db.Task, { foreignKey: "taskId", as: "task" });
db.Task.hasMany(db.TimesheetEntry, { foreignKey: "taskId", as: "timesheetEntries" });
db.NotificationLog.belongsTo(db.User, { foreignKey: "userId", as: "user" });

const { sendPushForNotification } = require("../lib/pushNotifications");
const dispatchPush = (notification, transaction) => {
  const send = () => sendPushForNotification(notification.get({ plain: true }));
  if (transaction) transaction.afterCommit(send);
  else return send();
};
db.Notification.addHook("afterCreate", "send-browser-push", (notification, options) => {
  return dispatchPush(notification, options.transaction);
});
db.Notification.addHook("afterBulkCreate", "send-browser-push-bulk", (notifications, options) => {
  const sendAll = () => Promise.all(notifications.map((notification) =>
    sendPushForNotification(notification.get({ plain: true }))
  ));
  if (options.transaction) options.transaction.afterCommit(sendAll);
  else return sendAll();
});

module.exports = db;
