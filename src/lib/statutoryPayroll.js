const {
  enumerateDateRange,
  isSecondOrFourthSaturday,
  isWorkingDay,
  monthRange,
  escapeCsvCell,
  DEFAULT_SETTINGS,
} = require("./attendanceHelpers");

function calculateProfessionalTax(earnedGross, stateCode = "MH", monthStr = "2026-01") {
  const gross = Math.max(0, Number(earnedGross || 0));
  if (gross <= 0) return 0;
  const state = String(stateCode || "MH").toUpperCase();
  const monthNum = Number(String(monthStr).split("-")[1] || 1);

  switch (state) {
    case "MH":
      if (gross <= 7500) return 0;
      if (gross <= 10000) return 175;
      return monthNum === 2 ? 300 : 200;
    case "KA":
      return gross >= 15000 ? 200 : 0;
    case "GJ":
      return gross >= 12000 ? 200 : 0;
    case "WB":
      if (gross <= 10000) return 0;
      if (gross <= 15000) return 110;
      if (gross <= 25000) return 130;
      if (gross <= 40000) return 150;
      return 200;
    case "AP":
    case "TS":
      if (gross <= 15000) return 0;
      if (gross <= 20000) return 150;
      return 200;
    case "TN":
      if (gross <= 3500) return 0;
      if (gross <= 5000) return 22;
      if (gross <= 7500) return 52;
      if (gross <= 10000) return 115;
      if (gross <= 12500) return 171;
      return 208;
    case "DL":
    case "HR":
    case "UP":
    case "RJ":
    case "NONE":
      return 0;
    default:
      return gross > 10000 ? 200 : 0;
  }
}

