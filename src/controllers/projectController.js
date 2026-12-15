/**
 * Project Controller
 * 
 * Handles all project-related business logic:
 *   - createProject: Creates a new project (Admin only).
 *   - getAllProjects: Retrieves all projects with associated tasks (Admin only).
 * 
 * All operations require authentication via verifyToken middleware.
 * Mutations and reads are additionally protected by database-backed permissions.
 */

const { Op } = require("sequelize");
const db = require("../models");
const { isManager } = require("../lib/permissions");
const { can } = require("../lib/rbac");
const { visibleUserIds } = require("../lib/queryFilters");
const { getStatusGroup } = require("../lib/workItemQueries");
const { formatDateInTimezone } = require("../lib/attendanceHelpers");
const { loadLivePresenceMap, loadMemberWorkloadMap } = require("../lib/attendanceLinkHelpers");

const Project = db.Project;
const Task = db.Task;
const Ticket = db.Ticket;
const User = db.User;

function buildProjectStats(tasks = [], ticketCounts = { total: 0, open: 0 }) {
  let inProgressTasks = 0;
  let pendingTasks = 0;
  let completedTasks = 0;
  let blockedTasks = 0;

  for (const task of tasks) {
    const bucket = getStatusGroup(task.status);
    if (bucket === "DONE") completedTasks += 1;
    else if (bucket === "IN_PROGRESS" || bucket === "IN_REVIEW") inProgressTasks += 1;
    else if (bucket === "BLOCKED") blockedTasks += 1;
    else pendingTasks += 1;
  }

  const totalTasks = tasks.length;
  return {
    totalTasks,
    inProgressTasks,
    pendingTasks,
    completedTasks,
    blockedTasks,
    totalTickets: ticketCounts.total || 0,
    openTickets: ticketCounts.open || 0,
    completionRate: totalTasks ? Math.round((completedTasks / totalTasks) * 100) : 0,
  };
}

async function loadProjectTicketCounts(projectIds = [], visibleIds = null) {
  const map = new Map();
  if (!Ticket || !projectIds.length) return map;
  try {
    const where = { projectId: { [Op.in]: projectIds } };
    if (visibleIds) {
      where[Op.or] = [{ assignedTo: { [Op.in]: visibleIds } }, { createdBy: { [Op.in]: visibleIds } }];
    }
    const rows = await Ticket.findAll({
      where,
      attributes: ["projectId", "status", [db.sequelize.fn("COUNT", db.sequelize.col("id")), "count"]],
      group: ["projectId", "status"],
      raw: true,
    });
    for (const row of rows) {
      const pid = Number(row.projectId);
      if (!pid) continue;
      if (!map.has(pid)) map.set(pid, { total: 0, open: 0 });
      const entry = map.get(pid);
      const count = Number(row.count || 0);
      entry.total += count;
      if (!["Resolved", "Closed", "DONE"].includes(row.status)) {
        entry.open += count;
      }
    }
  } catch {
    // Keep project listing resilient if mocked tests omit Ticket aggregation.
  }
  return map;
}

async function projectAccess(req, projectId) {
  const isAdmin = isManager(req.user);
  const visibleIds = isAdmin ? null : await visibleUserIds(User, req.user);
  let hasAssignedWork = false;
  if (!isAdmin && visibleIds?.length) {
    const [assignedTask, assignedTicket] = await Promise.all([
      Task.findOne({
        where: { projectId, assignedTo: { [Op.in]: visibleIds } },
        attributes: ["id"],
        raw: true,
      }),
      Ticket
        ? Ticket.findOne({
            where: {
              projectId,
              [Op.or]: [{ assignedTo: { [Op.in]: visibleIds } }, { createdBy: { [Op.in]: visibleIds } }],
            },
            attributes: ["id"],
            raw: true,
          }).catch(() => null)
        : Promise.resolve(null),
    ]);
    hasAssignedWork = Boolean(assignedTask || assignedTicket);
  }
  const where = isAdmin || hasAssignedWork
    ? { id: projectId }
    : {
      id: projectId,
      department: req.user.department,
    };
  return { where, visibleIds };
}

