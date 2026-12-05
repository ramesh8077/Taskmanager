const { Op } = require("sequelize");
const db = require("../models");
const { can } = require("../lib/rbac");
const { isManager } = require("../lib/permissions");
const { visibleUserIds } = require("../lib/queryFilters");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  monthRange,
  resolveEffectiveRules,
} = require("../lib/attendanceHelpers");
const {
  buildMusterRollAndStatutory,
  formatMusterRollCsv,
  formatEpfoEcrText,
  formatEsicCsv,
  formatPtChallanCsv,
} = require("../lib/statutoryPayroll");

const {
  User,
  AttendanceSetting,
  AttendanceRecord,
  AttendanceHoliday,
  AttendancePreference,
  AttendanceShift,
  EmployeePayrollProfile,
} = db;

async function loadSettings() {
  const row = await AttendanceSetting.findOne({ order: [["id", "ASC"]] });
  return row ? row.get({ plain: true }) : { ...DEFAULT_SETTINGS };
}

async function computeStatutoryReport({ month, department, actor }) {
  const settings = await loadSettings();
  const todayStr = formatDateInTimezone(new Date(), settings.timezone);
  const targetMonth = month || todayStr.slice(0, 7);
  const { startDate, endDate } = monthRange(targetMonth);

  const userWhere = { status: "ACTIVE", isActive: true };
  if (department) userWhere.department = department;

  if (!can(actor, "payroll:export") && !can(actor, "payroll:manage")) {
    if (can(actor, "attendance:view:team")) {
      const visible = await visibleUserIds(User, actor, { includeSelf: true });
      userWhere.id = { [Op.in]: visible };
    } else {
      userWhere.id = actor.id;
    }
  }

  const members = await User.findAll({
    where: userWhere,
    attributes: ["id", "name", "email", "department", "position", "employeeId"],
    order: [["name", "ASC"]],
    raw: true,
  });

  const memberIds = members.map((m) => m.id);
  const [records, holidays, profiles] = memberIds.length
    ? await Promise.all([
        AttendanceRecord.findAll({
          where: {
            userId: { [Op.in]: memberIds },
            attendanceDate: { [Op.between]: [startDate, endDate] },
          },
          raw: true,
        }),
        AttendanceHoliday.findAll({
          where: { holidayDate: { [Op.between]: [startDate, endDate] } },
          raw: true,
        }),
        EmployeePayrollProfile.findAll({
          where: { userId: { [Op.in]: memberIds } },
          raw: true,
        }),
      ])
    : [[], [], []];

  const profilesByUser = new Map(profiles.map((p) => [Number(p.userId), p]));

  return buildMusterRollAndStatutory({
    monthStr: targetMonth,
    members,
    records,
    holidays,
    profilesByUser,
    settings,
    upToDateStr: todayStr,
  });
}

async function getPayrollSummary(req, res) {
  try {
    const { month, department } = req.validatedQuery || {};
    const report = await computeStatutoryReport({ month, department, actor: req.user });
    return res.status(200).json({ success: true, data: report });
  } catch (error) {
    console.error("Get payroll summary error:", error);
    return res.status(500).json({ success: false, message: "Unable to compute statutory payroll summary." });
  }
}

async function exportStatutoryFile(req, res) {
  try {
    const { month, department, format = "muster" } = req.validatedQuery || {};
    const report = await computeStatutoryReport({ month, department, actor: req.user });

    if (format === "ecr") {
      const text = formatEpfoEcrText(report);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="epfo-ecr-${report.month}.txt"`);
      return res.status(200).send(text);
    }

    if (format === "esic") {
      const csv = formatEsicCsv(report);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="esic-challan-${report.month}.csv"`);
      return res.status(200).send(csv);
    }

    if (format === "pt") {
      const csv = formatPtChallanCsv(report);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="pt-challan-${report.month}.csv"`);
      return res.status(200).send(csv);
    }

    const csv = formatMusterRollCsv(report);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="muster-roll-${report.month}.csv"`);
    return res.status(200).send(csv);
  } catch (error) {
    console.error("Export statutory file error:", error);
    return res.status(500).json({ success: false, message: "Unable to export statutory file." });
  }
}

async function listPayrollProfiles(req, res) {
  try {
    const canManageAll = can(req.user, "payroll:manage");
    const where = { status: "ACTIVE", isActive: true };
    if (!canManageAll) {
      where.id = req.user.id;
    }

    const users = await User.findAll({
      where,
      attributes: ["id", "name", "email", "department", "position", "employeeId"],
      order: [["name", "ASC"]],
      raw: true,
    });
    const ids = users.map((u) => u.id);
    const profiles = ids.length
      ? await EmployeePayrollProfile.findAll({
          where: { userId: { [Op.in]: ids } },
          raw: true,
        })
      : [];
    const byUser = new Map(profiles.map((p) => [Number(p.userId), p]));

    const items = users.map((u) => ({
      ...u,
      profile: byUser.get(Number(u.id)) || {
        userId: u.id,
        uan: "",
        pfMemberId: "",
        esicIpNumber: "",
        pan: "",
        ptState: "MH",
        basicSalary: 15000,
        daAmount: 0,
        hraAmount: 5000,
        otherAllowances: 0,
        pfApplicable: true,
        pfCapAtCeiling: true,
        esicApplicable: true,
        ptApplicable: true,
        bankAccountNo: "",
        ifscCode: "",
      },
    }));

    return res.status(200).json({ success: true, data: { profiles: items } });
  } catch (error) {
    console.error("List payroll profiles error:", error);
    return res.status(500).json({ success: false, message: "Unable to load payroll profiles." });
  }
}

