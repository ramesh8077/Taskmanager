const { Op } = require("sequelize");

const DEFAULT_SETTINGS = Object.freeze({
  officeStartTime: "09:30",
  officeEndTime: "17:30",
  lateGraceMinutes: 15,
  dailyHoursCap: 8,
  timezone: "Asia/Kolkata",
  workingDays: "1,2,3,4,5,6",
  sickLeaveQuota: 0,
  casualLeaveQuota: 0,
  earnedLeaveQuota: 0,
  lateToHalfDayThreshold: 0,
  allowLateCover: true,
  maxLateCoverMinutes: 120,
  coverMinutePoolEnabled: true,
  allowedOfficeIps: "",
  missedCheckoutReminderMinutes: 60,
  secondFourthSaturdayOff: true,
  birthdayHolidayEnabled: true,
  geoFencingEnabled: false,
  geoFenceEnforcement: "FLAG",
  officeLatitude: null,
  officeLongitude: null,
  officeRadiusMeters: 200,
  ipRestrictionEnabled: false,
  ipRestrictionMode: "FLAG",
  allowedWifiSsids: "",
  selfieRequiredOnCheckIn: false,
  selfieRequiredMode: "ALL",
  faceVerificationEnabled: false,
  hrDigestEnabled: true,
  hrDigestTime: "10:30",
  hrDigestEmails: "",
  hrDigestWhatsappNumbers: "",
  emailNotificationsEnabled: true,
  whatsappNotificationsEnabled: false,
  pfWageCeiling: 15000,
  esicWageCeiling: 21000,
  defaultPtState: "MH",
});

function getTimeZoneParts(date, timezone = DEFAULT_SETTINGS.timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return parts;
}