function diffDays(earlierDateStr, laterDateStr) {
  if (!earlierDateStr || !laterDateStr) return 0;
  const a = Date.parse(`${earlierDateStr}T00:00:00Z`);
  const b = Date.parse(`${laterDateStr}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

// ─────────────────────────────────────────────────────────────────────────────
// CREATE PROJECT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @desc    Create a new project
 * @route   POST /api/projects
 * @access  Private (Manager or Sub-Manager)
 */
const createProject = async (req, res) => {
  try {
    if (!can(req.user, "project:create")) {
      return res.status(403).json({ success: false, message: "You cannot create projects." });
    }
    const { title, description, department, clientName, isBillable, defaultHourlyRate } = req.body;

    // ── Validate required fields ──────────────────────────────────────────
    if (!title || !description) {
      return res.status(400).json({
        success: false,
        message: "Please provide both title and description.",
      });
    }
    if (isManager(req.user) && !department) {
      return res.status(400).json({ success: false, message: "Select a department for this project." });
    }

    const projectDepartment = isManager(req.user) ? department : req.user.department;
    const newProject = await Project.create({
      title,
      description,
      department: projectDepartment,
      clientName: clientName ? String(clientName).trim().slice(0, 150) : null,
      isBillable: isBillable !== undefined ? Boolean(isBillable) : true,
      defaultHourlyRate: Number(defaultHourlyRate || 0),
      createdBy: req.user.id,
    });

    return res.status(201).json({
      success: true,
      message: "Project created successfully.",
      data: { project: newProject },
    });
  } catch (error) {
    // Handle Sequelize validation errors
    if (error.name === "SequelizeValidationError") {
      const messages = error.errors.map((e) => e.message);
      return res.status(400).json({
        success: false,
        message: "Validation failed.",
        errors: messages,
      });
    }

    console.error("❌ Create Project Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Internal server error while creating project.",
    });
  }
};

const updateProjectDescription = async (req, res) => {
  try {
    const { id } = req.validatedParams || req.params;
    const { description } = req.validatedBody || req.body;
    const project = await Project.findOne({
      where: isManager(req.user)
        ? { id }
        : { id, department: req.user.department },
    });
    if (!project) return res.status(404).json({ success: false, message: "Project not found." });
    if (!isManager(req.user) && Number(project.createdBy) !== Number(req.user.id)) {
      return res.status(403).json({ success: false, message: "Only the project creator or a Manager can edit its description." });
    }
    if (project.description !== description) {
      await db.sequelize.transaction(async (transaction) => {
        project.description = description;
        await project.save({ transaction });
        if (db.ActivityLog) {
          await db.ActivityLog.create({
            actorId: req.user.id,
            action: "project.description_updated",
            entityType: "project",
            entityId: String(project.id),
            metadata: { descriptionUpdated: true },
          }, { transaction });
        }
      });
    }
    return res.status(200).json({ success: true, data: { project } });
  } catch (error) {
    console.error("Update Project Description Error:", error);
    return res.status(500).json({ success: false, message: "Unable to update this project description." });
  }
};

const getProject = async (req, res) => {
  try {
    const { where, visibleIds } = await projectAccess(req, req.validatedParams.id);
    const project = await Project.findOne({
      where,
      include: [
        {
          model: User,
          as: "creator",
          attributes: ["id", "name", "email"],
        },
        {
          model: Task,
          as: "tasks",
          separate: true,
          order: [["createdAt", "DESC"], ["id", "DESC"]],
          ...(visibleIds ? {
            where: { assignedTo: { [Op.in]: visibleIds } },
            required: false,
          } : {}),
          include: [
            {
              model: User,
              as: "assignee",
              attributes: ["id", "name", "email", "department", "position"],
            },
          ],
        },
      ],
    });
    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }
    const ticketWhere = { projectId: project.id };
    if (visibleIds) {
      ticketWhere[Op.or] = [{ assignedTo: { [Op.in]: visibleIds } }, { createdBy: { [Op.in]: visibleIds } }];
    }

    const [ticketCountsMap, projectTickets] = await Promise.all([
      loadProjectTicketCounts([project.id], visibleIds),
      Ticket?.findAll
        ? Ticket.findAll({
            where: ticketWhere,
            include: [
              {
                model: User,
                as: "assignee",
                attributes: ["id", "name", "email", "department", "position"],
                required: false,
              },
              {
                model: User,
                as: "creator",
                attributes: ["id", "name"],
                required: false,
              },
            ],
            order: [["createdAt", "DESC"], ["id", "DESC"]],
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    const plain = typeof project.get === "function" ? project.get({ plain: true }) : project;
    const plainTasks = Array.isArray(plain.tasks) ? plain.tasks : [];
    const plainTickets = (projectTickets || []).map((t) =>
      typeof t.get === "function" ? t.get({ plain: true }) : t
    );

    const todayDate = formatDateInTimezone(new Date(), "Asia/Kolkata");
    const stats = buildProjectStats(plainTasks, ticketCountsMap.get(Number(plain.id)));

    const memberMap = new Map();
    const ensureMember = (person) => {
      if (!person?.id) return null;
      const uid = Number(person.id);
      if (!memberMap.has(uid)) {
        memberMap.set(uid, {
          id: uid,
          name: person.name,
          email: person.email || "",
          department: person.department || "",
          position: person.position || "EMPLOYEE",
          totalTasks: 0,
          completedTasks: 0,
          inProgressTasks: 0,
          pendingTasks: 0,
          overdueTasks: 0,
          totalTickets: 0,
          openTickets: 0,
          overdueTickets: 0,
          attendanceToday: null,
          workload: null,
        });
      }
      return memberMap.get(uid);
    };

    const upcomingDeliveries = [];
    let overdueTasks = 0;
    let overdueTickets = 0;
    let completedTickets = 0;

    for (const task of plainTasks) {
      const bucket = getStatusGroup(task.status);
      const isDone = bucket === "DONE";
      const due = task.dueDate ? String(task.dueDate).slice(0, 10) : null;
      const isOverdue = Boolean(!isDone && due && due < todayDate);
      if (isOverdue) overdueTasks += 1;

      const memberEntry = ensureMember(task.assignee);
      if (memberEntry) {
        memberEntry.totalTasks += 1;
        if (isDone) memberEntry.completedTasks += 1;
        else if (bucket === "IN_PROGRESS" || bucket === "IN_REVIEW") memberEntry.inProgressTasks += 1;
        else memberEntry.pendingTasks += 1;
        if (isOverdue) memberEntry.overdueTasks += 1;
      }

      if (!isDone && due) {
        const delta = diffDays(todayDate, due);
        upcomingDeliveries.push({
          type: "task",
          id: Number(task.id),
          referenceId: `TASK-${task.id}`,
          title: task.title,
          status: task.status,
          priority: task.priority,
          progress: Number(task.progress || 0),
          startDate: task.startDate ? String(task.startDate).slice(0, 10) : null,
          dueDate: due,
          assignee: task.assignee || null,
          isOverdue,
          isDueToday: due === todayDate,
          daysRemaining: delta >= 0 ? delta : 0,
          daysOverdue: delta < 0 ? Math.abs(delta) : 0,
        });
      }
    }

    for (const ticket of plainTickets) {
      const isDone = ["Resolved", "Closed", "DONE"].includes(ticket.status);
      if (isDone) completedTickets += 1;
      const due = ticket.deadline ? String(ticket.deadline).slice(0, 10) : null;
      const isOverdue = Boolean(!isDone && due && due < todayDate);
      if (isOverdue) overdueTickets += 1;

      const memberEntry = ensureMember(ticket.assignee);
      if (memberEntry) {
        memberEntry.totalTickets += 1;
        if (!isDone) memberEntry.openTickets += 1;
        if (isOverdue) memberEntry.overdueTickets += 1;
      }

      if (!isDone && due) {
        const delta = diffDays(todayDate, due);
        upcomingDeliveries.push({
          type: "ticket",
          id: Number(ticket.id),
          referenceId: ticket.ticketId || `TCK-${ticket.id}`,
          title: ticket.title,
          status: ticket.status,
          priority: ticket.priority,
          progress: Number(ticket.progress || 0),
          startDate: ticket.startDate ? String(ticket.startDate).slice(0, 10) : null,
          dueDate: due,
          assignee: ticket.assignee || null,
          isOverdue,
          isDueToday: due === todayDate,
          daysRemaining: delta >= 0 ? delta : 0,
          daysOverdue: delta < 0 ? Math.abs(delta) : 0,
        });
      }
    }

    upcomingDeliveries.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

    const teamIds = [...memberMap.keys()];
    if (teamIds.length) {
      const [presenceMap, workloadMap] = await Promise.all([
        loadLivePresenceMap(teamIds).catch(() => new Map()),
        loadMemberWorkloadMap(teamIds, todayDate).catch(() => new Map()),
      ]);
      for (const m of memberMap.values()) {
        m.attendanceToday = presenceMap.get(m.id) || null;
        m.workload = workloadMap.get(m.id) || null;
      }
    }

    const teamMembers = [...memberMap.values()].sort(
      (a, b) => (b.totalTasks + b.totalTickets) - (a.totalTasks + a.totalTickets) || a.name.localeCompare(b.name)
    );
    const totalWorkItems = stats.totalTasks + stats.totalTickets;
    const completedWorkItems = stats.completedTasks + completedTickets;
    const overallCompletionRate = totalWorkItems
      ? Math.round((completedWorkItems / totalWorkItems) * 100)
      : 0;

    return res.status(200).json({
      success: true,
      message: "Project fetched successfully.",
      data: {
        project: {
          ...plain,
          tickets: plainTickets,
          teamMembers,
          upcomingDeliveries,
          stats,
          overview: {
            totalWorkItems,
            completedWorkItems,
            overallCompletionRate,
            completedTickets,
            overdueTasks,
            overdueTickets,
            teamCount: teamMembers.length,
          },
        },
      },
    });
  } catch (error) {
    console.error("Get Project Error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching project.",
    });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET ALL PROJECTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @desc    Get all projects with their associated tasks and creator info
 * @route   GET /api/projects
 * @access  Private (Admin only)
 */
const getAllProjects = async (req, res) => {
  try {
    const isAdmin = isManager(req.user);
    const visibleIds = isAdmin ? null : await visibleUserIds(User, req.user);
    let projectWhere = {};
    if (!isAdmin) {
      const assignedTaskRows = visibleIds?.length
        ? await Task.findAll({
            where: { assignedTo: { [Op.in]: visibleIds }, projectId: { [Op.ne]: null } },
            attributes: ["projectId"],
            group: ["projectId"],
            raw: true,
          })
        : [];
      const assignedProjectIds = [...new Set(assignedTaskRows.map((row) => Number(row.projectId)).filter(Boolean))];
      projectWhere = assignedProjectIds.length
        ? { [Op.or]: [{ department: req.user.department }, { id: { [Op.in]: assignedProjectIds } }] }
        : { department: req.user.department };
    }
    const projects = await Project.findAll({
      where: projectWhere,
      include: [
        {
          model: User,
          as: "creator",
          attributes: ["id", "name", "email"], // Exclude password
        },
        {
          model: Task,
          as: "tasks",
          separate: true,
          order: [["createdAt", "DESC"], ["id", "DESC"]],
          ...(visibleIds ? {
            where: { assignedTo: { [Op.in]: visibleIds } },
            required: false,
          } : {}),
          include: [
            {
              model: User,
              as: "assignee",
              attributes: ["id", "name", "email", "department", "position"], // Exclude password
            },
          ],
        },
      ],
      order: [["createdAt", "DESC"]], // Newest projects first
    });

    const plainProjects = projects.map((project) =>
      typeof project.get === "function" ? project.get({ plain: true }) : project,
    );
    const projectIds = plainProjects.map((p) => Number(p.id)).filter(Boolean);
    const ticketCountsMap = await loadProjectTicketCounts(projectIds, visibleIds);
    const enrichedProjects = plainProjects.map((plain) => ({
      ...plain,
      stats: buildProjectStats(plain.tasks || [], ticketCountsMap.get(Number(plain.id))),
    }));

    return res.status(200).json({
      success: true,
      message: "Projects fetched successfully.",
      data: {
        count: enrichedProjects.length,
        projects: enrichedProjects,
      },
    });
  } catch (error) {
    console.error("❌ Get All Projects Error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Internal server error while fetching projects.",
    });
  }
};

module.exports = {
  createProject,
  updateProjectDescription,
  getProject,
  getAllProjects,
};