function buildMusterRollAndStatutory({
  monthStr,
  members = [],
  records = [],
  holidays = [],
  profilesByUser = new Map(),
  settings = DEFAULT_SETTINGS,
  upToDateStr = null,
}) {
  const { daysInMonth, startDate, endDate } = monthRange(monthStr);
  const allDates = enumerateDateRange(startDate, endDate);
  const effectiveEnd = upToDateStr && upToDateStr < endDate ? upToDateStr : endDate;
  const requiredHolidays = new Set(holidays.filter((h) => !h.isOptional).map((h) => String(h.holidayDate)));
  const satOff = settings.secondFourthSaturdayOff !== false;
  const pfCeiling = Number(settings.pfWageCeiling || 15000);
  const esicCeiling = Number(settings.esicWageCeiling || 21000);

  const recordsByUserDate = new Map();
  for (const r of records) {
    recordsByUserDate.set(`${r.userId}:${r.attendanceDate}`, r);
  }

  const rows = [];
  const totals = {
    headcount: members.length,
    totalPaidDays: 0,
    totalLopDays: 0,
    totalOvertimeHours: 0,
    totalShiftAllowances: 0,
    totalEarnedGross: 0,
    totalEmployeePf: 0,
    totalEmployerPf: 0,
    totalEmployeeEsic: 0,
    totalEmployerEsic: 0,
    totalPt: 0,
    totalNetPayable: 0,
  };

  for (const member of members) {
    const uid = Number(member.id);
    const profile = profilesByUser.get(uid) || {};
    const basic = Number(profile.basicSalary ?? 15000);
    const da = Number(profile.daAmount ?? 0);
    const hra = Number(profile.hraAmount ?? 5000);
    const other = Number(profile.otherAllowances ?? 0);
    const monthlyFixedGross = basic + da + hra + other;

    const pfApplicable = profile.pfApplicable !== undefined ? Boolean(profile.pfApplicable) : true;
    const pfCapAtCeiling = profile.pfCapAtCeiling !== undefined ? Boolean(profile.pfCapAtCeiling) : true;
    const esicApplicable =
      profile.esicApplicable !== undefined
        ? Boolean(profile.esicApplicable) && monthlyFixedGross <= esicCeiling
        : monthlyFixedGross <= esicCeiling;
    const ptApplicable = profile.ptApplicable !== undefined ? Boolean(profile.ptApplicable) : true;
    const ptState = profile.ptState || settings.defaultPtState || "MH";

    let presentDays = 0;
    let lateDays = 0;
    let halfDays = 0;
    let paidLeaveDays = 0;
    let weekOffDays = 0;
    let holidayDays = 0;
    let lopDays = 0;
    let overtimeMinutes = 0;
    let nightAllowance = 0;
    let fieldAllowance = 0;
    let hazardousAllowance = 0;
    let totalAllowance = 0;
    const dayCodes = [];

    for (const dateStr of allDates) {
      const rec = recordsByUserDate.get(`${uid}:${dateStr}`);
      const isHoliday = requiredHolidays.has(dateStr);
      const isWorkDay = isWorkingDay(dateStr, settings.workingDays, requiredHolidays, satOff);

      if (rec) {
        overtimeMinutes += Number(rec.overtimeMinutes || 0);
        nightAllowance += Number(rec.nightAllowanceAmount || 0);
        fieldAllowance += Number(rec.fieldAllowanceAmount || 0);
        hazardousAllowance += Number(rec.hazardousAllowanceAmount || 0);
        totalAllowance += Number(rec.totalAllowanceAmount || 0);

        if (rec.status === "PRESENT") {
          presentDays += 1;
          dayCodes.push(rec.coverStatus === "COVERED" ? "PC" : rec.coverStatus === "PARTIAL" ? "PP" : "P");
        } else if (rec.status === "LATE") {
          presentDays += 1;
          if (rec.coverStatus !== "COVERED" && rec.coverStatus !== "PARTIAL") {
            lateDays += 1;
            dayCodes.push("L");
          } else {
            dayCodes.push(rec.coverStatus === "COVERED" ? "PC" : "PP");
          }
        } else if (rec.status === "HALF_DAY") {
          halfDays += 1;
          lopDays += 0.5;
          dayCodes.push("HD");
        } else if (rec.status === "LEAVE") {
          paidLeaveDays += 1;
          dayCodes.push("LV");
        } else {
          lopDays += 1;
          dayCodes.push("A");
        }
      } else if (isHoliday) {
        holidayDays += 1;
        dayCodes.push("H");
      } else if (!isWorkDay) {
        weekOffDays += 1;
        dayCodes.push(isSecondOrFourthSaturday(dateStr) ? "WO" : "WO");
      } else if (dateStr <= effectiveEnd) {
        lopDays += 1;
        dayCodes.push("A");
      } else {
        // Future working days in the month count as scheduled paid unless marked absent
        presentDays += 1;
        dayCodes.push("-");
      }
    }

    const lateThreshold = Number(settings.lateToHalfDayThreshold || 0);
    const latePenaltyHalfDays = lateThreshold > 0 ? Math.floor(lateDays / lateThreshold) : 0;
    const latePenaltyDays = latePenaltyHalfDays * 0.5;
    lopDays = Math.min(daysInMonth, Number((lopDays + latePenaltyDays).toFixed(1)));
    const paidDays = Math.max(0, Number((daysInMonth - lopDays).toFixed(1)));
    const payRatio = daysInMonth > 0 ? paidDays / daysInMonth : 0;

    const earnedBasicDa = Math.round((basic + da) * payRatio);
    const earnedHra = Math.round(hra * payRatio);
    const earnedOther = Math.round(other * payRatio);
    const overtimeHours = Number((overtimeMinutes / 60).toFixed(2));
    const earnedFixedGross = earnedBasicDa + earnedHra + earnedOther;
    const earnedGrossWithAllowances = Math.round(earnedFixedGross + totalAllowance);

    // EPF
    const epfWages = pfApplicable
      ? pfCapAtCeiling
        ? Math.min(earnedBasicDa, pfCeiling)
        : earnedBasicDa
      : 0;
    const epsWages = pfApplicable ? Math.min(epfWages, pfCeiling) : 0;
    const edliWages = pfApplicable ? Math.min(epfWages, pfCeiling) : 0;
    const employeePf = pfApplicable ? Math.round(epfWages * 0.12) : 0;
    const employerEps = pfApplicable ? Math.round(epsWages * 0.0833) : 0;
    const employerEpfDiff = pfApplicable ? Math.max(0, Math.round(epfWages * 0.12) - employerEps) : 0;

    // ESIC (0.75% EE, 3.25% ER, rounded up to next rupee)
    const employeeEsic = esicApplicable && earnedGrossWithAllowances > 0
      ? Math.ceil(earnedGrossWithAllowances * 0.0075)
      : 0;
    const employerEsic = esicApplicable && earnedGrossWithAllowances > 0
      ? Math.ceil(earnedGrossWithAllowances * 0.0325)
      : 0;

    // Professional Tax
    const professionalTax = ptApplicable
      ? calculateProfessionalTax(earnedGrossWithAllowances, ptState, monthStr)
      : 0;

    const totalDeductions = employeePf + employeeEsic + professionalTax;
    const netPayable = Math.max(0, earnedGrossWithAllowances - totalDeductions);

    const row = {
      userId: uid,
      employeeId: member.employeeId,
      name: member.name,
      department: member.department,
      uan: profile.uan || "",
      pfMemberId: profile.pfMemberId || "",
      esicIpNumber: profile.esicIpNumber || "",
      pan: profile.pan || "",
      ptState,
      pfApplicable,
      pfCapAtCeiling,
      esicApplicable,
      ptApplicable,
      daysInMonth,
      paidDays,
      lopDays,
      ncpDays: Math.floor(lopDays),
      presentDays,
      lateDays,
      latePenaltyHalfDays,
      halfDays,
      paidLeaveDays,
      holidayDays,
      weekOffDays,
      overtimeHours,
      nightAllowance: Number(nightAllowance.toFixed(2)),
      fieldAllowance: Number(fieldAllowance.toFixed(2)),
      hazardousAllowance: Number(hazardousAllowance.toFixed(2)),
      totalAllowance: Number(totalAllowance.toFixed(2)),
      fixedGross: monthlyFixedGross,
      earnedBasicDa,
      earnedGross: earnedGrossWithAllowances,
      epfWages,
      epsWages,
      edliWages,
      employeePf,
      employerEps,
      employerEpfDiff,
      employerPfTotal: employerEps + employerEpfDiff,
      employeeEsic,
      employerEsic,
      professionalTax,
      totalDeductions,
      netPayable,
      dayCodes,
    };

    rows.push(row);
    totals.totalPaidDays += paidDays;
    totals.totalLopDays += lopDays;
    totals.totalOvertimeHours += overtimeHours;
    totals.totalShiftAllowances += totalAllowance;
    totals.totalEarnedGross += earnedGrossWithAllowances;
    totals.totalEmployeePf += employeePf;
    totals.totalEmployerPf += employerEps + employerEpfDiff;
    totals.totalEmployeeEsic += employeeEsic;
    totals.totalEmployerEsic += employerEsic;
    totals.totalPt += professionalTax;
    totals.totalNetPayable += netPayable;
  }

  totals.totalPaidDays = Number(totals.totalPaidDays.toFixed(1));
  totals.totalLopDays = Number(totals.totalLopDays.toFixed(1));
  totals.totalOvertimeHours = Number(totals.totalOvertimeHours.toFixed(2));
  totals.totalShiftAllowances = Number(totals.totalShiftAllowances.toFixed(2));

  return { month: monthStr, daysInMonth, dates: allDates, rows, totals };
}

