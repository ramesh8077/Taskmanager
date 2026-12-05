const { POSITION_RANK } = require("../../shared/organization");

const positionOf = (user) => user?.position;
const rankOf = (user) => POSITION_RANK[positionOf(user)] || 0;
const idOf = (user) => Number(user?.id);

const POSITION_PERMISSIONS = Object.freeze({
  MANAGER: [
    "project:create",
    "project:view:own",
    "project:view:any",
    "task:create",
    "task:assign",
    "task:view:any",
    "task:update:any",
    "ticket:create",
    "ticket:assign",
    "ticket:view:any",
    "ticket:update:any",
    "user:view:any",
    "report:view:any",
    "settings:manage",
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "attendance:view:team",
    "attendance:view:any",
    "attendance:manage:any",
    "attendance:approve",
    "leave:approve",
    "attendance:settings:manage",
    "payroll:view:own",
    "payroll:manage",
    "payroll:export",
    "geofence:manage",
    "digest:manage",
    "timesheet:log:own",
    "timesheet:view:own",
    "timesheet:view:team",
    "timesheet:view:any",
    "timesheet:approve",
  ],
  EMPLOYEE: [
    "project:view:own",
    "ticket:assign",
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "payroll:view:own",
    "timesheet:log:own",
    "timesheet:view:own",
  ],
  INTERN: [
    "project:view:own",
    "ticket:assign",
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "payroll:view:own",
    "timesheet:log:own",
    "timesheet:view:own",
  ],
  SUB_MANAGER: [
    "project:create",
    "project:view:own",
    "task:create",
    "task:assign",
    "ticket:create",
    "ticket:assign",
    "user:view:team",
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "attendance:view:team",
    "attendance:approve",
    "leave:approve",
    "payroll:view:own",
    "timesheet:log:own",
    "timesheet:view:own",
    "timesheet:view:team",
    "timesheet:approve",
  ],
  TEAM_LEAD: [
    "project:view:own",
    "task:create",
    "task:assign",
    "ticket:create",
    "ticket:assign",
    "user:view:team",
    "attendance:view:own",
    "attendance:mark:own",
    "leave:apply:own",
    "attendance:view:team",
    "attendance:approve",
    "leave:approve",
    "payroll:view:own",
    "timesheet:log:own",
    "timesheet:view:own",
    "timesheet:view:team",
    "timesheet:approve",
  ],
});

function permissionsForPosition(user, grantedPermissions = []) {
  const permissions = [...new Set([
    ...grantedPermissions,
    ...(POSITION_PERMISSIONS[user?.position] || []),
  ])];
  if (user?.position !== "INTERN") return permissions;
  const restricted = new Set([
    "project:create",
    "task:create",
    "task:assign",
    "task:update:any",
    "ticket:update:any",
  ]);
  return permissions.filter((permission) => !restricted.has(permission));
}

function isManager(actor) {
  return positionOf(actor) === "MANAGER";
}

function canManageDeadlines(actor) {
  return Boolean(actor?.canExtendDeadline) || ["MANAGER", "SUB_MANAGER", "TEAM_LEAD"].includes(positionOf(actor));
}

function canManagePriority(actor) {
  return ["MANAGER", "SUB_MANAGER", "TEAM_LEAD"].includes(positionOf(actor));
}

function canViewUser(actor, target) {
  if (!actor || !target) return false;
  if (idOf(actor) === idOf(target)) return true;
  if (isManager(actor)) return true;
  return (
    actor.department === target.department &&
    rankOf(actor) > rankOf(target)
  );
}

function canAssignTask(actor, assignee) {
  if (!actor || !assignee) return false;
  if (isManager(actor)) return true;
  return (
    actor.department === assignee.department &&
    rankOf(actor) > rankOf(assignee)
  );
}

function taskAssignee(task) {
  return task?.assignee || task?.assignedUser || task?.assignedToUser || null;
}

function canEditTask(actor, task) {
  if (!actor || !task) return false;
  return isManager(actor) || canAssignTask(actor, taskAssignee(task));
}

function canEditDeadline(actor, task) {
  if (!actor || !task) return false;
  if (canEditTask(actor, task)) return true;
  if (!actor.canExtendDeadline) return false;
  const assignedUserId = task.assignedToId ?? task.assignedTo ?? taskAssignee(task)?.id;
  return assignedUserId != null && idOf(actor) === Number(assignedUserId);
}

function canUpdateProgress(actor, task) {
  if (!actor || !task) return false;
  if (isManager(actor)) return true;

  const assignee = taskAssignee(task);
  const assignedUserId =
    task.assignedToId ?? task.assignedTo ?? assignee?.id;
  if (assignedUserId != null && idOf(actor) === Number(assignedUserId)) {
    return true;
  }
  return canAssignTask(actor, assignee);
}

function canDeleteTask(actor, task) {
  if (!actor || !task) return false;
  if (isManager(actor)) return true;

  const creatorId =
    task.createdById ?? task.createdBy ?? task.assignedById ?? task.assignedBy;
  return (
    creatorId != null &&
    idOf(actor) === Number(creatorId) &&
    canAssignTask(actor, taskAssignee(task))
  );
}

module.exports = {
  POSITION_RANK,
  permissionsForPosition,
  isManager,
  canManageDeadlines,
  canManagePriority,
  canViewUser,
  canAssignTask,
  canEditTask,
  canEditDeadline,
  canUpdateProgress,
  canDeleteTask,
};