async function upsertPayrollProfile(req, res) {
  try {
    const payload = req.body;
    const targetUser = await User.findByPk(payload.userId, { attributes: ["id", "name"] });
    if (!targetUser) {
      return res.status(404).json({ success: false, message: "Employee not found." });
    }

    await EmployeePayrollProfile.upsert({
      ...payload,
      updatedById: req.user.id,
    });

    const saved = await EmployeePayrollProfile.findByPk(payload.userId);
    return res.status(200).json({
      success: true,
      message: `Statutory payroll profile updated for ${targetUser.name}.`,
      data: { profile: saved },
    });
  } catch (error) {
    console.error("Upsert payroll profile error:", error);
    return res.status(500).json({ success: false, message: "Unable to save payroll profile." });
  }
}

async function getAllowanceMatrix(req, res) {
  try {
    const settings = await loadSettings();
    const todayStr = formatDateInTimezone(new Date(), settings.timezone);
    const month = req.validatedQuery?.month || todayStr.slice(0, 7);
    const { startDate, endDate } = monthRange(month);

    const visibleIds = isManager(req.user) || can(req.user, "attendance:view:any")
      ? null
      : can(req.user, "attendance:view:team")
        ? await visibleUserIds(User, req.user, { includeSelf: true })
        : [req.user.id];

    const userWhere = { status: "ACTIVE", isActive: true };
    if (visibleIds) userWhere.id = { [Op.in]: visibleIds };

    const members = await User.findAll({
      where: userWhere,
      attributes: ["id", "name", "department", "position", "employeeId"],
      order: [["name", "ASC"]],
      raw: true,
    });
    const memberIds = members.map((m) => m.id);

    const [records, preferences, shifts] = memberIds.length
      ? await Promise.all([
          AttendanceRecord.findAll({
            where: {
              userId: { [Op.in]: memberIds },
              attendanceDate: { [Op.between]: [startDate, endDate] },
            },
            raw: true,
          }),
          AttendancePreference.findAll({ where: { userId: { [Op.in]: memberIds } }, raw: true }),
          AttendanceShift.findAll({ raw: true }),
        ])
      : [[], [], []];

    const prefByUser = new Map(preferences.map((p) => [Number(p.userId), p]));
    const shiftById = new Map(shifts.map((s) => [Number(s.id), s]));

    const aggByUser = new Map();
    for (const r of records) {
      const uid = Number(r.userId);
      if (!aggByUser.has(uid)) {
        aggByUser.set(uid, {
          nightDays: 0,
          fieldDays: 0,
          hazardousDays: 0,
          nightAllowance: 0,
          fieldAllowance: 0,
          hazardousAllowance: 0,
          totalAllowance: 0,
          overtimeMinutes: 0,
        });
      }
      const b = aggByUser.get(uid);
      const nAmt = Number(r.nightAllowanceAmount || 0);
      const fAmt = Number(r.fieldAllowanceAmount || 0);
      const hAmt = Number(r.hazardousAllowanceAmount || 0);
      const tAmt = Number(r.totalAllowanceAmount || 0);
      if (nAmt > 0) b.nightDays += 1;
      if (fAmt > 0 || r.workMode === "FIELD") b.fieldDays += 1;
      if (hAmt > 0) b.hazardousDays += 1;
      b.nightAllowance += nAmt;
      b.fieldAllowance += fAmt;
      b.hazardousAllowance += hAmt;
      b.totalAllowance += tAmt;
      b.overtimeMinutes += Number(r.overtimeMinutes || 0);
    }

    const matrix = members.map((member) => {
      const uid = Number(member.id);
      const pref = prefByUser.get(uid);
      const assignedShift = pref?.shiftId ? shiftById.get(Number(pref.shiftId)) : null;
      const deptShift = shifts.find((s) => s.department === member.department) || null;
      const effective = resolveEffectiveRules(settings, assignedShift, deptShift);
      const agg = aggByUser.get(uid) || {
        nightDays: 0,
        fieldDays: 0,
        hazardousDays: 0,
        nightAllowance: 0,
        fieldAllowance: 0,
        hazardousAllowance: 0,
        totalAllowance: 0,
        overtimeMinutes: 0,
      };
      return {
        ...member,
        shiftName: effective.shiftName,
        shiftType: effective.shiftType,
        isNightShift: effective.isNightShift,
        isHazardous: effective.isHazardous,
        nightRate: effective.nightAllowancePerDay,
        fieldRate: effective.fieldAllowancePerDay,
        hazardousRate: effective.hazardousAllowancePerDay,
        overtimeMultiplier: effective.overtimeMultiplier,
        ...agg,
        overtimeHours: Number((agg.overtimeMinutes / 60).toFixed(1)),
      };
    });

    return res.status(200).json({
      success: true,
      data: { month, shifts, matrix },
    });
  } catch (error) {
    console.error("Get allowance matrix error:", error);
    return res.status(500).json({ success: false, message: "Unable to load shift allowance matrix." });
  }
}

module.exports = {
  getPayrollSummary,
  exportStatutoryFile,
  listPayrollProfiles,
  upsertPayrollProfile,
  getAllowanceMatrix,
};