function formatMusterRollCsv(report) {
  const dayHeaders = report.dates.map((d) => d.slice(8, 10));
  const headers = [
    "Employee ID",
    "Name",
    "Department",
    ...dayHeaders,
    "Days in Month",
    "Present",
    "Late",
    "Half Day",
    "Leave",
    "Holiday/WO",
    "LOP Days",
    "Paid Days",
    "OT Hours",
    "Night Allow",
    "Field Allow",
    "Hazard Allow",
    "Total Allow",
    "Earned Gross",
    "EPF (12%)",
    "ESIC (0.75%)",
    "Prof Tax",
    "Net Payable",
  ];

  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of report.rows) {
    lines.push(
      [
        row.employeeId,
        row.name,
        row.department,
        ...row.dayCodes,
        row.daysInMonth,
        row.presentDays,
        row.lateDays,
        row.halfDays,
        row.paidLeaveDays,
        row.holidayDays + row.weekOffDays,
        row.lopDays,
        row.paidDays,
        row.overtimeHours,
        row.nightAllowance,
        row.fieldAllowance,
        row.hazardousAllowance,
        row.totalAllowance,
        row.earnedGross,
        row.employeePf,
        row.employeeEsic,
        row.professionalTax,
        row.netPayable,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return lines.join("\r\n");
}

function formatEpfoEcrText(report) {
  // Standard EPFO ECR 2.0 #~# delimited text format (11 columns)
  const lines = [];
  for (const row of report.rows) {
    if (!row.pfApplicable) continue;
    const uan = String(row.uan || "PENDING_UAN").replace(/#~#/g, " ").trim();
    const name = String(row.name || "").replace(/#~#/g, " ").toUpperCase().trim();
    lines.push(
      [
        uan,
        name,
        Math.round(row.earnedGross),
        Math.round(row.epfWages),
        Math.round(row.epsWages),
        Math.round(row.edliWages),
        Math.round(row.employeePf),
        Math.round(row.employerEps),
        Math.round(row.employerEpfDiff),
        Math.round(row.ncpDays),
        0,
      ].join("#~#")
    );
  }
  return lines.join("\n");
}

function formatEsicCsv(report) {
  const headers = [
    "IP Number",
    "IP Name",
    "Employee ID",
    "No of Days Wages Paid",
    "Total Monthly Wages",
    "Employee Contribution (0.75%)",
    "Employer Contribution (3.25%)",
    "Total ESIC Contribution",
    "Reason Code (0 Days)",
  ];
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of report.rows) {
    if (!row.esicApplicable) continue;
    lines.push(
      [
        row.esicIpNumber || "PENDING_IP",
        row.name,
        row.employeeId,
        Math.round(row.paidDays),
        Math.round(row.earnedGross),
        row.employeeEsic,
        row.employerEsic,
        row.employeeEsic + row.employerEsic,
        row.paidDays === 0 ? "1 (On Leave / LOP)" : "0",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return lines.join("\r\n");
}

function formatPtChallanCsv(report) {
  const headers = [
    "Employee ID",
    "Employee Name",
    "Department",
    "PAN",
    "PT State",
    "Month",
    "Earned Gross Wages",
    "PT Applicable",
    "Professional Tax Amount",
  ];
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of report.rows) {
    if (!row.ptApplicable) continue;
    lines.push(
      [
        row.employeeId,
        row.name,
        row.department,
        row.pan || "",
        row.ptState,
        report.month,
        Math.round(row.earnedGross),
        "Yes",
        row.professionalTax,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return lines.join("\r\n");
}

module.exports = {
  calculateProfessionalTax,
  buildMusterRollAndStatutory,
  formatMusterRollCsv,
  formatEpfoEcrText,
  formatEsicCsv,
  formatPtChallanCsv,
};