function formatDateInTimezone(date = new Date(), timezone = DEFAULT_SETTINGS.timezone) {
  const parts = getTimeZoneParts(new Date(date), timezone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatTimeInTimezone(date, timezone = DEFAULT_SETTINGS.timezone) {
  if (!date) return null;
  const parts = getTimeZoneParts(new Date(date), timezone);
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

function getTimezoneOffsetMinutes(referenceUtc, timezone = DEFAULT_SETTINGS.timezone) {
  const parts = getTimeZoneParts(referenceUtc, timezone);
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return Math.round((asUtc - referenceUtc.getTime()) / 60000);
}

function parseLocalTimeToUtc(dateStr, timeStr, timezone = DEFAULT_SETTINGS.timezone) {
  const [year, month, day] = String(dateStr).split("-").map(Number);
  const timeParts = String(timeStr).split(":").map(Number);
  const hour = timeParts[0] || 0;
  const minute = timeParts[1] || 0;
  const second = timeParts[2] || 0;

  const naiveUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const offsetMinutes = getTimezoneOffsetMinutes(naiveUtc, timezone);
  const adjusted = new Date(naiveUtc.getTime() - offsetMinutes * 60000);
  const finalOffset = getTimezoneOffsetMinutes(adjusted, timezone);
  return finalOffset === offsetMinutes
    ? adjusted
    : new Date(naiveUtc.getTime() - finalOffset * 60000);
}

function parseWorkingDays(workingDaysCsv = DEFAULT_SETTINGS.workingDays) {
  const parsed = String(workingDaysCsv)
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return new Set(parsed.length ? parsed : [1, 2, 3, 4, 5, 6]);
}

function isSecondOrFourthSaturday(dateStr) {
  const date = new Date(`${dateStr}T00:00:00Z`);
  if (date.getUTCDay() !== 6) return false;
  const nth = Math.ceil(date.getUTCDate() / 7);
  return nth === 2 || nth === 4;
}

function getSecondAndFourthSaturdays(monthStr) {
  const { startDate, endDate } = monthRange(monthStr);
  const results = [];
  for (const dateStr of enumerateDateRange(startDate, endDate)) {
    const date = new Date(`${dateStr}T00:00:00Z`);
    if (date.getUTCDay() !== 6) continue;
    const nth = Math.ceil(date.getUTCDate() / 7);
    if (nth === 2 || nth === 4) {
      results.push({
        id: `sat-${dateStr}`,
        holidayDate: dateStr,
        name: nth === 2 ? "2nd Saturday Holiday" : "4th Saturday Holiday",
        holidayType: "WEEKOFF",
        isOptional: false,
      });
    }
  }
  return results;
}

function buildBirthdayOccurrencesForMonth(monthStr, memberBirthdays = [], currentUserId = null) {
  const [yearNum, monthNum] = monthStr.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
  const monthPart = String(monthNum).padStart(2, "0");
  const results = [];

  for (const member of memberBirthdays) {
    if (!member?.dateOfBirth) continue;
    const [, dobMonth, dobDay] = String(member.dateOfBirth).slice(0, 10).split("-");
    if (dobMonth !== monthPart) continue;
    const dayNum = Math.min(Number(dobDay), daysInMonth);
    const dateStr = `${monthStr}-${String(dayNum).padStart(2, "0")}`;
    results.push({
      dateStr,
      userId: Number(member.userId ?? member.id),
      name: member.name,
      department: member.department || "",
      isSelf: currentUserId !== null && Number(member.userId ?? member.id) === Number(currentUserId),
    });
  }
  return results;
}

function isWorkingDay(
  dateStr,
  workingDaysCsv = DEFAULT_SETTINGS.workingDays,
  holidayDatesSet = null,
  secondFourthSaturdayOff = true
) {
  if (holidayDatesSet && holidayDatesSet.has(dateStr)) return false;
  if (secondFourthSaturdayOff && isSecondOrFourthSaturday(dateStr)) return false;
  const date = new Date(`${dateStr}T00:00:00Z`);
  return parseWorkingDays(workingDaysCsv).has(date.getUTCDay());
}

function enumerateDateRange(startDate, endDate) {
  const dates = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function countLeaveDays(
  startDate,
  endDate,
  durationType = "FULL_DAY",
  workingDaysCsv = DEFAULT_SETTINGS.workingDays,
  holidayDatesSet = null,
  secondFourthSaturdayOff = true
) {
  if (durationType === "HALF_DAY") {
    return startDate === endDate && isWorkingDay(startDate, workingDaysCsv, holidayDatesSet, secondFourthSaturdayOff)
      ? 0.5
      : 0;
  }
  const allDates = enumerateDateRange(startDate, endDate);
  return allDates.filter((dateStr) =>
    isWorkingDay(dateStr, workingDaysCsv, holidayDatesSet, secondFourthSaturdayOff)
  ).length;
}

function resolveEffectiveRules(workspaceSettings = DEFAULT_SETTINGS, assignedShift = null, departmentShift = null) {
  const shift = assignedShift || departmentShift || null;
  if (!shift) {
    return {
      ...workspaceSettings,
      shiftId: null,
      shiftName: "Default Office Shift",
      shiftType: "DAY",
      isNightShift: false,
      isHazardous: false,
      nightAllowancePerDay: 0,
      fieldAllowancePerDay: 0,
      hazardousAllowancePerDay: 0,
      overtimeMultiplier: 1.5,
      minHoursForAllowance: 4,
    };
  }
  return {
    ...workspaceSettings,
    officeStartTime: shift.startTime || workspaceSettings.officeStartTime,
    officeEndTime: shift.endTime || workspaceSettings.officeEndTime,
    lateGraceMinutes: Number(shift.lateGraceMinutes ?? workspaceSettings.lateGraceMinutes),
    dailyHoursCap: Number(shift.dailyHoursCap ?? workspaceSettings.dailyHoursCap),
    allowLateCover: workspaceSettings.allowLateCover !== false,
    maxLateCoverMinutes: Number(workspaceSettings.maxLateCoverMinutes ?? 120),
    coverMinutePoolEnabled: workspaceSettings.coverMinutePoolEnabled !== false,
    shiftId: shift.id || null,
    shiftName: shift.name || "Custom Shift",
    shiftType: shift.shiftType || "DAY",
    isNightShift: Boolean(shift.isNightShift || shift.shiftType === "NIGHT"),
    isHazardous: Boolean(shift.isHazardous || shift.shiftType === "HAZARDOUS"),
    nightAllowancePerDay: Number(shift.nightAllowancePerDay || 0),
    fieldAllowancePerDay: Number(shift.fieldAllowancePerDay || 0),
    hazardousAllowancePerDay: Number(shift.hazardousAllowancePerDay || 0),
    overtimeMultiplier: Number(shift.overtimeMultiplier || 1.5),
    minHoursForAllowance: Number(shift.minHoursForAllowance ?? 4),
  };
}

function isLateCheckIn(checkInAt, settings = DEFAULT_SETTINGS) {
  const timezone = settings.timezone || DEFAULT_SETTINGS.timezone;
  const localTime = formatTimeInTimezone(checkInAt, timezone);
  const [hour, minute, second] = localTime.split(":").map(Number);
  const checkInSeconds = hour * 3600 + minute * 60 + second;

  const [startHour, startMinute] = String(settings.officeStartTime || DEFAULT_SETTINGS.officeStartTime)
    .split(":")
    .map(Number);
  const graceMinutes = Number(settings.lateGraceMinutes ?? DEFAULT_SETTINGS.lateGraceMinutes);
  const cutoffSeconds = (startHour * 60 + startMinute + graceMinutes) * 60;
  return checkInSeconds > cutoffSeconds;
}

function isEarlyCheckOut(checkOutAt, settings = DEFAULT_SETTINGS) {
  if (!checkOutAt) return false;
  const timezone = settings.timezone || DEFAULT_SETTINGS.timezone;
  const localTime = formatTimeInTimezone(checkOutAt, timezone);
  const [hour, minute, second] = localTime.split(":").map(Number);
  const checkOutSeconds = hour * 3600 + minute * 60 + second;

  const [endHour, endMinute] = String(settings.officeEndTime || DEFAULT_SETTINGS.officeEndTime)
    .split(":")
    .map(Number);
  return checkOutSeconds < (endHour * 60 + endMinute) * 60;
}

function computeDurationMinutes(checkInAt, checkOutAt) {
  if (!checkInAt || !checkOutAt) return 0;
  const start = new Date(checkInAt).getTime();
  const end = new Date(checkOutAt).getTime();
  return Math.max(0, Math.round((end - start) / 60000));
}

function computeMergedWorkMinutes(sessions = [], now = null) {
  const intervals = [];
  let fallbackSum = 0;

  for (const s of sessions) {
    if (!s || (s.sessionType && s.sessionType !== "WORK")) continue;
    const endAt = s.checkOutAt || now;
    if (!endAt) continue;

    const startMs = s.checkInAt ? new Date(s.checkInAt).getTime() : NaN;
    const endMs = new Date(endAt).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      if (s.checkOutAt) fallbackSum += Number(s.durationMinutes || 0);
      continue;
    }

    const dur = s.checkOutAt
      ? Number(s.durationMinutes ?? computeDurationMinutes(s.checkInAt, s.checkOutAt))
      : computeDurationMinutes(s.checkInAt, endAt);
    intervals.push({ startMs, endMs, dur });
  }

  if (!intervals.length) return fallbackSum;

  intervals.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  let hasOverlap = false;
  for (let i = 1; i < intervals.length; i += 1) {
    if (intervals[i].startMs < intervals[i - 1].endMs) {
      hasOverlap = true;
      break;
    }
  }

  if (!hasOverlap) {
    return fallbackSum + intervals.reduce((sum, item) => sum + Math.max(0, item.dur), 0);
  }

  const merged = [{ startMs: intervals[0].startMs, endMs: intervals[0].endMs }];
  for (let i = 1; i < intervals.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = intervals[i];
    if (curr.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, curr.endMs);
    } else {
      merged.push({ startMs: curr.startMs, endMs: curr.endMs });
    }
  }

  const mergedMinutes = merged.reduce(
    (sum, item) => sum + Math.max(0, Math.round((item.endMs - item.startMs) / 60000)),
    0
  );
  return fallbackSum + mergedMinutes;
}

function capDailyMinutes(rawMinutes, dailyHoursCap = DEFAULT_SETTINGS.dailyHoursCap) {
  const maxMinutes = Math.max(0, Math.round(Number(dailyHoursCap || 8) * 60));
  return Math.min(Math.max(0, Number(rawMinutes || 0)), maxMinutes);
}

function computeOvertimeAndDeficit(netWorkMinutes, dailyHoursCap = DEFAULT_SETTINGS.dailyHoursCap) {
  const targetMinutes = Math.max(0, Math.round(Number(dailyHoursCap || 8) * 60));
  const safeNet = Math.max(0, Number(netWorkMinutes || 0));
  return {
    overtimeMinutes: Math.max(0, safeNet - targetMinutes),
    deficitMinutes: Math.max(0, targetMinutes - safeNet),
  };
}

function computeLateByMinutes(checkInAt, settings = DEFAULT_SETTINGS) {
  if (!checkInAt || !isLateCheckIn(checkInAt, settings)) return 0;
  const timezone = settings.timezone || DEFAULT_SETTINGS.timezone;
  const localTime = formatTimeInTimezone(checkInAt, timezone);
  const [hour, minute, second] = localTime.split(":").map(Number);
  const checkInSeconds = hour * 3600 + minute * 60 + second;

  const [startHour, startMinute] = String(settings.officeStartTime || DEFAULT_SETTINGS.officeStartTime)
    .split(":")
    .map(Number);
  const startSeconds = (startHour * 60 + startMinute) * 60;
  const diffSeconds = checkInSeconds - startSeconds;
  if (diffSeconds <= 0) return 0;
  return Math.max(1, Math.round(diffSeconds / 60));
}

function summarizeWorkModes(sessions = [], fallbackMode = "WFO") {
  const modes = [];
  for (const s of sessions) {
    if (!s || (s.sessionType && s.sessionType !== "WORK")) continue;
    const mode = s.workMode || fallbackMode || "WFO";
    if (!modes.includes(mode)) modes.push(mode);
  }
  return modes.length ? modes.join("+") : fallbackMode || "WFO";
}

function evaluateLateCover({
  firstCheckInAt,
  workMinutes = 0,
  settings = DEFAULT_SETTINGS,
  now = new Date(),
  hasOpenSession = false,
}) {
  const targetMinutes = Math.max(0, Math.round(Number(settings.dailyHoursCap || 8) * 60));
  const safeWork = Math.max(0, Number(workMinutes || 0));
  const lateByMinutes = computeLateByMinutes(firstCheckInAt, settings);

  if (lateByMinutes <= 0) {
    return {
      isLate: false,
      lateByMinutes: 0,
      lateCoveredMinutes: 0,
      remainingCoverMinutes: 0,
      coverStatus: "NONE",
      coverEligible: false,
      targetMinutes,
      suggestedCoverOutAt: null,
    };
  }

  const allowCover = settings.allowLateCover !== false;
  const maxLate = Number(settings.maxLateCoverMinutes ?? 120);
  const coverEligible = allowCover && (maxLate === 0 || lateByMinutes <= maxLate);

  if (!coverEligible) {
    return {
      isLate: true,
      lateByMinutes,
      lateCoveredMinutes: 0,
      remainingCoverMinutes: 0,
      coverStatus: "UNCOVERED",
      coverEligible: false,
      targetMinutes,
      suggestedCoverOutAt: null,
    };
  }

  const shortFromTarget = Math.max(0, targetMinutes - safeWork);
  const lateCoveredMinutes = Math.max(0, Math.min(lateByMinutes, lateByMinutes - shortFromTarget));

  let coverStatus = "UNCOVERED";
  if (safeWork >= targetMinutes) {
    coverStatus = "COVERED";
  } else if (lateCoveredMinutes > 0) {
    coverStatus = "PARTIAL";
  }

  let suggestedCoverOutAt = null;
  if (shortFromTarget > 0) {
    const anchorMs = hasOpenSession
      ? new Date(now).getTime()
      : firstCheckInAt
        ? new Date(firstCheckInAt).getTime() + targetMinutes * 60000
        : null;
    if (anchorMs) {
      suggestedCoverOutAt = new Date(
        hasOpenSession ? anchorMs + shortFromTarget * 60000 : anchorMs
      ).toISOString();
    }
  }

  return {
    isLate: true,
    lateByMinutes,
    lateCoveredMinutes,
    remainingCoverMinutes: shortFromTarget,
    coverStatus,
    coverEligible: true,
    targetMinutes,
    suggestedCoverOutAt,
  };
}

function isSessionStaleAcrossDay(checkInAt, now = new Date(), effectiveRules = DEFAULT_SETTINGS) {
  if (!checkInAt) return true;
  const tz = effectiveRules?.timezone || DEFAULT_SETTINGS.timezone;
  const sessionDate = formatDateInTimezone(checkInAt, tz);
  const todayDate = formatDateInTimezone(now, tz);
  if (sessionDate >= todayDate) return false;

  const elapsedHours = (new Date(now).getTime() - new Date(checkInAt).getTime()) / 3600000;
  if (!Number.isFinite(elapsedHours) || elapsedHours > 16) return true;

  const localHour = Number(String(formatTimeInTimezone(now, tz) || "00").slice(0, 2));
  const cutoffHour = effectiveRules?.isNightShift ? 12 : 5;
  return localHour >= cutoffHour;
}

function extractClientIp(req) {
  const forwarded = req?.headers?.["x-forwarded-for"];
  if (forwarded) {
    const first = String(forwarded).split(",")[0].trim();
    if (first) return first.replace(/^::ffff:/, "").slice(0, 64);
  }
  const raw = req?.ip || req?.socket?.remoteAddress || "";
  return String(raw).replace(/^::ffff:/, "").slice(0, 64) || null;
}

function ipv4ToInt(ip) {
  const parts = String(ip).trim().split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = (result << 8) + num;
  }
  return result >>> 0;
}

function matchCidr(clientIp, cidr) {
  const [rangeIp, bitsRaw] = String(cidr).split("/");
  const bits = Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const ipInt = ipv4ToInt(clientIp);
  const rangeInt = ipv4ToInt(rangeIp);
  if (ipInt === null || rangeInt === null) return false;
  if (bits === 0) return true;
  const mask = (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (rangeInt & mask);
}

function isOfficeIpVerified(clientIp, allowedOfficeIpsCsv = "") {
  if (!clientIp || !allowedOfficeIpsCsv) return false;
  const entries = String(allowedOfficeIpsCsv)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!entries.length) return false;
  return entries.some((pattern) => {
    if (pattern.includes("/")) return matchCidr(clientIp, pattern);
    if (pattern.endsWith("*")) return clientIp.startsWith(pattern.slice(0, -1));
    return clientIp === pattern || clientIp.startsWith(pattern);
  });
}

function isWifiSsidVerified(wifiSsid, allowedWifiSsidsCsv = "") {
  if (!allowedWifiSsidsCsv || !String(allowedWifiSsidsCsv).trim()) return true;
  if (!wifiSsid) return false;
  const normalized = String(wifiSsid).trim().toLowerCase();
  const entries = String(allowedWifiSsidsCsv)
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (!entries.length) return true;
  return entries.includes(normalized);
}

function calculateDistanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(Number(lat2) - Number(lat1));
  const dLon = toRad(Number(lon2) - Number(lon1));
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

function evaluateGeoFence({
  latitude,
  longitude,
  workMode = "WFO",
  sites = [],
  settings = DEFAULT_SETTINGS,
  userDepartment = null,
}) {
  const enabled = Boolean(settings?.geoFencingEnabled);
  const requiresCheck = enabled && (workMode === "WFO" || workMode === "FIELD");
  const hasCoords =
    latitude !== null &&
    latitude !== undefined &&
    longitude !== null &&
    longitude !== undefined &&
    Number.isFinite(Number(latitude)) &&
    Number.isFinite(Number(longitude));

  const candidateSites = [];
  for (const site of sites) {
    if (site && site.isActive !== false && site.latitude != null && site.longitude != null) {
      if (!site.assignedDepartment || !userDepartment || site.assignedDepartment === userDepartment) {
        candidateSites.push({
          id: site.id,
          name: site.name,
          locationType: site.locationType || "OFFICE",
          latitude: Number(site.latitude),
          longitude: Number(site.longitude),
          radiusMeters: Number(site.radiusMeters || 200),
        });
      }
    }
  }

  if (
    settings?.officeLatitude !== null &&
    settings?.officeLatitude !== undefined &&
    settings?.officeLongitude !== null &&
    settings?.officeLongitude !== undefined &&
    settings.officeLatitude !== "" &&
    settings.officeLongitude !== ""
  ) {
    candidateSites.push({
      id: "primary-office",
      name: "Primary Office",
      locationType: "OFFICE",
      latitude: Number(settings.officeLatitude),
      longitude: Number(settings.officeLongitude),
      radiusMeters: Number(settings.officeRadiusMeters || 200),
    });
  }

  if (!hasCoords) {
    return {
      required: requiresCheck,
      geoVerified: false,
      geoStatus: requiresCheck ? "NO_GPS" : "NOT_REQUIRED",
      distanceMeters: null,
      matchedSiteName: null,
      matchedSiteType: null,
    };
  }

  if (!candidateSites.length) {
    return {
      required: requiresCheck,
      geoVerified: !requiresCheck,
      geoStatus: requiresCheck ? "OUTSIDE_FENCE" : "NOT_REQUIRED",
      distanceMeters: null,
      matchedSiteName: null,
      matchedSiteType: null,
    };
  }

  const modeFilteredSites =
    workMode === "WFO"
      ? candidateSites.filter((s) => s.locationType === "OFFICE")
      : candidateSites;
  const activePool = modeFilteredSites.length ? modeFilteredSites : candidateSites;

  let nearest = null;
  let insideMatch = null;

  for (const site of activePool) {
    const dist = calculateDistanceMeters(latitude, longitude, site.latitude, site.longitude);
    if (!nearest || dist < nearest.distanceMeters) {
      nearest = { ...site, distanceMeters: dist };
    }
    if (dist <= site.radiusMeters && (!insideMatch || dist < insideMatch.distanceMeters)) {
      insideMatch = { ...site, distanceMeters: dist };
    }
  }

  if (insideMatch) {
    return {
      required: requiresCheck,
      geoVerified: true,
      geoStatus: "VERIFIED",
      distanceMeters: insideMatch.distanceMeters,
      matchedSiteName: insideMatch.name,
      matchedSiteType: insideMatch.locationType,
    };
  }

  return {
    required: requiresCheck,
    geoVerified: false,
    geoStatus: requiresCheck ? "OUTSIDE_FENCE" : "NOT_REQUIRED",
    distanceMeters: nearest ? nearest.distanceMeters : null,
    matchedSiteName: nearest ? nearest.name : null,
    matchedSiteType: nearest ? nearest.locationType : null,
  };
}

function hasNightHoursOverlap(checkInAt, checkOutAt, timezone = DEFAULT_SETTINGS.timezone) {
  if (!checkInAt) return false;
  const start = new Date(checkInAt);
  const end = checkOutAt ? new Date(checkOutAt) : start;
  const startParts = getTimeZoneParts(start, timezone);
  const startHour = Number(startParts.hour);
  if (startHour >= 21 || startHour < 5) return true;
  if (!checkOutAt) return false;
  const endParts = getTimeZoneParts(end, timezone);
  const endHour = Number(endParts.hour);
  return endHour >= 22 || endHour <= 6;
}

function computeShiftAllowances({
  workMinutes = 0,
  workMode = "WFO",
  status = "PRESENT",
  checkInAt = null,
  checkOutAt = null,
  effectiveRules = DEFAULT_SETTINGS,
  timezone = DEFAULT_SETTINGS.timezone,
}) {
  if (status === "ABSENT" || status === "LEAVE") {
    return {
      nightAllowanceAmount: 0,
      fieldAllowanceAmount: 0,
      hazardousAllowanceAmount: 0,
      totalAllowanceAmount: 0,
    };
  }
  const minMinutes = Math.max(0, Math.round(Number(effectiveRules.minHoursForAllowance ?? 4) * 60));
  if (Number(workMinutes || 0) < minMinutes) {
    return {
      nightAllowanceAmount: 0,
      fieldAllowanceAmount: 0,
      hazardousAllowanceAmount: 0,
      totalAllowanceAmount: 0,
    };
  }

  const nightEligible =
    Boolean(effectiveRules.isNightShift) ||
    effectiveRules.shiftType === "NIGHT" ||
    hasNightHoursOverlap(checkInAt, checkOutAt, timezone);
  const fieldEligible = workMode === "FIELD" || effectiveRules.shiftType === "FIELD";
  const hazardousEligible =
    Boolean(effectiveRules.isHazardous) || effectiveRules.shiftType === "HAZARDOUS";

  const nightAllowanceAmount = nightEligible ? Number(effectiveRules.nightAllowancePerDay || 0) : 0;
  const fieldAllowanceAmount = fieldEligible ? Number(effectiveRules.fieldAllowancePerDay || 0) : 0;
  const hazardousAllowanceAmount = hazardousEligible
    ? Number(effectiveRules.hazardousAllowancePerDay || 0)
    : 0;
  const totalAllowanceAmount = Number(
    (nightAllowanceAmount + fieldAllowanceAmount + hazardousAllowanceAmount).toFixed(2)
  );

  return {
    nightAllowanceAmount: Number(nightAllowanceAmount.toFixed(2)),
    fieldAllowanceAmount: Number(fieldAllowanceAmount.toFixed(2)),
    hazardousAllowanceAmount: Number(hazardousAllowanceAmount.toFixed(2)),
    totalAllowanceAmount,
  };
}

function monthRange(monthStr) {
  const [year, month] = monthStr.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startDate = `${monthStr}-01`;
  const endDate = `${monthStr}-${String(daysInMonth).padStart(2, "0")}`;
  return { year, month, daysInMonth, startDate, endDate };
}

function listMonthWorkingDays(
  monthStr,
  workingDaysCsv = DEFAULT_SETTINGS.workingDays,
  upToDateStr = null,
  holidayDatesSet = null,
  secondFourthSaturdayOff = true
) {
  const { startDate, endDate } = monthRange(monthStr);
  const effectiveEnd = upToDateStr && upToDateStr < endDate ? upToDateStr : endDate;
  if (effectiveEnd < startDate) return [];
  return enumerateDateRange(startDate, effectiveEnd).filter((dateStr) =>
    isWorkingDay(dateStr, workingDaysCsv, holidayDatesSet, secondFourthSaturdayOff)
  );
}

function computeAttendanceStats({
  records = [],
  monthStr,
  settings = DEFAULT_SETTINGS,
  todayDateStr,
  pendingRequestsCount = 0,
  holidayDates = [],
}) {
  const holidaySet = new Set(holidayDates);
  const satOff = settings.secondFourthSaturdayOff !== false;
  const { startDate, endDate } = monthRange(monthStr);
  const allMonthWorkingDays = listMonthWorkingDays(monthStr, settings.workingDays, null, holidaySet, satOff);
  const eligibleWorkingDays = listMonthWorkingDays(monthStr, settings.workingDays, todayDateStr, holidaySet, satOff);
  const recordByDate = new Map(records.map((record) => [String(record.attendanceDate), record]));

  let totalPresent = 0;
  let totalAbsent = 0;
  let totalHalfDays = 0;
  let totalLeaves = 0;
  let lateCount = 0;
  let coverCount = 0;
  let partialCoverCount = 0;
  let earlyOutCount = 0;
  let compOffEarned = 0;
  let totalOvertimeMinutes = 0;
  let totalDeficitMinutes = 0;
  let totalLateByMinutes = 0;
  let totalLateCoveredMinutes = 0;
  let totalBreakMinutes = 0;
  let totalNetMinutes = 0;
  let attendedWithCheckIn = 0;
  let onTimeCheckIns = 0;

  for (const record of records) {
    const status = record.status;
    const coverStatus = record.coverStatus || "NONE";
    if (status === "PRESENT") {
      totalPresent += 1;
      if (coverStatus === "COVERED") coverCount += 1;
      else if (coverStatus === "PARTIAL") partialCoverCount += 1;
    } else if (status === "LATE") {
      totalPresent += 1;
      if (coverStatus === "COVERED") coverCount += 1;
      else if (coverStatus === "PARTIAL") partialCoverCount += 1;
      else lateCount += 1;
    } else if (status === "HALF_DAY") {
      totalHalfDays += 1;
    } else if (status === "LEAVE") {
      totalLeaves += 1;
    } else if (status === "ABSENT") {
      totalAbsent += 1;
    }

    if (record.isEarlyOut) earlyOutCount += 1;
    if (record.isCompOffEligible) compOffEarned += 1;
    totalOvertimeMinutes += Number(record.overtimeMinutes || 0);
    totalDeficitMinutes += Number(record.deficitMinutes || 0);
    totalLateByMinutes += Number(record.lateByMinutes || 0);
    totalLateCoveredMinutes += Number(record.lateCoveredMinutes || 0);
    totalBreakMinutes += Number(record.breakMinutes || 0);
    totalNetMinutes += Number(record.totalMinutes || 0);

    if (record.firstCheckInAt && status !== "LEAVE" && status !== "ABSENT") {
      attendedWithCheckIn += 1;
      if (!isLateCheckIn(record.firstCheckInAt, settings)) {
        onTimeCheckIns += 1;
      }
    }
  }

  let attendedDays = 0;
  for (const dayStr of eligibleWorkingDays) {
    const record = recordByDate.get(dayStr);
    if (!record) {
      if (dayStr < todayDateStr) totalAbsent += 1;
      continue;
    }
    if (record.status === "PRESENT" || record.status === "LATE" || record.status === "HALF_DAY") {
      attendedDays += 1;
    }
  }

  const attendanceRate = eligibleWorkingDays.length
    ? Math.round((attendedDays / eligibleWorkingDays.length) * 100)
    : 0;

  const lateThreshold = Number(settings.lateToHalfDayThreshold || 0);
  const latePenaltyHalfDays = lateThreshold > 0 ? Math.floor(lateCount / lateThreshold) : 0;

  const weeklyAnchor = todayDateStr >= startDate && todayDateStr <= endDate ? todayDateStr : endDate;
  const anchorDate = new Date(`${weeklyAnchor}T00:00:00Z`);
  const weeklyHours = [];
  let weeklyRawMinutes = 0;
  let weeklyCappedMinutes = 0;
  let weeklyBreakMinutes = 0;

  for (let offset = 6; offset >= 0; offset -= 1) {
    const cursor = new Date(anchorDate);
    cursor.setUTCDate(cursor.getUTCDate() - offset);
    const dateStr = cursor.toISOString().slice(0, 10);
    if (dateStr < startDate || dateStr > endDate) continue;
    const record = recordByDate.get(dateStr);
    const rawMinutes = Number(record?.totalMinutes || 0);
    const breakMins = Number(record?.breakMinutes || 0);
    const cappedMinutes = capDailyMinutes(rawMinutes, settings.dailyHoursCap);
    weeklyRawMinutes += rawMinutes;
    weeklyCappedMinutes += cappedMinutes;
    weeklyBreakMinutes += breakMins;
    weeklyHours.push({
      date: dateStr,
      label: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(cursor),
      rawMinutes,
      breakMinutes: breakMins,
      cappedMinutes,
      hours: Number((cappedMinutes / 60).toFixed(1)),
    });
  }

  const totalWeeklyHours = Number((weeklyCappedMinutes / 60).toFixed(1));
  const dailyAverageHours = weeklyHours.length
    ? Number((totalWeeklyHours / weeklyHours.length).toFixed(1))
    : 0;

  return {
    month: monthStr,
    timezone: settings.timezone || DEFAULT_SETTINGS.timezone,
    dailyHoursCap: Number(settings.dailyHoursCap || 8),
    shiftName: settings.shiftName || "Default Office Shift",
    attendanceRate,
    attendedDays,
    eligibleWorkingDays: eligibleWorkingDays.length,
    onTimeCheckIns,
    attendedWithCheckIn,
    pendingRequestsCount,
    totalWorkingDays: allMonthWorkingDays.length,
    holidaysCount: holidaySet.size,
    totalPresent,
    totalAbsent,
    totalHalfDays,
    totalLeaves,
    lateCount,
    coverCount,
    partialCoverCount,
    earlyOutCount,
    compOffEarned,
    lateToHalfDayThreshold: lateThreshold,
    latePenaltyHalfDays,
    totalOvertimeMinutes,
    totalDeficitMinutes,
    totalLateByMinutes,
    totalLateCoveredMinutes,
    netMinuteBalance:
      settings.coverMinutePoolEnabled !== false
        ? totalOvertimeMinutes - totalDeficitMinutes
        : -totalDeficitMinutes,
    coverMinutePoolEnabled: settings.coverMinutePoolEnabled !== false,
    totalBreakMinutes,
    totalNetMinutes,
    weeklyHours,
    totalWeeklyHours,
    dailyAverageHours,
    totalWeeklyRawMinutes: weeklyRawMinutes,
    weeklyBreakMinutes,
    monthlyDistribution: {
      PRESENT: Math.max(0, totalPresent - lateCount - coverCount - partialCoverCount),
      COVER: coverCount,
      PARTIAL_COVER: partialCoverCount,
      LATE: lateCount,
      HALF_DAY: totalHalfDays,
      LEAVE: totalLeaves,
      ABSENT: totalAbsent,
    },
  };
}

function escapeCsvCell(value) {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

async function resolveApprovalRecipients(actor, User, transaction) {
  if (actor?.reportsToId) {
    const direct = await User.findOne({
      where: { id: actor.reportsToId, status: "ACTIVE", isActive: true },
      attributes: ["id", "name", "email", "department", "position"],
      transaction,
    });
    if (direct) return [direct];
  }
  return User.findAll({
    where: {
      position: "MANAGER",
      status: "ACTIVE",
      isActive: true,
      id: { [Op.ne]: actor.id },
    },
    attributes: ["id", "name", "email", "department", "position"],
    transaction,
  });
}

module.exports = {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  formatTimeInTimezone,
  parseLocalTimeToUtc,
  isSecondOrFourthSaturday,
  getSecondAndFourthSaturdays,
  buildBirthdayOccurrencesForMonth,
  isWorkingDay,
  enumerateDateRange,
  countLeaveDays,
  resolveEffectiveRules,
  isLateCheckIn,
  isEarlyCheckOut,
  computeDurationMinutes,
  computeMergedWorkMinutes,
  capDailyMinutes,
  computeOvertimeAndDeficit,
  computeLateByMinutes,
  summarizeWorkModes,
  evaluateLateCover,
  isSessionStaleAcrossDay,
  extractClientIp,
  isOfficeIpVerified,
  isWifiSsidVerified,
  calculateDistanceMeters,
  evaluateGeoFence,
  hasNightHoursOverlap,
  computeShiftAllowances,
  monthRange,
  listMonthWorkingDays,
  computeAttendanceStats,
  escapeCsvCell,
  resolveApprovalRecipients,
};
