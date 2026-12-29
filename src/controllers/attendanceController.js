const { Op } = require("sequelize");
const db = require("../models");
const { can } = require("../lib/rbac");
const { isManager } = require("../lib/permissions");
const { visibleUserIds } = require("../lib/queryFilters");
const { postDailyCelebrationsToChat } = require("../lib/celebrations");
const {
  buildPunchInChatMessage,
  buildPunchOutChatMessage,
  resolveActorName,
  postActivityToChat,
} = require("../lib/chatActivity");
const { triggerRealtimePoll } = require("../lib/realtimeNotifications");
const { checkAssignmentAvailability, computeLeaveImpact, getMonthlyWorkLogForCalendar } = require("../lib/attendanceLinkHelpers");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  formatTimeInTimezone,
  parseLocalTimeToUtc,
  resolveEffectiveRules,
  isSecondOrFourthSaturday,
  getSecondAndFourthSaturdays,
  buildBirthdayOccurrencesForMonth,
  isWorkingDay,
  enumerateDateRange,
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
  evaluateGeoFence,
  computeShiftAllowances,
  monthRange,
  computeAttendanceStats,
  escapeCsvCell,
  resolveApprovalRecipients,
} = require("../lib/attendanceHelpers");
const { dispatchMultiChannelAlert } = require("../lib/notificationDispatcher");
const { buildDailyHrDigest, sendDailyHrDigest, emitPendingLeaveReminders } = require("../lib/hrDigest");

const {
  User,
  Task,
  Ticket,
  MeetingAttendance,
  AttendanceSetting,
  AttendancePreference,
  AttendanceRecord,
  AttendanceSession,
  AttendanceRequest,
  AttendanceHoliday,
  AttendanceShift,
  LeaveRequest,
  GeoFenceLocation,
  NotificationLog,
  Notification,
} = db;

async function loadSettings(transaction) {
  const row = await AttendanceSetting.findOne({ order: [["id", "ASC"]], transaction });
  return row ? row.get({ plain: true }) : { ...DEFAULT_SETTINGS };
}

async function loadPreferenceRecord(userId, transaction) {
  const pref = await AttendancePreference.findByPk(userId, { transaction });
  return pref
    ? pref.get({ plain: true })
    : {
        userId,
        autoCheckIn: false,
        shiftId: null,
        preferredWorkMode: "WFO",
        dateOfBirth: null,
        whatsappNumber: null,
        notifyInApp: true,
        notifyEmail: true,
        notifyWhatsapp: false,
        faceProfilePhoto: null,
        faceEnrolledAt: null,
      };
}

async function loadTeamBirthdays(transaction) {
  const prefs = await AttendancePreference.findAll({
    where: { dateOfBirth: { [Op.ne]: null } },
    include: [
      {
        model: User,
        as: "user",
        where: { status: "ACTIVE", isActive: true },
        attributes: ["id", "name", "department"],
      },
    ],
    transaction,
  });
  return prefs.map((row) => ({
    userId: Number(row.userId),
    name: row.user?.name || "Team member",
    department: row.user?.department || "",
    dateOfBirth: row.dateOfBirth,
  }));
}

async function loadEffectiveRulesForUser(userOrId, workspaceSettings, transaction) {
  const user =
    typeof userOrId === "object" && userOrId !== null
      ? userOrId
      : await User.findByPk(userOrId, { attributes: ["id", "department"], transaction, raw: true });
  const pref = await loadPreferenceRecord(user?.id || userOrId, transaction);

  let assignedShift = null;
  if (pref.shiftId) {
    assignedShift = await AttendanceShift.findByPk(pref.shiftId, { transaction, raw: true });
  }
  let departmentShift = null;
  if (!assignedShift && user?.department) {
    departmentShift = await AttendanceShift.findOne({
      where: { department: user.department },
      order: [["isDefault", "DESC"], ["id", "ASC"]],
      transaction,
      raw: true,
    });
  }
  if (!assignedShift && !departmentShift) {
    departmentShift = await AttendanceShift.findOne({
      where: { department: null, isDefault: true },
      order: [["id", "ASC"]],
      transaction,
      raw: true,
    });
  }

  return {
    pref,
    effectiveRules: resolveEffectiveRules(workspaceSettings, assignedShift, departmentShift),
  };
}

async function loadHolidaySetForRange(startDate, endDate, transaction) {
  const rows = await AttendanceHoliday.findAll({
    where: {
      holidayDate: { [Op.between]: [startDate, endDate] },
    },
    order: [["holidayDate", "ASC"]],
    transaction,
    raw: true,
  });
  return {
    holidays: rows,
    requiredHolidaySet: new Set(rows.filter((h) => !h.isOptional).map((h) => String(h.holidayDate))),
  };
}

async function resolveScopedTargetUser(actor, requestedUserId) {
  if (!requestedUserId || Number(requestedUserId) === Number(actor.id)) {
    return { allowed: true, userId: Number(actor.id) };
  }
  if (!can(actor, "attendance:view:any") && !can(actor, "attendance:view:team")) {
    return { allowed: false, userId: null };
  }
  const visible = await visibleUserIds(User, actor, { includeSelf: true });
  if (!visible.includes(Number(requestedUserId))) {
    return { allowed: false, userId: null };
  }
  return { allowed: true, userId: Number(requestedUserId) };
}

async function syncRecordSummary(record, effectiveRules, transaction) {
  const sessions = await AttendanceSession.findAll({
    where: { attendanceRecordId: record.id },
    order: [["checkInAt", "ASC"]],
    transaction,
  });

  if (!sessions.length) {
    return { record, sessions: [] };
  }

  const workSessions = sessions.filter((s) => (s.sessionType || "WORK") === "WORK");
  const breakSessions = sessions.filter((s) => s.sessionType === "BREAK");

  const firstWork = workSessions[0] || sessions[0];
  const firstCheckInAt = firstWork.checkInAt;

  const closedSessions = sessions.filter((s) => Boolean(s.checkOutAt));
  const lastCheckOutAt = closedSessions.length
    ? closedSessions.reduce(
        (latest, s) => (new Date(s.checkOutAt) > new Date(latest) ? s.checkOutAt : latest),
        closedSessions[0].checkOutAt
      )
    : null;

  const closedWorkSessions = workSessions.filter((s) => Boolean(s.checkOutAt));
  const workMinutes = computeMergedWorkMinutes(closedWorkSessions);
  const breakMinutes = breakSessions.reduce(
    (sum, s) => sum + (s.checkOutAt ? Number(s.durationMinutes || 0) : 0),
    0
  );

  const hasOpenSession = sessions.some((s) => !s.checkOutAt);
  const { overtimeMinutes, deficitMinutes } = computeOvertimeAndDeficit(
    workMinutes,
    effectiveRules.dailyHoursCap
  );
  const workModesSummary = summarizeWorkModes(workSessions, record.workMode || "WFO");
  const coverEval = evaluateLateCover({
    firstCheckInAt,
    workMinutes,
    settings: effectiveRules,
    hasOpenSession,
  });
  const isEarlyOut =
    !hasOpenSession && lastCheckOutAt
      ? isEarlyCheckOut(lastCheckOutAt, effectiveRules) && deficitMinutes > 0
      : false;

  let nextStatus = record.status;
  if (nextStatus === "ABSENT" || nextStatus === "PRESENT" || nextStatus === "LATE") {
    if (!isLateCheckIn(firstCheckInAt, effectiveRules)) {
      nextStatus = "PRESENT";
    } else if (coverEval.coverStatus === "COVERED" || coverEval.coverStatus === "PARTIAL") {
      nextStatus = "PRESENT";
    } else {
      nextStatus = "LATE";
    }
  }

  const allowances = computeShiftAllowances({
    workMinutes,
    workMode: record.workMode || "WFO",
    status: nextStatus,
    checkInAt: firstCheckInAt,
    checkOutAt: lastCheckOutAt,
    effectiveRules,
    timezone: effectiveRules.timezone,
  });

  await record.update(
    {
      firstCheckInAt,
      lastCheckOutAt,
      totalMinutes: workMinutes,
      breakMinutes,
      overtimeMinutes,
      deficitMinutes: hasOpenSession ? 0 : deficitMinutes,
      lateByMinutes: coverEval.lateByMinutes,
      lateCoveredMinutes: coverEval.lateCoveredMinutes,
      coverStatus: coverEval.coverStatus,
      workModesSummary,
      isEarlyOut,
      status: nextStatus,
      shiftId: effectiveRules.shiftId || record.shiftId || null,
      nightAllowanceAmount: allowances.nightAllowanceAmount,
      fieldAllowanceAmount: allowances.fieldAllowanceAmount,
      hazardousAllowanceAmount: allowances.hazardousAllowanceAmount,
      totalAllowanceAmount: allowances.totalAllowanceAmount,
    },
    { transaction }
  );

  return { record, sessions };
}

function formatTodayPayload(record, sessions, activeSession, effectiveRules, pref, todayDate, holidayInfo, missedCheckOut = null) {
  const now = new Date();
  const workSessions = sessions.filter((s) => (s.sessionType || "WORK") === "WORK");
  const closedBreakMinutes = sessions.reduce(
    (sum, s) => sum + (s.sessionType === "BREAK" && s.checkOutAt ? Number(s.durationMinutes || 0) : 0),
    0
  );

  const openMinutes = activeSession ? computeDurationMinutes(activeSession.checkInAt, now) : 0;
  const isOnBreak = Boolean(activeSession && activeSession.sessionType === "BREAK");
  const isCheckedIn = Boolean(activeSession);

  const liveWorkMinutes = computeMergedWorkMinutes(workSessions, now);
  const liveBreakMinutes = closedBreakMinutes + (isOnBreak ? openMinutes : 0);
  const cappedLiveMinutes = capDailyMinutes(liveWorkMinutes, effectiveRules.dailyHoursCap);
  const { overtimeMinutes, deficitMinutes } = computeOvertimeAndDeficit(liveWorkMinutes, effectiveRules.dailyHoursCap);
  const workModesSummary = summarizeWorkModes(sessions, record?.workMode || pref.preferredWorkMode || "WFO");
  const coverEval = evaluateLateCover({
    firstCheckInAt: record?.firstCheckInAt || null,
    workMinutes: liveWorkMinutes,
    settings: effectiveRules,
    now,
    hasOpenSession: isCheckedIn,
  });

  return {
    todayDate,
    timezone: effectiveRules.timezone,
    status: record ? record.status : "ABSENT",
    workMode: record?.workMode || pref.preferredWorkMode || "WFO",
    workModesSummary,
    preferredWorkMode: pref.preferredWorkMode || "WFO",
    isCheckedIn,
    isOnBreak,
    activeBreakLabel: isOnBreak ? activeSession.breakLabel || "SHORT" : null,
    firstCheckInAt: record?.firstCheckInAt || null,
    lastCheckOutAt: record?.lastCheckOutAt || null,
    totalMinutes: liveWorkMinutes,
    breakMinutes: liveBreakMinutes,
    grossMinutes: liveWorkMinutes + liveBreakMinutes,
    cappedMinutes: cappedLiveMinutes,
    overtimeMinutes,
    deficitMinutes: isCheckedIn ? 0 : deficitMinutes,
    lateByMinutes: coverEval.lateByMinutes,
    lateCoveredMinutes: coverEval.lateCoveredMinutes,
    remainingCoverMinutes: coverEval.remainingCoverMinutes,
    coverStatus: coverEval.coverStatus,
    suggestedCoverOutAt: coverEval.suggestedCoverOutAt,
    isEarlyOut: Boolean(record?.isEarlyOut),
    isCompOffEligible: Boolean(record?.isCompOffEligible),
    ipVerified: Boolean(record?.ipVerified),
    checkInIp: record?.checkInIp || null,
    wifiSsid: record?.wifiSsid || null,
    geoVerified: Boolean(record?.geoVerified),
    geoStatus: record?.geoStatus || "NOT_REQUIRED",
    gpsDistanceMeters: record?.gpsDistanceMeters ?? null,
    matchedSiteName: record?.matchedSiteName || null,
    selfieVerified: Boolean(record?.selfieVerified),
    faceVerificationStatus: record?.faceVerificationStatus || "NOT_REQUIRED",
    faceEnrolled: Boolean(pref.faceProfilePhoto),
    nightAllowanceAmount: Number(record?.nightAllowanceAmount || 0),
    fieldAllowanceAmount: Number(record?.fieldAllowanceAmount || 0),
    hazardousAllowanceAmount: Number(record?.hazardousAllowanceAmount || 0),
    totalAllowanceAmount: Number(record?.totalAllowanceAmount || 0),
    locationLabel: record?.locationLabel || null,
    notes: record?.notes || null,
    autoCheckIn: Boolean(pref.autoCheckIn),
    whatsappNumber: pref.whatsappNumber || null,
    notifyInApp: pref.notifyInApp !== false,
    notifyEmail: pref.notifyEmail !== false,
    notifyWhatsapp: Boolean(pref.notifyWhatsapp),
    dateOfBirth: pref.dateOfBirth || null,
    holiday: holidayInfo || null,
    todaysBirthdays: pref.todaysBirthdays || [],
    missedCheckOut,
    settings: effectiveRules,
    sessions: sessions.map((session) => ({
      id: session.id,
      sessionType: session.sessionType || "WORK",
      breakLabel: session.breakLabel || null,
      workMode: session.workMode || "WFO",
      checkInAt: session.checkInAt,
      checkOutAt: session.checkOutAt,
      durationMinutes: session.checkOutAt
        ? Number(session.durationMinutes || 0)
        : computeDurationMinutes(session.checkInAt, now),
      source: session.source,
      ipVerified: Boolean(session.ipVerified),
      geoVerified: Boolean(session.geoVerified),
      geoStatus: session.geoStatus || "NOT_REQUIRED",
      gpsDistanceMeters: session.gpsDistanceMeters ?? null,
      matchedSiteName: session.matchedSiteName || null,
      hasSelfie: Boolean(session.hasSelfie),
      faceVerificationStatus: session.faceVerificationStatus || "NOT_REQUIRED",
      faceMatchScore: session.faceMatchScore !== null && session.faceMatchScore !== undefined ? Number(session.faceMatchScore) : null,
      notes: session.notes,
      isOpen: !session.checkOutAt,
    })),
  };
}

async function closeStaleOpenSessions(user, effectiveRules, todayDate, transaction) {
  try {
    const now = new Date();
    const openSessions = await AttendanceSession.findAll({
      where: { userId: user.id, checkOutAt: null },
      order: [["checkInAt", "ASC"]],
      transaction,
    });
    const stale = openSessions.filter((session) => {
      if (!session || session.checkOutAt) return false;
      return isSessionStaleAcrossDay(session.checkInAt, now, effectiveRules);
    });
    if (!stale.length) return [];

    const touchedRecordIds = new Set();
    for (const session of stale) {
      if (typeof session.update !== "function") continue;
      const existingNote = session.notes ? `${session.notes} | ` : "";
      await session.update(
        {
          checkOutAt: session.checkInAt,
          durationMinutes: 0,
          notes: `${existingNote}Auto-closed: missed check-out`,
        },
        transaction ? { transaction } : undefined
      );
      if (session.attendanceRecordId) {
        touchedRecordIds.add(Number(session.attendanceRecordId));
      }
    }

    for (const recordId of touchedRecordIds) {
      const prevRecord = await AttendanceRecord.findByPk(recordId, transaction ? { transaction } : undefined);
      if (!prevRecord || typeof prevRecord.update !== "function") continue;
      const noteText = prevRecord.notes || "";
      if (!/Missed check-out/i.test(noteText)) {
        await prevRecord.update(
          {
            notes: noteText
              ? `${noteText}\nMissed check-out — correction required`
              : "Missed check-out — correction required",
          },
          transaction ? { transaction } : undefined
        );
      }
      await syncRecordSummary(prevRecord, effectiveRules, transaction);
    }

    return stale;
  } catch {
    return [];
  }
}

async function findLatestMissedCheckOut(userId, todayDate, transaction) {
  try {
    const row = await AttendanceRecord.findOne({
      where: {
        userId,
        attendanceDate: { [Op.lt]: todayDate },
        notes: { [Op.like]: "%Missed check-out%" },
      },
      order: [["attendanceDate", "DESC"]],
      transaction,
      raw: true,
    });
    if (!row || !row.attendanceDate) return null;
    const approvedFix = await AttendanceRequest.findOne({
      where: {
        userId,
        attendanceDate: row.attendanceDate,
        correctionType: "MISSED_CHECK_OUT",
        status: "APPROVED",
      },
      transaction,
      raw: true,
    });
    if (approvedFix) return null;
    return {
      recordId: Number(row.id),
      date: String(row.attendanceDate),
      firstCheckInAt: row.firstCheckInAt || null,
    };
  } catch {
    return null;
  }
}

async function fetchTodayState(user, transaction) {
  const workspaceSettings = await loadSettings(transaction);
  const { pref, effectiveRules } = await loadEffectiveRulesForUser(user, workspaceSettings, transaction);
  const todayDate = formatDateInTimezone(new Date(), effectiveRules.timezone);
  const monthStr = todayDate.slice(0, 7);

  await closeStaleOpenSessions(user, effectiveRules, todayDate, transaction);

  const [record, dbHolidayInfo, memberBirthdays, missedCheckOut] = await Promise.all([
    AttendanceRecord.findOne({
      where: { userId: user.id, attendanceDate: todayDate },
      transaction,
    }),
    AttendanceHoliday.findOne({
      where: { holidayDate: todayDate },
      transaction,
      raw: true,
    }),
    loadTeamBirthdays(transaction),
    findLatestMissedCheckOut(user.id, todayDate, transaction),
  ]);

  let holidayInfo = dbHolidayInfo;
  if (!holidayInfo && effectiveRules.secondFourthSaturdayOff !== false && isSecondOrFourthSaturday(todayDate)) {
    const satMatch = getSecondAndFourthSaturdays(monthStr).find((item) => item.holidayDate === todayDate);
    if (satMatch) holidayInfo = satMatch;
  }

  const todaysBirthdays = buildBirthdayOccurrencesForMonth(monthStr, memberBirthdays, user.id).filter(
    (b) => b.dateStr === todayDate
  );
  pref.todaysBirthdays = todaysBirthdays;

  const now = new Date();
  let effectiveRecord = record;
  let effectiveDate = todayDate;

  let sessions = effectiveRecord
    ? await AttendanceSession.findAll({
        where: { attendanceRecordId: effectiveRecord.id },
        order: [["checkInAt", "ASC"]],
        transaction,
      })
    : [];

  let activeSession = sessions.find((session) => !session.checkOutAt) || null;

  if (!activeSession) {
    const openCandidates = await AttendanceSession.findAll({
      where: { userId: user.id, checkOutAt: null },
      order: [["checkInAt", "DESC"]],
      transaction,
    });
    const crossMidnightOpen = openCandidates.find(
      (s) => s && !s.checkOutAt && !isSessionStaleAcrossDay(s.checkInAt, now, effectiveRules)
    );
    if (crossMidnightOpen && crossMidnightOpen.attendanceRecordId) {
      const openRec = await AttendanceRecord.findByPk(crossMidnightOpen.attendanceRecordId, { transaction });
      if (openRec) {
        effectiveRecord = openRec;
        effectiveDate = String(openRec.attendanceDate || todayDate);
        sessions = await AttendanceSession.findAll({
          where: { attendanceRecordId: openRec.id },
          order: [["checkInAt", "ASC"]],
          transaction,
        });
        activeSession = sessions.find((session) => !session.checkOutAt) || crossMidnightOpen;
      }
    }
  }

  return formatTodayPayload(effectiveRecord, sessions, activeSession, effectiveRules, pref, effectiveDate, holidayInfo, missedCheckOut);
}

async function getToday(req, res) {
  try {
    const data = await fetchTodayState(req.user);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("Get today attendance error:", error);
    return res.status(500).json({ success: false, message: "Unable to load today's attendance." });
  }
}

async function validateWorkModeChecks({
  workMode,
  clientIp,
  wifiSsid,
  latitude,
  longitude,
  workspaceSettings,
  userDepartment,
  transaction,
}) {
  const ipMatched = isOfficeIpVerified(clientIp, workspaceSettings.allowedOfficeIps);
  const wifiMatched = isWifiSsidVerified(wifiSsid, workspaceSettings.allowedWifiSsids);
  const ipVerified = workMode === "WFO" && ipMatched && wifiMatched;

  if (
    workMode === "WFO" &&
    workspaceSettings.ipRestrictionEnabled &&
    !ipVerified &&
    workspaceSettings.ipRestrictionMode === "BLOCK"
  ) {
    return { blocked: { error: "IP_RESTRICTION_BLOCKED", clientIp } };
  }

  const geoSites = GeoFenceLocation
    ? await GeoFenceLocation.findAll({ where: { isActive: true }, transaction, raw: true })
    : [];
  const geoEval = evaluateGeoFence({
    latitude,
    longitude,
    workMode,
    sites: geoSites,
    settings: workspaceSettings,
    userDepartment,
  });

  if (geoEval.required && !geoEval.geoVerified && workspaceSettings.geoFenceEnforcement === "BLOCK") {
    return {
      blocked: {
        error: "GEO_FENCE_BLOCKED",
        geoStatus: geoEval.geoStatus,
        distanceMeters: geoEval.distanceMeters,
        matchedSiteName: geoEval.matchedSiteName,
      },
    };
  }

  return { blocked: null, ipVerified, geoEval };
}

function sendBlockedWorkModeResponse(res, outcome, actionLabel = "Check-in") {
  if (outcome?.error === "IP_RESTRICTION_BLOCKED") {
    return res.status(403).json({
      success: false,
      code: "IP_RESTRICTION_BLOCKED",
      message: `${actionLabel} blocked: Your network (${outcome.clientIp || "unknown"}) is not on the approved office Wi-Fi / IP list.`,
    });
  }
  if (outcome?.error === "GEO_FENCE_BLOCKED") {
    return res.status(403).json({
      success: false,
      code: "GEO_FENCE_BLOCKED",
      message:
        outcome.geoStatus === "NO_GPS"
          ? `${actionLabel} blocked: GPS location is required to verify you are inside an approved geo-fence.`
          : `${actionLabel} blocked: You are ${outcome.distanceMeters}m away from ${outcome.matchedSiteName || "office"} (outside allowed geo-fence).`,
    });
  }
  return null;
}

async function checkIn(req, res) {
  try {
    const source = req.body?.source === "AUTO" ? "AUTO" : "MANUAL";
    const notes = req.body?.notes || null;
    const locationLabel = req.body?.locationLabel || null;
    const latitude = req.body?.latitude ?? null;
    const longitude = req.body?.longitude ?? null;
    const gpsAccuracyMeters = req.body?.gpsAccuracyMeters ?? null;
    const wifiSsid = req.body?.wifiSsid || null;
    const selfieImage = req.body?.selfieImage || null;
    const faceMatchScore = req.body?.faceMatchScore ?? null;
    const faceDetected = req.body?.faceDetected;
    const clientIp = extractClientIp(req);
    const now = new Date();

    let postCommitContext = null;

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const workspaceSettings = await loadSettings(transaction);
      const { pref, effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings, transaction);
      const workMode = source === "AUTO" ? "WFO" : req.body?.workMode || pref.preferredWorkMode || "WFO";
      const todayDate = formatDateInTimezone(now, effectiveRules.timezone);

      await closeStaleOpenSessions(req.user, effectiveRules, todayDate, transaction);

      const openSession = await AttendanceSession.findOne({
        where: { userId: req.user.id, checkOutAt: null },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (openSession && !isSessionStaleAcrossDay(openSession.checkInAt, now, effectiveRules)) {
        return { error: openSession.sessionType === "BREAK" ? "ON_BREAK" : "ALREADY_CHECKED_IN" };
      }

      const modeCheck = await validateWorkModeChecks({
        workMode,
        clientIp,
        wifiSsid,
        latitude,
        longitude,
        workspaceSettings,
        userDepartment: req.user.department,
        transaction,
      });
      if (modeCheck.blocked) return modeCheck.blocked;
      const { ipVerified, geoEval } = modeCheck;

      // 3. Selfie / Face Verification
      const selfieMode = workspaceSettings.selfieRequiredMode || "ALL";
      const selfieRequired =
        Boolean(workspaceSettings.selfieRequiredOnCheckIn) &&
        (selfieMode === "ALL" ||
          (selfieMode === "WFO_ONLY" && workMode === "WFO") ||
          (selfieMode === "FIELD_ONLY" && workMode === "FIELD") ||
          (selfieMode === "OUTSIDE_FENCE" && !geoEval.geoVerified));

      if (selfieRequired && !selfieImage) {
        return { error: "SELFIE_REQUIRED" };
      }

      let faceVerificationStatus = "NOT_REQUIRED";
      if (selfieImage) {
        if (workspaceSettings.faceVerificationEnabled) {
          if (faceDetected === false) faceVerificationStatus = "FLAGGED";
          else if (faceMatchScore !== null && Number(faceMatchScore) >= 60) faceVerificationStatus = "VERIFIED";
          else if (faceDetected === true && !pref.faceProfilePhoto) faceVerificationStatus = "VERIFIED";
          else faceVerificationStatus = "PENDING_REVIEW";
        } else {
          faceVerificationStatus = "VERIFIED";
        }
      }

      const holiday = await AttendanceHoliday.findOne({ where: { holidayDate: todayDate }, transaction, raw: true });
      const selfBirthdayMatch =
        effectiveRules.birthdayHolidayEnabled !== false && pref.dateOfBirth
          ? buildBirthdayOccurrencesForMonth(
              todayDate.slice(0, 7),
              [{ userId: req.user.id, name: req.user.name, dateOfBirth: pref.dateOfBirth }],
              req.user.id
            ).some((b) => b.dateStr === todayDate)
          : false;
      const holidayDates = [];
      if (holiday && !holiday.isOptional) holidayDates.push(todayDate);
      if (selfBirthdayMatch) holidayDates.push(todayDate);
      const holidaySet = holidayDates.length ? new Set(holidayDates) : null;
      const isOffDay = !isWorkingDay(
        todayDate,
        effectiveRules.workingDays,
        holidaySet,
        effectiveRules.secondFourthSaturdayOff !== false
      );

      const isLateNow = isLateCheckIn(now, effectiveRules);
      let record = await AttendanceRecord.findOne({
        where: { userId: req.user.id, attendanceDate: todayDate },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (record) {
        const lockedOpen = await AttendanceSession.findOne({
          where: { userId: req.user.id, checkOutAt: null },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (lockedOpen && !isSessionStaleAcrossDay(lockedOpen.checkInAt, now, effectiveRules)) {
          return { error: lockedOpen.sessionType === "BREAK" ? "ON_BREAK" : "ALREADY_CHECKED_IN" };
        }
        if (source === "AUTO") {
          const existingSessions = await AttendanceSession.findAll({
            where: { attendanceRecordId: record.id },
            transaction,
          });
          if (existingSessions.length > 0) {
            return { error: "ALREADY_CHECKED_IN" };
          }
        }
      }

      let becameLateFirstCheckIn = false;

      if (!record) {
        const nextStatus = isLateNow ? "LATE" : "PRESENT";
        becameLateFirstCheckIn = nextStatus === "LATE";
        record = await AttendanceRecord.create(
          {
            userId: req.user.id,
            attendanceDate: todayDate,
            status: nextStatus,
            workMode,
            shiftId: effectiveRules.shiftId || null,
            firstCheckInAt: now,
            totalMinutes: 0,
            breakMinutes: 0,
            isCompOffEligible: isOffDay,
            checkInIp: clientIp,
            locationLabel: locationLabel || geoEval.matchedSiteName || null,
            ipVerified,
            checkInLat: latitude,
            checkInLng: longitude,
            gpsDistanceMeters: geoEval.distanceMeters,
            geoVerified: geoEval.geoVerified,
            geoStatus: geoEval.geoStatus,
            matchedSiteName: geoEval.matchedSiteName,
            wifiSsid,
            selfieVerified: faceVerificationStatus === "VERIFIED",
            faceVerificationStatus,
          },
          { transaction }
        );
      } else {
        const updates = {
          workMode,
          shiftId: effectiveRules.shiftId || record.shiftId || null,
          ...(locationLabel || geoEval.matchedSiteName
            ? { locationLabel: locationLabel || geoEval.matchedSiteName }
            : {}),
          ...(clientIp && !record.checkInIp ? { checkInIp: clientIp, ipVerified } : {}),
          ...(latitude !== null && longitude !== null
            ? {
                checkInLat: record.checkInLat ?? latitude,
                checkInLng: record.checkInLng ?? longitude,
                gpsDistanceMeters: geoEval.distanceMeters,
                geoVerified: geoEval.geoVerified,
                geoStatus: geoEval.geoStatus,
                matchedSiteName: geoEval.matchedSiteName,
              }
            : {}),
          ...(wifiSsid ? { wifiSsid } : {}),
          ...(selfieImage
            ? {
                selfieVerified: faceVerificationStatus === "VERIFIED",
                faceVerificationStatus,
              }
            : {}),
        };
        if (!record.firstCheckInAt) {
          updates.firstCheckInAt = now;
          updates.status =
            record.status === "HALF_DAY" ? "HALF_DAY" : isLateNow ? "LATE" : "PRESENT";
          becameLateFirstCheckIn = updates.status === "LATE";
        } else if (record.status === "ABSENT" || record.status === "LEAVE") {
          updates.status = isLateCheckIn(record.firstCheckInAt, effectiveRules) ? "LATE" : "PRESENT";
        }
        await record.update(updates, { transaction });
      }

      await AttendanceSession.create(
        {
          attendanceRecordId: record.id,
          userId: req.user.id,
          sessionType: "WORK",
          workMode,
          checkInAt: now,
          checkOutAt: null,
          durationMinutes: 0,
          source,
          checkInIp: clientIp,
          locationLabel: locationLabel || geoEval.matchedSiteName || null,
          latitude,
          longitude,
          gpsAccuracyMeters,
          gpsDistanceMeters: geoEval.distanceMeters,
          geoVerified: geoEval.geoVerified,
          geoStatus: geoEval.geoStatus,
          matchedSiteName: geoEval.matchedSiteName,
          wifiSsid,
          ipVerified,
          hasSelfie: Boolean(selfieImage),
          selfieData: selfieImage || null,
          faceVerificationStatus,
          faceMatchScore,
          notes,
        },
        { transaction }
      );

      await syncRecordSummary(record, effectiveRules, transaction);

      postCommitContext = {
        becameLateFirstCheckIn,
        todayDate,
        workspaceSettings,
        effectiveRules,
        pref,
        geoEval,
        ipVerified,
        workMode,
        faceVerificationStatus,
        clientIp,
      };

      return fetchTodayState(req.user, transaction);
    });

    if (outcome?.error === "ON_BREAK") {
      return res.status(409).json({
        success: false,
        message: "You are currently on a break. Resume work first.",
      });
    }
    if (outcome?.error === "ALREADY_CHECKED_IN") {
      return res.status(409).json({
        success: false,
        message: "You are already checked in. Please check out or take a break.",
      });
    }
    if (outcome?.error === "IP_RESTRICTION_BLOCKED" || outcome?.error === "GEO_FENCE_BLOCKED") {
      return sendBlockedWorkModeResponse(res, outcome, "Check-in");
    }
    if (outcome?.error === "SELFIE_REQUIRED") {
      return res.status(400).json({
        success: false,
        code: "SELFIE_REQUIRED",
        message: "Live selfie verification is required for check-in.",
      });
    }

    // Fire-and-forget automated alerts (Late arrival + Security flags)
    if (postCommitContext) {
      const {
        becameLateFirstCheckIn,
        todayDate,
        workspaceSettings,
        effectiveRules,
        pref,
        geoEval,
        ipVerified,
        workMode,
        faceVerificationStatus,
        clientIp,
      } = postCommitContext;

      (async () => {
        try {
          const actorName = await resolveActorName(req.user);
          await postActivityToChat({
            userId: req.user.id,
            message: buildPunchInChatMessage({
              name: actorName,
              at: now,
              timezone: effectiveRules.timezone,
            }),
          });

          if (becameLateFirstCheckIn) {
            const localIn = formatTimeInTimezone(now, effectiveRules.timezone);
            await dispatchMultiChannelAlert({
              user: req.user,
              pref,
              settings: workspaceSettings,
              eventType: "late_arrival",
              title: "Late Check-In Alert",
              message: `You checked in late today (${todayDate}) at ${localIn} (Shift starts ${effectiveRules.officeStartTime}, grace ${effectiveRules.lateGraceMinutes}m).`,
              link: "/dashboard/attendance",
              dedupeKey: `late-arrival-self:${req.user.id}:${todayDate}`,
            });

            const managers = await resolveApprovalRecipients(req.user, User);
            for (const mgr of managers) {
              const mgrPref = await AttendancePreference.findByPk(mgr.id, { raw: true });
              await dispatchMultiChannelAlert({
                user: mgr,
                pref: mgrPref,
                settings: workspaceSettings,
                eventType: "late_arrival",
                title: `Late Arrival · ${req.user.name}`,
                message: `${req.user.name} (${req.user.department}) checked in late at ${localIn} on ${todayDate}.`,
                link: "/dashboard/team-attendance",
                dedupeKey: `late-arrival-mgr:${req.user.id}:${todayDate}:${mgr.id}`,
              });
            }
          }

          const flags = [];
          if (geoEval.required && !geoEval.geoVerified) {
            flags.push(
              geoEval.geoStatus === "NO_GPS"
                ? "missing GPS location"
                : `outside geo-fence (${geoEval.distanceMeters}m from ${geoEval.matchedSiteName || "site"})`
            );
          }
          if (workMode === "WFO" && workspaceSettings.ipRestrictionEnabled && !ipVerified) {
            flags.push(`unverified office IP/Wi-Fi (${clientIp || "unknown"})`);
          }
          if (faceVerificationStatus === "FLAGGED") {
            flags.push("selfie face check flagged");
          }

          if (flags.length) {
            const managers = await resolveApprovalRecipients(req.user, User);
            for (const mgr of managers) {
              const mgrPref = await AttendancePreference.findByPk(mgr.id, { raw: true });
              await dispatchMultiChannelAlert({
                user: mgr,
                pref: mgrPref,
                settings: workspaceSettings,
                eventType: "attendance_security_flag",
                title: `Attendance Flag · ${req.user.name}`,
                message: `${req.user.name} checked in (${workMode}) with flag: ${flags.join(", ")}.`,
                link: "/dashboard/team-attendance",
                dedupeKey: `security-flag:${req.user.id}:${todayDate}:${Date.now()}`,
              });
            }
          }
        } catch (alertErr) {
          console.error("Post-checkin automated alert failed:", alertErr.message);
        }
      })();
    }

    return res.status(200).json({
      success: true,
      message: "Checked in successfully.",
      data: outcome,
    });
  } catch (error) {
    console.error("Attendance check-in error:", error);
    return res.status(500).json({ success: false, message: "Unable to check in." });
  }
}

function computeClosedSessionMinutes(checkInAt, checkOutAt, sessionType = "WORK") {
  const rounded = computeDurationMinutes(checkInAt, checkOutAt);
  if (rounded > 0) return rounded;
  if (sessionType === "BREAK" && checkInAt && checkOutAt) {
    const elapsedMs = new Date(checkOutAt).getTime() - new Date(checkInAt).getTime();
    if (elapsedMs >= 1000) return 1;
  }
  return 0;
}

async function startBreak(req, res) {
  try {
    const breakLabel = req.body?.breakLabel || "SHORT";
    const notes = req.body?.notes || null;
    const now = new Date();

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const workspaceSettings = await loadSettings(transaction);
      const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings, transaction);
      const todayDate = formatDateInTimezone(now, effectiveRules.timezone);

      await closeStaleOpenSessions(req.user, effectiveRules, todayDate, transaction);

      const openSession = await AttendanceSession.findOne({
        where: { userId: req.user.id, checkOutAt: null },
        order: [["checkInAt", "DESC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!openSession) return { error: "NOT_CHECKED_IN" };
      if (openSession.sessionType === "BREAK") return { error: "ALREADY_ON_BREAK" };

      await openSession.update(
        {
          checkOutAt: now,
          durationMinutes: computeClosedSessionMinutes(openSession.checkInAt, now, openSession.sessionType),
        },
        { transaction }
      );

      await AttendanceSession.create(
        {
          attendanceRecordId: openSession.attendanceRecordId,
          userId: req.user.id,
          sessionType: "BREAK",
          breakLabel,
          workMode: openSession.workMode || "WFO",
          checkInAt: now,
          checkOutAt: null,
          durationMinutes: 0,
          source: "MANUAL",
          notes,
        },
        { transaction }
      );

      const record = await AttendanceRecord.findByPk(openSession.attendanceRecordId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (record) await syncRecordSummary(record, effectiveRules, transaction);

      return fetchTodayState(req.user, transaction);
    });

    if (outcome?.error === "NOT_CHECKED_IN") {
      return res.status(409).json({ success: false, message: "Check in first before starting a break." });
    }
    if (outcome?.error === "ALREADY_ON_BREAK") {
      return res.status(409).json({ success: false, message: "You are already on a break." });
    }

    return res.status(200).json({
      success: true,
      message: "Break started.",
      data: outcome,
    });
  } catch (error) {
    console.error("Start break error:", error);
    return res.status(500).json({ success: false, message: "Unable to start break." });
  }
}

async function endBreak(req, res) {
  try {
    const now = new Date();
    const clientIp = extractClientIp(req);

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const workspaceSettings = await loadSettings(transaction);
      const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings, transaction);
      const todayDate = formatDateInTimezone(now, effectiveRules.timezone);

      await closeStaleOpenSessions(req.user, effectiveRules, todayDate, transaction);

      const openBreak = await AttendanceSession.findOne({
        where: { userId: req.user.id, sessionType: "BREAK", checkOutAt: null },
        order: [["checkInAt", "DESC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!openBreak) return { error: "NOT_ON_BREAK" };

      await openBreak.update(
        {
          checkOutAt: now,
          durationMinutes: computeClosedSessionMinutes(openBreak.checkInAt, now, "BREAK"),
        },
        { transaction }
      );

      await AttendanceSession.create(
        {
          attendanceRecordId: openBreak.attendanceRecordId,
          userId: req.user.id,
          sessionType: "WORK",
          workMode: openBreak.workMode || "WFO",
          checkInAt: now,
          checkOutAt: null,
          durationMinutes: 0,
          source: "MANUAL",
          checkInIp: clientIp,
        },
        { transaction }
      );

      const record = await AttendanceRecord.findByPk(openBreak.attendanceRecordId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (record) await syncRecordSummary(record, effectiveRules, transaction);

      return fetchTodayState(req.user, transaction);
    });

    if (outcome?.error === "NOT_ON_BREAK") {
      return res.status(409).json({ success: false, message: "You are not currently on a break." });
    }

    return res.status(200).json({
      success: true,
      message: "Break ended. Back to work!",
      data: outcome,
    });
  } catch (error) {
    console.error("End break error:", error);
    return res.status(500).json({ success: false, message: "Unable to resume work." });
  }
}

async function checkOut(req, res) {
  try {
    const notes = req.body?.notes || null;
    const eodSummary = req.body?.eodSummary ? String(req.body.eodSummary).trim() : null;
    const postEodToChat = Boolean(req.body?.postEodToChat && eodSummary);
    const latitude = req.body?.latitude ?? null;
    const longitude = req.body?.longitude ?? null;
    const now = new Date();

    let checkoutTimezone = DEFAULT_SETTINGS.timezone;

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const workspaceSettings = await loadSettings(transaction);
      const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings, transaction);
      checkoutTimezone = effectiveRules.timezone || DEFAULT_SETTINGS.timezone;
      const todayDate = formatDateInTimezone(now, effectiveRules.timezone);

      await closeStaleOpenSessions(req.user, effectiveRules, todayDate, transaction);

      const openSession = await AttendanceSession.findOne({
        where: { userId: req.user.id, checkOutAt: null },
        order: [["checkInAt", "DESC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!openSession) {
        return { error: "NOT_CHECKED_IN" };
      }

      const durationMinutes = computeClosedSessionMinutes(openSession.checkInAt, now, openSession.sessionType);
      await openSession.update(
        {
          checkOutAt: now,
          durationMinutes,
          ...(notes ? { notes } : {}),
        },
        { transaction }
      );

      const record = await AttendanceRecord.findByPk(openSession.attendanceRecordId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (record) {
        const recordUpdates = {};
        if (latitude !== null && longitude !== null) {
          recordUpdates.checkOutLat = latitude;
          recordUpdates.checkOutLng = longitude;
        }
        if (eodSummary) {
          recordUpdates.notes = record.notes ? `${record.notes}\nEOD: ${eodSummary}` : `EOD: ${eodSummary}`;
        }
        if (Object.keys(recordUpdates).length) {
          await record.update(recordUpdates, { transaction });
        }
        await syncRecordSummary(record, effectiveRules, transaction);
      }

      if (postEodToChat && db.ChatMessage) {
        const todayDate = formatDateInTimezone(now, effectiveRules.timezone);
        await db.ChatMessage.create(
          {
            userId: req.user.id,
            messageType: "text",
            message: `📋 EOD Summary (${todayDate}): ${eodSummary}`,
            mentions: [],
          },
          { transaction }
        );
      }

      return fetchTodayState(req.user, transaction);
    });

    if (outcome?.error === "NOT_CHECKED_IN") {
      return res.status(409).json({
        success: false,
        message: "No active check-in session found.",
      });
    }

    if (postEodToChat) {
      triggerRealtimePoll();
    }

    (async () => {
      const actorName = await resolveActorName(req.user);
      await postActivityToChat({
        userId: req.user.id,
        message: buildPunchOutChatMessage({
          name: actorName,
          at: now,
          timezone: checkoutTimezone,
        }),
      });
    })().catch(() => {});

    return res.status(200).json({
      success: true,
      message: "Checked out successfully.",
      data: outcome,
    });
  } catch (error) {
    console.error("Attendance check-out error:", error);
    return res.status(500).json({ success: false, message: "Unable to check out." });
  }
}

async function switchWorkMode(req, res) {
  try {
    const nextMode = req.body?.workMode;
    const notes = req.body?.notes || null;
    const locationLabel = req.body?.locationLabel || null;
    const latitude = req.body?.latitude ?? null;
    const longitude = req.body?.longitude ?? null;
    const gpsAccuracyMeters = req.body?.gpsAccuracyMeters ?? null;
    const wifiSsid = req.body?.wifiSsid || null;
    const clientIp = extractClientIp(req);
    const now = new Date();

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const workspaceSettings = await loadSettings(transaction);
      const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings, transaction);
      const todayDate = formatDateInTimezone(now, effectiveRules.timezone);

      await closeStaleOpenSessions(req.user, effectiveRules, todayDate, transaction);

      const openSession = await AttendanceSession.findOne({
        where: { userId: req.user.id, checkOutAt: null },
        order: [["checkInAt", "DESC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!openSession) {
        return { error: "NOT_CHECKED_IN" };
      }

      if (openSession.workMode === nextMode) {
        const state = await fetchTodayState(req.user, transaction);
        return { unchanged: true, state };
      }

      const modeCheck = await validateWorkModeChecks({
        workMode: nextMode,
        clientIp,
        wifiSsid,
        latitude,
        longitude,
        workspaceSettings,
        userDepartment: req.user.department,
        transaction,
      });
      if (modeCheck.blocked) return modeCheck.blocked;
      const { ipVerified, geoEval } = modeCheck;

      if (openSession.sessionType === "BREAK") {
        await openSession.update({ workMode: nextMode }, { transaction });
      } else {
        await openSession.update(
          {
            checkOutAt: now,
            durationMinutes: computeClosedSessionMinutes(openSession.checkInAt, now, "WORK"),
          },
          { transaction }
        );

        await AttendanceSession.create(
          {
            attendanceRecordId: openSession.attendanceRecordId,
            userId: req.user.id,
            sessionType: "WORK",
            workMode: nextMode,
            checkInAt: now,
            checkOutAt: null,
            durationMinutes: 0,
            source: "MANUAL",
            checkInIp: clientIp,
            locationLabel: locationLabel || geoEval.matchedSiteName || null,
            latitude,
            longitude,
            gpsAccuracyMeters,
            gpsDistanceMeters: geoEval.distanceMeters,
            geoVerified: geoEval.geoVerified,
            geoStatus: geoEval.geoStatus,
            matchedSiteName: geoEval.matchedSiteName,
            wifiSsid,
            ipVerified,
            notes,
          },
          { transaction }
        );
      }

      const record = await AttendanceRecord.findByPk(openSession.attendanceRecordId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (record) {
        await record.update(
          {
            workMode: nextMode,
            ...(locationLabel || geoEval.matchedSiteName
              ? { locationLabel: locationLabel || geoEval.matchedSiteName }
              : {}),
            ...(latitude !== null && longitude !== null
              ? {
                  gpsDistanceMeters: geoEval.distanceMeters,
                  geoVerified: geoEval.geoVerified,
                  geoStatus: geoEval.geoStatus,
                  matchedSiteName: geoEval.matchedSiteName,
                }
              : {}),
            ...(wifiSsid ? { wifiSsid } : {}),
          },
          { transaction }
        );
        await syncRecordSummary(record, effectiveRules, transaction);
      }

      const state = await fetchTodayState(req.user, transaction);
      return { unchanged: false, state };
    });

    if (outcome?.error === "NOT_CHECKED_IN") {
      return res.status(409).json({
        success: false,
        message: "You must be checked in to switch work mode.",
      });
    }
    if (outcome?.error === "IP_RESTRICTION_BLOCKED" || outcome?.error === "GEO_FENCE_BLOCKED") {
      return sendBlockedWorkModeResponse(res, outcome, "Mode switch");
    }

    const modeName = nextMode === "WFO" ? "Office (WFO)" : nextMode === "WFH" ? "Home (WFH)" : "Field";
    return res.status(200).json({
      success: true,
      message: outcome.unchanged
        ? `Already working in ${modeName} mode.`
        : `Switched to ${modeName} mode without checking out.`,
      data: outcome.state,
    });
  } catch (error) {
    console.error("Switch work mode error:", error);
    return res.status(500).json({ success: false, message: "Unable to switch work mode." });
  }
}

function reconcileRecordWithSessions(plain, effectiveRules, { now = new Date(), todayDate = null } = {}) {
  const sessions = Array.isArray(plain.sessions) ? plain.sessions : [];
  const workSessions = sessions.filter((s) => (s.sessionType || "WORK") === "WORK");
  const closedWork = workSessions.filter((s) => s.checkOutAt);
  const effectiveToday = todayDate || formatDateInTimezone(now, effectiveRules.timezone);
  const isToday = String(plain.attendanceDate) === effectiveToday;
  const hasOpenWorkToday = isToday && workSessions.some((s) => !s.checkOutAt);
  if (!closedWork.length && !hasOpenWorkToday) return plain;

  const mergedMinutes = computeMergedWorkMinutes(
    hasOpenWorkToday ? workSessions : closedWork,
    hasOpenWorkToday ? now : null
  );
  const hasOpen = sessions.some((s) => !s.checkOutAt);
  const { overtimeMinutes, deficitMinutes } = computeOvertimeAndDeficit(
    mergedMinutes,
    effectiveRules.dailyHoursCap
  );
  const coverEval = evaluateLateCover({
    firstCheckInAt: plain.firstCheckInAt || workSessions[0]?.checkInAt || null,
    workMinutes: mergedMinutes,
    settings: effectiveRules,
    now,
    hasOpenSession: hasOpen,
  });
  const workModesSummary = summarizeWorkModes(
    workSessions,
    plain.workMode || "WFO"
  );

  let nextStatus = plain.status;
  if (nextStatus === "PRESENT" || nextStatus === "LATE") {
    if (!isLateCheckIn(plain.firstCheckInAt || workSessions[0]?.checkInAt, effectiveRules)) {
      nextStatus = "PRESENT";
    } else if (coverEval.coverStatus === "COVERED" || coverEval.coverStatus === "PARTIAL") {
      nextStatus = "PRESENT";
    } else {
      nextStatus = "LATE";
    }
  }

  return {
    ...plain,
    totalMinutes: mergedMinutes,
    overtimeMinutes,
    deficitMinutes: hasOpen ? 0 : deficitMinutes,
    lateByMinutes: coverEval.lateByMinutes,
    lateCoveredMinutes: coverEval.lateCoveredMinutes,
    coverStatus: coverEval.coverStatus,
    workModesSummary,
    status: nextStatus,
  };
}

async function getCalendar(req, res) {
  try {
    const workspaceSettings = await loadSettings();
    const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings);
    const defaultMonth = formatDateInTimezone(new Date(), effectiveRules.timezone).slice(0, 7);
    const month = req.validatedQuery?.month || defaultMonth;
    const target = await resolveScopedTargetUser(req.user, req.validatedQuery?.userId);
    if (!target.allowed) {
      return res.status(403).json({ success: false, message: "You do not have permission to view this calendar." });
    }

    const { startDate, endDate } = monthRange(month);
    const todayDate = formatDateInTimezone(new Date(), effectiveRules.timezone);
    const [records, holidayBundle, memberBirthdays, workByDate] = await Promise.all([
      AttendanceRecord.findAll({
        where: {
          userId: target.userId,
          attendanceDate: { [Op.between]: [startDate, endDate] },
        },
        include: [
          {
            model: AttendanceSession,
            as: "sessions",
            separate: true,
            order: [["checkInAt", "ASC"]],
          },
        ],
        order: [["attendanceDate", "ASC"]],
      }),
      loadHolidaySetForRange(startDate, endDate),
      loadTeamBirthdays(),
      getMonthlyWorkLogForCalendar({
        userId: target.userId,
        startDate,
        endDate,
        timezone: effectiveRules.timezone,
        todayDate,
      }).catch(() => ({})),
    ]);

    const mergedHolidays = [...holidayBundle.holidays];
    if (effectiveRules.secondFourthSaturdayOff !== false) {
      const existingDates = new Set(mergedHolidays.map((h) => String(h.holidayDate)));
      for (const sat of getSecondAndFourthSaturdays(month)) {
        if (!existingDates.has(sat.holidayDate)) mergedHolidays.push(sat);
      }
      mergedHolidays.sort((a, b) => String(a.holidayDate).localeCompare(String(b.holidayDate)));
    }

    const birthdays = buildBirthdayOccurrencesForMonth(month, memberBirthdays, target.userId);

    return res.status(200).json({
      success: true,
      data: {
        month,
        todayDate,
        timezone: effectiveRules.timezone,
        dailyHoursCap: Number(effectiveRules.dailyHoursCap),
        workingDays: effectiveRules.workingDays || "1,2,3,4,5,6",
        secondFourthSaturdayOff: effectiveRules.secondFourthSaturdayOff !== false,
        birthdayHolidayEnabled: effectiveRules.birthdayHolidayEnabled !== false,
        holidays: mergedHolidays,
        birthdays,
        workByDate,
        records: records.map((record) => {
          const reconciled = reconcileRecordWithSessions(record.get({ plain: true }), effectiveRules, { todayDate });
          return {
            ...reconciled,
            cappedMinutes: capDailyMinutes(reconciled.totalMinutes, effectiveRules.dailyHoursCap),
          };
        }),
      },
    });
  } catch (error) {
    console.error("Get attendance calendar error:", error);
    return res.status(500).json({ success: false, message: "Unable to load attendance calendar." });
  }
}

async function getRecords(req, res) {
  try {
    const workspaceSettings = await loadSettings();
    const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings);
    const { month, search, status, workMode, userId } = req.validatedQuery || {};
    const target = await resolveScopedTargetUser(req.user, userId);
    if (!target.allowed) {
      return res.status(403).json({ success: false, message: "You do not have permission to view these records." });
    }

    const where = { userId: target.userId };
    if (month) {
      const { startDate, endDate } = monthRange(month);
      where.attendanceDate = { [Op.between]: [startDate, endDate] };
    }
    if (status && status !== "ALL") {
      where.status = status;
    }
    if (workMode && workMode !== "ALL") {
      where.workMode = workMode;
    }
    if (search) {
      where.attendanceDate = { [Op.like]: `%${search}%` };
    }

    const records = await AttendanceRecord.findAll({
      where,
      include: [
        {
          model: AttendanceSession,
          as: "sessions",
          separate: true,
          order: [["checkInAt", "ASC"]],
        },
      ],
      order: [["attendanceDate", "DESC"]],
      limit: 120,
    });

    const now = new Date();
    return res.status(200).json({
      success: true,
      data: {
        timezone: effectiveRules.timezone,
        dailyHoursCap: Number(effectiveRules.dailyHoursCap),
        records: records.map((record) => {
          const plain = reconcileRecordWithSessions(record.get({ plain: true }), effectiveRules, { now });
          const sessions = Array.isArray(plain.sessions) ? plain.sessions : [];
          const breakSessions = sessions.filter((s) => s.sessionType === "BREAK");
          const openWorkMinutes = sessions.reduce(
            (sum, s) =>
              sum + ((s.sessionType || "WORK") === "WORK" && !s.checkOutAt ? computeDurationMinutes(s.checkInAt, now) : 0),
            0
          );
          const openBreakMinutes = breakSessions.reduce(
            (sum, s) => sum + (!s.checkOutAt ? computeDurationMinutes(s.checkInAt, now) : 0),
            0
          );
          const closedBreakMinutes = breakSessions.reduce(
            (sum, s) => sum + (s.checkOutAt ? Number(s.durationMinutes || 0) : 0),
            0
          );
          const savedBreakMinutes = Math.max(Number(plain.breakMinutes || 0), closedBreakMinutes);
          const liveBreakMinutes = savedBreakMinutes + openBreakMinutes;
          const liveTotalMinutes = Number(plain.totalMinutes || 0) + openWorkMinutes;
          return {
            ...plain,
            breakMinutes: savedBreakMinutes,
            liveBreakMinutes,
            liveTotalMinutes,
            breakCount: breakSessions.length,
            cappedMinutes: capDailyMinutes(liveTotalMinutes, effectiveRules.dailyHoursCap),
          };
        }),
      },
    });
  } catch (error) {
    console.error("Get attendance records error:", error);
    return res.status(500).json({ success: false, message: "Unable to load attendance records." });
  }
}

async function exportRecordsCsv(req, res) {
  try {
    const workspaceSettings = await loadSettings();
    const { effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings);
    const { month, status, workMode, userId } = req.validatedQuery || {};
    const target = await resolveScopedTargetUser(req.user, userId);
    if (!target.allowed) {
      return res.status(403).json({ success: false, message: "You do not have permission to export these records." });
    }

    const where = { userId: target.userId };
    if (month) {
      const { startDate, endDate } = monthRange(month);
      where.attendanceDate = { [Op.between]: [startDate, endDate] };
    }
    if (status && status !== "ALL") where.status = status;
    if (workMode && workMode !== "ALL") where.workMode = workMode;

    const records = await AttendanceRecord.findAll({
      where,
      order: [["attendanceDate", "DESC"]],
    });

    const header = [
      "Date",
      "Day",
      "Status",
      "Cover Status",
      "Work Mode",
      "Modes",
      "Check In",
      "Check Out",
      "Net Work (min)",
      "Break (min)",
      "Late By (min)",
      "Covered (min)",
      "Short / Deficit (min)",
      "Overtime (min)",
      "Early Out",
      "Capped Hours",
      "Notes",
    ];
    const lines = [header.map(escapeCsvCell).join(",")];
    for (const record of records) {
      const dayLabel = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(
        new Date(`${record.attendanceDate}T00:00:00Z`)
      );
      const checkInStr = record.firstCheckInAt
        ? formatTimeInTimezone(record.firstCheckInAt, effectiveRules.timezone)
        : "";
      const checkOutStr = record.lastCheckOutAt
        ? formatTimeInTimezone(record.lastCheckOutAt, effectiveRules.timezone)
        : "";
      const capped = capDailyMinutes(record.totalMinutes, effectiveRules.dailyHoursCap);
      lines.push(
        [
          record.attendanceDate,
          dayLabel,
          record.status,
          record.coverStatus || "NONE",
          record.workMode || "WFO",
          record.workModesSummary || record.workMode || "WFO",
          checkInStr,
          checkOutStr,
          record.totalMinutes,
          record.breakMinutes || 0,
          record.lateByMinutes || 0,
          record.lateCoveredMinutes || 0,
          record.deficitMinutes || 0,
          record.overtimeMinutes || 0,
          record.isEarlyOut ? "Yes" : "No",
          (capped / 60).toFixed(2),
          record.notes || "",
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="attendance-${month || "records"}.csv"`);
    return res.status(200).send(lines.join("\r\n"));
  } catch (error) {
    console.error("Export attendance CSV error:", error);
    return res.status(500).json({ success: false, message: "Unable to export attendance CSV." });
  }
}

async function fetchUserProductivity(userId, startDate, endDate) {
  const startDt = new Date(`${startDate}T00:00:00Z`);
  const endDt = new Date(`${endDate}T23:59:59Z`);

  const [tasksCompleted, ticketsResolved, meetingsAttended] = await Promise.all([
    Task.count({
      where: {
        assignedTo: userId,
        status: { [Op.in]: ["Completed", "DONE"] },
        [Op.or]: [
          { completedAt: { [Op.between]: [startDate, endDate] } },
          { completedAt: null, updatedAt: { [Op.between]: [startDt, endDt] } },
        ],
      },
    }),
    Ticket.count({
      where: {
        status: { [Op.in]: ["Resolved", "Closed", "DONE"] },
        [Op.and]: [
          { [Op.or]: [{ resolvedBy: userId }, { assignedTo: userId }] },
          {
            [Op.or]: [
              { resolvedAt: { [Op.between]: [startDt, endDt] } },
              { resolvedAt: null, updatedAt: { [Op.between]: [startDt, endDt] } },
            ],
          },
        ],
      },
    }),
    MeetingAttendance.count({
      where: {
        userId,
        joinedAt: { [Op.between]: [startDt, endDt] },
      },
      distinct: true,
      col: "meeting_id",
    }),
  ]);

  return { tasksCompleted, ticketsResolved, meetingsAttended };
}

async function getStats(req, res) {
  try {
    const workspaceSettings = await loadSettings();
    const target = await resolveScopedTargetUser(req.user, req.validatedQuery?.userId);
    if (!target.allowed) {
      return res.status(403).json({ success: false, message: "You do not have permission to view these stats." });
    }

    const { pref, effectiveRules } = await loadEffectiveRulesForUser(target.userId, workspaceSettings);
    const todayDate = formatDateInTimezone(new Date(), effectiveRules.timezone);
    const month = req.validatedQuery?.month || todayDate.slice(0, 7);

    const { startDate, endDate } = monthRange(month);
    const [records, pendingRequestsCount, holidayBundle, productivity] = await Promise.all([
      AttendanceRecord.findAll({
        where: {
          userId: target.userId,
          attendanceDate: { [Op.between]: [startDate, endDate] },
        },
        raw: true,
      }),
      AttendanceRequest.count({
        where: { userId: target.userId, status: "PENDING" },
      }),
      loadHolidaySetForRange(startDate, endDate),
      fetchUserProductivity(target.userId, startDate, endDate),
    ]);

    const holidayDates = new Set(holidayBundle.requiredHolidaySet);
    if (effectiveRules.birthdayHolidayEnabled !== false && pref.dateOfBirth) {
      const selfBirthdays = buildBirthdayOccurrencesForMonth(
        month,
        [{ userId: target.userId, name: "Self", dateOfBirth: pref.dateOfBirth }],
        target.userId
      );
      for (const b of selfBirthdays) holidayDates.add(b.dateStr);
    }

    const stats = computeAttendanceStats({
      records,
      monthStr: month,
      settings: effectiveRules,
      todayDateStr: todayDate,
      pendingRequestsCount,
      holidayDates: Array.from(holidayDates),
    });

    return res.status(200).json({
      success: true,
      data: {
        ...stats,
        productivity,
      },
    });
  } catch (error) {
    console.error("Get attendance stats error:", error);
    return res.status(500).json({ success: false, message: "Unable to load attendance statistics." });
  }
}

async function manualUpdateRecord(req, res) {
  try {
    const { userId, attendanceDate, status, workMode, notes } = req.body;
    const targetUserId = userId || req.user.id;
    const targetUser = await User.findByPk(targetUserId, { attributes: ["id", "name"] });
    if (!targetUser) {
      return res.status(404).json({ success: false, message: "Target user not found." });
    }

    const record = await db.sequelize.transaction(async (transaction) => {
      const existing = await AttendanceRecord.findOne({
        where: { userId: targetUserId, attendanceDate },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (existing) {
        await existing.update(
          {
            status,
            ...(workMode ? { workMode } : {}),
            notes: notes !== undefined ? notes : existing.notes,
            updatedById: req.user.id,
          },
          { transaction }
        );
        return existing;
      }

      return AttendanceRecord.create(
        {
          userId: targetUserId,
          attendanceDate,
          status,
          workMode: workMode || "WFO",
          notes: notes || null,
          totalMinutes: 0,
          updatedById: req.user.id,
        },
        { transaction }
      );
    });

    return res.status(200).json({
      success: true,
      message: "Attendance record updated.",
      data: { record },
    });
  } catch (error) {
    console.error("Manual attendance update error:", error);
    return res.status(500).json({ success: false, message: "Unable to update attendance record." });
  }
}

async function listCorrectionRequests(req, res) {
  try {
    const { status, scope } = req.validatedQuery || {};
    const isTeamScope = scope === "team";

    if (isTeamScope && !can(req.user, "attendance:approve") && !can(req.user, "attendance:view:team")) {
      return res.status(403).json({ success: false, message: "You do not have permission to view team requests." });
    }

    const where = {};
    if (status && status !== "ALL") where.status = status;

    if (isTeamScope) {
      const visible = await visibleUserIds(User, req.user, { includeSelf: false });
      if (!visible.length && !isManager(req.user)) {
        return res.status(200).json({ success: true, data: { requests: [] } });
      }
      where.userId = !isManager(req.user) ? { [Op.in]: visible } : { [Op.ne]: req.user.id };
    } else {
      where.userId = req.user.id;
    }

    const requests = await AttendanceRequest.findAll({
      where,
      include: [
        { model: User, as: "user", attributes: ["id", "name", "email", "department", "position", "employeeId"] },
        { model: User, as: "reviewer", attributes: ["id", "name", "position"] },
        { model: AttendanceSession, as: "session", attributes: ["id", "sessionType", "checkInAt", "checkOutAt", "durationMinutes", "source"] },
      ],
      order: [["createdAt", "DESC"]],
      limit: 100,
    });

    return res.status(200).json({ success: true, data: { requests } });
  } catch (error) {
    console.error("List attendance requests error:", error);
    return res.status(500).json({ success: false, message: "Unable to load attendance correction requests." });
  }
}

async function createCorrectionRequest(req, res) {
  try {
    const {
      attendanceDate,
      correctionType,
      sessionId,
      requestedCheckIn,
      requestedCheckOut,
      reason,
    } = req.body;

    if (correctionType === "CORRECT_SESSION" && sessionId) {
      const targetSession = await AttendanceSession.findOne({
        where: { id: sessionId, userId: req.user.id },
      });
      if (!targetSession) {
        return res.status(404).json({ success: false, message: "Selected work session was not found." });
      }
    }

    const created = await db.sequelize.transaction(async (transaction) => {
      const request = await AttendanceRequest.create(
        {
          userId: req.user.id,
          attendanceDate,
          sessionId: sessionId || null,
          correctionType,
          requestedCheckIn: requestedCheckIn || null,
          requestedCheckOut: requestedCheckOut || null,
          reason,
        },
        { transaction }
      );

      const recipients = await resolveApprovalRecipients(req.user, User, transaction);
      if (recipients.length) {
        await Notification.bulkCreate(
          recipients.map((recipient) => ({
            userId: recipient.id,
            type: "attendance_request",
            title: "Attendance correction request",
            message: `${req.user.name} requested an attendance correction for ${attendanceDate}.`,
            link: "/dashboard/team-attendance",
            dedupeKey: `attendance-request:${request.id}:${recipient.id}`,
          })),
          { transaction, ignoreDuplicates: true }
        );
      }

      return request;
    });

    return res.status(201).json({
      success: true,
      message: "Attendance correction request submitted.",
      data: { request: created },
    });
  } catch (error) {
    console.error("Create attendance correction request error:", error);
    return res.status(500).json({ success: false, message: "Unable to submit attendance request." });
  }
}

async function reviewCorrectionRequest(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const { decision, reviewNote } = req.body;

    const outcome = await db.sequelize.transaction(async (transaction) => {
      const request = await AttendanceRequest.findByPk(id, {
        include: [{ model: User, as: "user", attributes: ["id", "name", "department", "position", "reportsToId"] }],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!request) return { error: "NOT_FOUND" };
      if (request.status !== "PENDING") return { error: "ALREADY_REVIEWED" };

      const isSelf = Number(request.userId) === Number(req.user.id);
      if (isSelf && !(isManager(req.user) && !req.user.reportsToId)) {
        return { error: "SELF_APPROVAL_FORBIDDEN" };
      }

      if (!isManager(req.user)) {
        const visible = await visibleUserIds(User, req.user, { includeSelf: false });
        if (!visible.includes(Number(request.userId))) {
          return { error: "FORBIDDEN" };
        }
      }

      const workspaceSettings = await loadSettings(transaction);
      const { effectiveRules } = await loadEffectiveRulesForUser(
        request.user || request.userId,
        workspaceSettings,
        transaction
      );

      if (decision === "APPROVED") {
        let record = await AttendanceRecord.findOne({
          where: { userId: request.userId, attendanceDate: request.attendanceDate },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!record) {
          record = await AttendanceRecord.create(
            {
              userId: request.userId,
              attendanceDate: request.attendanceDate,
              status: "PRESENT",
              totalMinutes: 0,
              updatedById: req.user.id,
            },
            { transaction }
          );
        }

        const tz = effectiveRules.timezone || DEFAULT_SETTINGS.timezone;
        const parsedIn = request.requestedCheckIn
          ? parseLocalTimeToUtc(request.attendanceDate, request.requestedCheckIn, tz)
          : null;
        const parsedOut = request.requestedCheckOut
          ? parseLocalTimeToUtc(request.attendanceDate, request.requestedCheckOut, tz)
          : null;

        let targetSession = request.sessionId
          ? await AttendanceSession.findOne({
              where: { id: request.sessionId, userId: request.userId },
              transaction,
              lock: transaction.LOCK.UPDATE,
            })
          : null;

        if (!targetSession && request.correctionType !== "MISSED_CHECK_IN") {
          targetSession = await AttendanceSession.findOne({
            where: { attendanceRecordId: record.id, userId: request.userId, sessionType: "WORK" },
            order: [["checkInAt", "DESC"]],
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
        }

        if (!targetSession && request.correctionType === "MISSED_CHECK_IN" && parsedIn) {
          const existingWorkSessions = await AttendanceSession.findAll({
            where: { attendanceRecordId: record.id, userId: request.userId, sessionType: "WORK" },
            order: [["checkInAt", "ASC"]],
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
          const reqStartMs = parsedIn.getTime();
          const reqEndMs = parsedOut ? parsedOut.getTime() : reqStartMs;
          targetSession = existingWorkSessions.find((s) => {
            const sStart = new Date(s.checkInAt).getTime();
            const sEnd = s.checkOutAt ? new Date(s.checkOutAt).getTime() : sStart;
            return Math.abs(sStart - reqStartMs) <= 5 * 60000 || (reqStartMs <= sEnd && reqEndMs >= sStart);
          }) || null;
        }

        if (!targetSession) {
          if (!parsedIn) return { error: "MISSING_CHECK_IN_TIME" };
          if (parsedOut && parsedOut < parsedIn) return { error: "INVALID_TIME_RANGE" };
          await AttendanceSession.create(
            {
              attendanceRecordId: record.id,
              userId: request.userId,
              sessionType: "WORK",
              workMode: record.workMode || "WFO",
              checkInAt: parsedIn,
              checkOutAt: parsedOut,
              durationMinutes: parsedOut ? computeDurationMinutes(parsedIn, parsedOut) : 0,
              source: "CORRECTION",
              notes: request.reason,
            },
            { transaction }
          );
        } else {
          const nextIn = parsedIn || targetSession.checkInAt;
          const nextOut = parsedOut !== null ? parsedOut : targetSession.checkOutAt;
          if (nextOut && new Date(nextOut) < new Date(nextIn)) {
            return { error: "INVALID_TIME_RANGE" };
          }
          await targetSession.update(
            {
              checkInAt: nextIn,
              checkOutAt: nextOut,
              durationMinutes: nextOut ? computeDurationMinutes(nextIn, nextOut) : 0,
              source: "CORRECTION",
              notes: request.reason,
            },
            { transaction }
          );
        }

        await record.update({ updatedById: req.user.id }, { transaction });
        await syncRecordSummary(record, effectiveRules, transaction);
      }

      await request.update(
        {
          status: decision,
          reviewedById: req.user.id,
          reviewNote: reviewNote || null,
          reviewedAt: new Date(),
        },
        { transaction }
      );

      await Notification.create(
        {
          userId: request.userId,
          type: "attendance_reviewed",
          title: `Attendance correction ${decision.toLowerCase()}`,
          message: `Your attendance correction for ${request.attendanceDate} was ${decision.toLowerCase()} by ${req.user.name}.`,
          link: "/dashboard/attendance",
          dedupeKey: `attendance-reviewed:${request.id}:${request.userId}`,
        },
        { transaction }
      );

      return { request };
    });

    if (outcome?.error === "NOT_FOUND") return res.status(404).json({ success: false, message: "Correction request not found." });
    if (outcome?.error === "ALREADY_REVIEWED") return res.status(409).json({ success: false, message: "This request has already been reviewed." });
    if (outcome?.error === "SELF_APPROVAL_FORBIDDEN" || outcome?.error === "FORBIDDEN") {
      return res.status(403).json({ success: false, message: "You do not have permission to review this request." });
    }
    if (outcome?.error === "MISSING_CHECK_IN_TIME") {
      return res.status(400).json({ success: false, message: "No existing session found; a check-in time is required." });
    }
    if (outcome?.error === "INVALID_TIME_RANGE") {
      return res.status(400).json({ success: false, message: "Check-out time cannot be earlier than check-in time." });
    }

    return res.status(200).json({
      success: true,
      message: `Correction request ${decision.toLowerCase()}.`,
      data: outcome,
    });
  } catch (error) {
    console.error("Review attendance request error:", error);
    return res.status(500).json({ success: false, message: "Unable to review attendance request." });
  }
}

async function getSettingsAndPreference(req, res) {
  try {
    const workspaceSettings = await loadSettings();
    const { pref, effectiveRules } = await loadEffectiveRulesForUser(req.user, workspaceSettings);
    return res.status(200).json({
      success: true,
      data: {
        settings: workspaceSettings,
        effectiveRules,
        autoCheckIn: Boolean(pref.autoCheckIn),
        preferredWorkMode: pref.preferredWorkMode || "WFO",
        shiftId: pref.shiftId || null,
        dateOfBirth: pref.dateOfBirth || null,
        whatsappNumber: pref.whatsappNumber || null,
        notifyInApp: pref.notifyInApp !== false,
        notifyEmail: pref.notifyEmail !== false,
        notifyWhatsapp: Boolean(pref.notifyWhatsapp),
        faceEnrolled: Boolean(pref.faceProfilePhoto),
        faceProfilePhoto: pref.faceProfilePhoto || null,
      },
    });
  } catch (error) {
    console.error("Get attendance settings error:", error);
    return res.status(500).json({ success: false, message: "Unable to load attendance settings." });
  }
}

async function updatePreference(req, res) {
  try {
    const existing = await loadPreferenceRecord(req.user.id);
    const hasFaceUpdate = req.body.faceProfilePhoto !== undefined;
    const next = {
      userId: req.user.id,
      autoCheckIn: req.body.autoCheckIn !== undefined ? Boolean(req.body.autoCheckIn) : Boolean(existing.autoCheckIn),
      preferredWorkMode: req.body.preferredWorkMode || existing.preferredWorkMode || "WFO",
      shiftId: req.body.shiftId !== undefined ? req.body.shiftId : existing.shiftId || null,
      dateOfBirth: req.body.dateOfBirth !== undefined ? req.body.dateOfBirth : existing.dateOfBirth || null,
      whatsappNumber: req.body.whatsappNumber !== undefined ? req.body.whatsappNumber : existing.whatsappNumber || null,
      notifyInApp: req.body.notifyInApp !== undefined ? Boolean(req.body.notifyInApp) : existing.notifyInApp !== false,
      notifyEmail: req.body.notifyEmail !== undefined ? Boolean(req.body.notifyEmail) : existing.notifyEmail !== false,
      notifyWhatsapp: req.body.notifyWhatsapp !== undefined ? Boolean(req.body.notifyWhatsapp) : Boolean(existing.notifyWhatsapp),
      faceProfilePhoto: hasFaceUpdate ? req.body.faceProfilePhoto : existing.faceProfilePhoto || null,
      faceEnrolledAt: hasFaceUpdate ? (req.body.faceProfilePhoto ? new Date() : null) : existing.faceEnrolledAt || null,
    };
    await AttendancePreference.upsert(next);
    if (req.body.dateOfBirth) {
      postDailyCelebrationsToChat().catch((err) => console.error("Celebration post failed:", err.message));
    }
    return res.status(200).json({
      success: true,
      message: "Attendance preference saved.",
      data: next,
    });
  } catch (error) {
    console.error("Update attendance preference error:", error);
    return res.status(500).json({ success: false, message: "Unable to update attendance preference." });
  }
}

async function updateSettings(req, res) {
  try {
    const payload = req.body;
    const settings = await db.sequelize.transaction(async (transaction) => {
      let row = await AttendanceSetting.findOne({ order: [["id", "ASC"]], transaction });
      if (!row) {
        row = await AttendanceSetting.create({ ...payload, updatedById: req.user.id }, { transaction });
      } else {
        await row.update({ ...payload, updatedById: req.user.id }, { transaction });
      }
      return row;
    });

    return res.status(200).json({
      success: true,
      message: "Office attendance rules updated.",
      data: { settings },
    });
  } catch (error) {
    console.error("Update attendance settings error:", error);
    return res.status(500).json({ success: false, message: "Unable to update attendance settings." });
  }
}

async function listHolidays(req, res) {
  try {
    const holidays = await AttendanceHoliday.findAll({ order: [["holidayDate", "ASC"]] });
    return res.status(200).json({ success: true, data: { holidays } });
  } catch (error) {
    console.error("List holidays error:", error);
    return res.status(500).json({ success: false, message: "Unable to load holidays." });
  }
}

async function createHoliday(req, res) {
  try {
    const { holidayDate, name, holidayType, isOptional } = req.body;
    const existing = await AttendanceHoliday.findOne({ where: { holidayDate } });
    if (existing) {
      return res.status(409).json({ success: false, message: "A holiday is already configured for this date." });
    }
    const holiday = await AttendanceHoliday.create({
      holidayDate,
      name,
      holidayType,
      isOptional,
      createdById: req.user.id,
    });
    return res.status(201).json({ success: true, message: "Holiday added.", data: { holiday } });
  } catch (error) {
    console.error("Create holiday error:", error);
    return res.status(500).json({ success: false, message: "Unable to add holiday." });
  }
}

async function deleteHoliday(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const deleted = await AttendanceHoliday.destroy({ where: { id } });
    if (!deleted) return res.status(404).json({ success: false, message: "Holiday not found." });
    return res.status(200).json({ success: true, message: "Holiday removed." });
  } catch (error) {
    console.error("Delete holiday error:", error);
    return res.status(500).json({ success: false, message: "Unable to remove holiday." });
  }
}

async function listShifts(req, res) {
  try {
    const shifts = await AttendanceShift.findAll({ order: [["isDefault", "DESC"], ["name", "ASC"]] });
    return res.status(200).json({ success: true, data: { shifts } });
  } catch (error) {
    console.error("List shifts error:", error);
    return res.status(500).json({ success: false, message: "Unable to load shifts." });
  }
}

async function createShift(req, res) {
  try {
    const {
      name,
      department,
      startTime,
      endTime,
      lateGraceMinutes,
      dailyHoursCap,
      isDefault,
      shiftType,
      isNightShift,
      isHazardous,
      nightAllowancePerDay,
      fieldAllowancePerDay,
      hazardousAllowancePerDay,
      overtimeMultiplier,
      minHoursForAllowance,
    } = req.body;
    const shift = await db.sequelize.transaction(async (transaction) => {
      if (isDefault) {
        await AttendanceShift.update({ isDefault: false }, { where: { department: department || null }, transaction });
      }
      return AttendanceShift.create(
        {
          name,
          department: department || null,
          startTime,
          endTime,
          lateGraceMinutes,
          dailyHoursCap,
          isDefault: Boolean(isDefault),
          shiftType: shiftType || (isNightShift ? "NIGHT" : isHazardous ? "HAZARDOUS" : "DAY"),
          isNightShift: Boolean(isNightShift || shiftType === "NIGHT"),
          isHazardous: Boolean(isHazardous || shiftType === "HAZARDOUS"),
          nightAllowancePerDay: Number(nightAllowancePerDay || 0),
          fieldAllowancePerDay: Number(fieldAllowancePerDay || 0),
          hazardousAllowancePerDay: Number(hazardousAllowancePerDay || 0),
          overtimeMultiplier: Number(overtimeMultiplier || 1.5),
          minHoursForAllowance: Number(minHoursForAllowance ?? 4),
          createdById: req.user.id,
        },
        { transaction }
      );
    });
    return res.status(201).json({ success: true, message: "Shift created.", data: { shift } });
  } catch (error) {
    console.error("Create shift error:", error);
    return res.status(500).json({ success: false, message: "Unable to create shift." });
  }
}

async function deleteShift(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const deleted = await AttendanceShift.destroy({ where: { id } });
    if (!deleted) return res.status(404).json({ success: false, message: "Shift not found." });
    return res.status(200).json({ success: true, message: "Shift deleted." });
  } catch (error) {
    console.error("Delete shift error:", error);
    return res.status(500).json({ success: false, message: "Unable to delete shift." });
  }
}

async function assignUserShift(req, res) {
  try {
    const { userId, shiftId } = req.body;
    const user = await User.findByPk(userId, { attributes: ["id", "name", "email", "department", "position"] });
    if (!user) return res.status(404).json({ success: false, message: "Member not found." });
    let shift = null;
    if (shiftId) {
      shift = await AttendanceShift.findByPk(shiftId);
      if (!shift) return res.status(404).json({ success: false, message: "Shift not found." });
    }
    const existing = await loadPreferenceRecord(userId);
    await AttendancePreference.upsert({
      userId,
      autoCheckIn: Boolean(existing.autoCheckIn),
      preferredWorkMode: existing.preferredWorkMode || "WFO",
      shiftId: shiftId || null,
      dateOfBirth: existing.dateOfBirth || null,
      whatsappNumber: existing.whatsappNumber || null,
      notifyInApp: existing.notifyInApp !== false,
      notifyEmail: existing.notifyEmail !== false,
      notifyWhatsapp: Boolean(existing.notifyWhatsapp),
    });

    const settings = await loadSettings();
    const shiftLabel = shift ? `${shift.name} (${shift.startTime}–${shift.endTime})` : "Default Office Shift";
    dispatchMultiChannelAlert({
      user: user.get({ plain: true }),
      pref: existing,
      settings,
      eventType: "shift_changed",
      title: "Shift Schedule Updated",
      message: `Your shift assignment has been updated to ${shiftLabel} by ${req.user.name}.`,
      link: "/dashboard/attendance",
      dedupeKey: `shift-change:${userId}:${shiftId || "default"}:${Date.now()}`,
    }).catch((err) => console.error("Shift change alert failed:", err.message));

    return res.status(200).json({ success: true, message: "Shift assignment updated." });
  } catch (error) {
    console.error("Assign shift error:", error);
    return res.status(500).json({ success: false, message: "Unable to assign shift." });
  }
}

async function getTeamOverview(req, res) {
  try {
    const settings = await loadSettings();
    const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
    const todayDate = formatDateInTimezone(new Date(), tz);
    const selectedDate = req.validatedQuery?.date || todayDate;
    const month = req.validatedQuery?.month || selectedDate.slice(0, 7);
    const { startDate, endDate } = monthRange(month);

    const visibleIds = await visibleUserIds(User, req.user, { includeSelf: true });
    const members = await User.findAll({
      where: {
        id: { [Op.in]: visibleIds },
        status: "ACTIVE",
        isActive: true,
      },
      attributes: ["id", "name", "email", "department", "position", "employeeId"],
      order: [["name", "ASC"]],
      raw: true,
    });

    const memberIds = members.map((member) => member.id);
    const startDt = new Date(`${startDate}T00:00:00Z`);
    const endDt = new Date(`${endDate}T23:59:59Z`);

    const [
      dayRecords,
      monthRecords,
      openSessions,
      preferences,
      shifts,
      completedTasks,
      resolvedTickets,
      meetingRows,
      holidayBundle,
    ] = memberIds.length
      ? await Promise.all([
          AttendanceRecord.findAll({
            where: { userId: { [Op.in]: memberIds }, attendanceDate: selectedDate },
            raw: true,
          }),
          AttendanceRecord.findAll({
            where: {
              userId: { [Op.in]: memberIds },
              attendanceDate: { [Op.between]: [startDate, endDate] },
            },
            raw: true,
          }),
          AttendanceSession.findAll({
            where: { userId: { [Op.in]: memberIds }, checkOutAt: null },
            attributes: [
              "id",
              "userId",
              "sessionType",
              "breakLabel",
              "workMode",
              "checkInAt",
              "hasSelfie",
              "faceVerificationStatus",
              "geoVerified",
              "geoStatus",
              "matchedSiteName",
              "gpsDistanceMeters",
            ],
            raw: true,
          }),
          AttendancePreference.findAll({
            where: { userId: { [Op.in]: memberIds } },
            raw: true,
          }),
          AttendanceShift.findAll({ raw: true }),
          Task.findAll({
            where: {
              assignedTo: { [Op.in]: memberIds },
              status: { [Op.in]: ["Completed", "DONE"] },
              [Op.or]: [
                { completedAt: { [Op.between]: [startDate, endDate] } },
                { completedAt: null, updatedAt: { [Op.between]: [startDt, endDt] } },
              ],
            },
            attributes: ["assignedTo"],
            raw: true,
          }),
          Ticket.findAll({
            where: {
              status: { [Op.in]: ["Resolved", "Closed", "DONE"] },
              [Op.and]: [
                { [Op.or]: [{ resolvedBy: { [Op.in]: memberIds } }, { assignedTo: { [Op.in]: memberIds } }] },
                {
                  [Op.or]: [
                    { resolvedAt: { [Op.between]: [startDt, endDt] } },
                    { resolvedAt: null, updatedAt: { [Op.between]: [startDt, endDt] } },
                  ],
                },
              ],
            },
            attributes: ["resolvedBy", "assignedTo"],
            raw: true,
          }),
          MeetingAttendance.findAll({
            where: {
              userId: { [Op.in]: memberIds },
              joinedAt: { [Op.between]: [startDt, endDt] },
            },
            attributes: ["userId", "meetingId"],
            raw: true,
          }),
          loadHolidaySetForRange(startDate, endDate),
        ])
      : [[], [], [], [], [], [], [], [], { holidays: [], requiredHolidaySet: new Set() }];

    const dayRecordByUser = new Map(dayRecords.map((r) => [Number(r.userId), r]));
    const openSessionByUser = new Map();
    for (const s of openSessions) {
      if (formatDateInTimezone(s.checkInAt, tz) !== selectedDate) continue;
      openSessionByUser.set(Number(s.userId), s);
    }
    const prefByUser = new Map(preferences.map((p) => [Number(p.userId), p]));
    const shiftById = new Map(shifts.map((s) => [Number(s.id), s]));

    const taskCountByUser = new Map();
    for (const t of completedTasks) {
      const uid = Number(t.assignedTo);
      taskCountByUser.set(uid, (taskCountByUser.get(uid) || 0) + 1);
    }

    const ticketCountByUser = new Map();
    for (const tk of resolvedTickets) {
      const uid = Number(tk.resolvedBy || tk.assignedTo);
      if (uid) ticketCountByUser.set(uid, (ticketCountByUser.get(uid) || 0) + 1);
    }

    const meetingSetByUser = new Map();
    for (const m of meetingRows) {
      const uid = Number(m.userId);
      if (!meetingSetByUser.has(uid)) meetingSetByUser.set(uid, new Set());
      meetingSetByUser.get(uid).add(m.meetingId);
    }

    const monthSummaryByUser = new Map();
    for (const record of monthRecords) {
      const uid = Number(record.userId);
      if (!monthSummaryByUser.has(uid)) {
        monthSummaryByUser.set(uid, {
          presentDays: 0,
          coverDays: 0,
          partialCoverDays: 0,
          lateDays: 0,
          leaveDays: 0,
          halfDays: 0,
          overtimeMinutes: 0,
          deficitMinutes: 0,
          totalMinutes: 0,
        });
      }
      const entry = monthSummaryByUser.get(uid);
      const cStatus = record.coverStatus || "NONE";
      if (record.status === "PRESENT") {
        entry.presentDays += 1;
        if (cStatus === "COVERED") entry.coverDays += 1;
        else if (cStatus === "PARTIAL") entry.partialCoverDays += 1;
      } else if (record.status === "LATE") {
        entry.presentDays += 1;
        if (cStatus === "COVERED") entry.coverDays += 1;
        else if (cStatus === "PARTIAL") entry.partialCoverDays += 1;
        else entry.lateDays += 1;
      } else if (record.status === "LEAVE") entry.leaveDays += 1;
      else if (record.status === "HALF_DAY") entry.halfDays += 1;
      entry.overtimeMinutes += Number(record.overtimeMinutes || 0);
      entry.deficitMinutes += Number(record.deficitMinutes || 0);
      entry.totalMinutes += capDailyMinutes(record.totalMinutes, settings.dailyHoursCap);
      entry.totalAllowanceAmount = Number(
        ((entry.totalAllowanceAmount || 0) + Number(record.totalAllowanceAmount || 0)).toFixed(2)
      );
    }

    const summary = {
      totalMembers: members.length,
      checkedInNow: 0,
      onBreakNow: 0,
      present: 0,
      covered: 0,
      partialCover: 0,
      late: 0,
      onLeave: 0,
      halfDay: 0,
      absent: 0,
    };

    const team = members.map((member) => {
      const uid = Number(member.id);
      const dayRecord = dayRecordByUser.get(uid);
      const openSession = openSessionByUser.get(uid);
      const pref = prefByUser.get(uid);
      const assignedShift = pref?.shiftId ? shiftById.get(Number(pref.shiftId)) : null;
      const deptShift = shifts.find((s) => s.department === member.department) || null;
      const effective = resolveEffectiveRules(settings, assignedShift, deptShift);

      const status = dayRecord?.status || "ABSENT";
      const coverStatus = dayRecord?.coverStatus || "NONE";
      const isOnBreak = Boolean(openSession && openSession.sessionType === "BREAK");
      if (openSession && !isOnBreak) summary.checkedInNow += 1;
      if (isOnBreak) summary.onBreakNow += 1;
      if (status === "PRESENT") {
        summary.present += 1;
        if (coverStatus === "COVERED") summary.covered += 1;
        else if (coverStatus === "PARTIAL") summary.partialCover += 1;
      } else if (status === "LATE") {
        if (coverStatus === "COVERED") {
          summary.present += 1;
          summary.covered += 1;
        } else if (coverStatus === "PARTIAL") {
          summary.present += 1;
          summary.partialCover += 1;
        } else {
          summary.late += 1;
        }
      } else if (status === "LEAVE") summary.onLeave += 1;
      else if (status === "HALF_DAY") summary.halfDay += 1;
      else summary.absent += 1;

      const monthly = monthSummaryByUser.get(uid) || {
        presentDays: 0,
        coverDays: 0,
        partialCoverDays: 0,
        lateDays: 0,
        leaveDays: 0,
        halfDays: 0,
        overtimeMinutes: 0,
        deficitMinutes: 0,
        totalMinutes: 0,
      };
      const netBalanceMinutes =
        settings.coverMinutePoolEnabled !== false
          ? monthly.overtimeMinutes - monthly.deficitMinutes
          : -monthly.deficitMinutes;

      return {
        ...member,
        date: selectedDate,
        status,
        coverStatus,
        lateByMinutes: Number(dayRecord?.lateByMinutes || 0),
        lateCoveredMinutes: Number(dayRecord?.lateCoveredMinutes || 0),
        deficitMinutes: Number(dayRecord?.deficitMinutes || 0),
        workMode: openSession?.workMode || dayRecord?.workMode || pref?.preferredWorkMode || "WFO",
        workModesSummary: dayRecord?.workModesSummary || openSession?.workMode || dayRecord?.workMode || pref?.preferredWorkMode || "WFO",
        ipVerified: Boolean(dayRecord?.ipVerified),
        geoVerified: Boolean(openSession?.geoVerified ?? dayRecord?.geoVerified),
        geoStatus: openSession?.geoStatus || dayRecord?.geoStatus || "NOT_REQUIRED",
        matchedSiteName: openSession?.matchedSiteName || dayRecord?.matchedSiteName || null,
        gpsDistanceMeters: openSession?.gpsDistanceMeters ?? dayRecord?.gpsDistanceMeters ?? null,
        selfieVerified: Boolean(dayRecord?.selfieVerified),
        faceVerificationStatus: openSession?.faceVerificationStatus || dayRecord?.faceVerificationStatus || "NOT_REQUIRED",
        hasSelfie: Boolean(openSession?.hasSelfie),
        activeSessionId: openSession?.id || null,
        totalAllowanceAmount: Number(dayRecord?.totalAllowanceAmount || 0),
        isCheckedIn: Boolean(openSession),
        isOnBreak,
        shiftId: effective.shiftId,
        shiftName: effective.shiftName,
        firstCheckInAt: dayRecord?.firstCheckInAt || null,
        lastCheckOutAt: dayRecord?.lastCheckOutAt || null,
        totalMinutes: Number(dayRecord?.totalMinutes || 0),
        breakMinutes: Number(dayRecord?.breakMinutes || 0),
        overtimeMinutes: Number(dayRecord?.overtimeMinutes || 0),
        isEarlyOut: Boolean(dayRecord?.isEarlyOut),
        notes: dayRecord?.notes || null,
        monthly: {
          ...monthly,
          netBalanceMinutes,
          hours: Number((monthly.totalMinutes / 60).toFixed(1)),
          overtimeHours: Number((monthly.overtimeMinutes / 60).toFixed(1)),
          tasksCompleted: taskCountByUser.get(uid) || 0,
          ticketsResolved: ticketCountByUser.get(uid) || 0,
          meetingsAttended: meetingSetByUser.get(uid)?.size || 0,
        },
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        date: selectedDate,
        month,
        timezone: settings.timezone,
        holidays: holidayBundle.holidays,
        summary,
        members: team,
      },
    });
  } catch (error) {
    console.error("Get team attendance overview error:", error);
    return res.status(500).json({ success: false, message: "Unable to load team attendance overview." });
  }
}

async function emitMissedCheckoutReminders() {
  const workspaceSettings = await loadSettings();
  const tz = workspaceSettings.timezone || DEFAULT_SETTINGS.timezone;
  const now = new Date();
  const todayDate = formatDateInTimezone(now, tz);

  const openSessions = await AttendanceSession.findAll({
    where: { checkOutAt: null },
    include: [
      {
        model: User,
        as: "user",
        attributes: ["id", "name", "email", "department", "position", "reportsToId", "status", "isActive"],
      },
    ],
  });

  if (!openSessions.length) return 0;

  const [shifts, preferences] = await Promise.all([
    AttendanceShift.findAll({ raw: true }),
    AttendancePreference.findAll({ raw: true }),
  ]);
  const shiftById = new Map(shifts.map((s) => [Number(s.id), s]));
  const prefByUser = new Map(preferences.map((p) => [Number(p.userId), p]));

  let sentCount = 0;
  for (const session of openSessions) {
    if (!session.user || session.user.status !== "ACTIVE" || !session.user.isActive) continue;
    const sessionDate = formatDateInTimezone(session.checkInAt, tz);
    const pref = prefByUser.get(Number(session.userId));
    const assignedShift = pref?.shiftId ? shiftById.get(Number(pref.shiftId)) : null;
    const deptShift = shifts.find((s) => s.department === session.user.department) || null;
    const effective = resolveEffectiveRules(workspaceSettings, assignedShift, deptShift);

    const shiftEndUtc = parseLocalTimeToUtc(sessionDate, effective.officeEndTime, tz);
    const graceMs = Number(workspaceSettings.missedCheckoutReminderMinutes ?? 60) * 60000;
    if (now.getTime() < shiftEndUtc.getTime() + graceMs) continue;

    const dedupeKey = `missed-checkout:${session.userId}:${sessionDate}`;
    const message =
      sessionDate === todayDate
        ? "You are still checked in after shift hours. Remember to check out or submit a correction if needed."
        : `Your session from ${sessionDate} is still open. Please check out or submit an attendance correction.`;

    const results = await dispatchMultiChannelAlert({
      user: session.user.get ? session.user.get({ plain: true }) : session.user,
      pref,
      settings: workspaceSettings,
      eventType: "missed_checkout_reminder",
      title: "Missed check-out reminder",
      message,
      link: "/dashboard/attendance",
      dedupeKey,
    });
    if (results.some((r) => r.status === "SENT" || r.status === "SIMULATED")) {
      sentCount += 1;
    }
  }
  return sentCount;
}

async function getTeamAvailability(req, res) {
  try {
    const settings = await loadSettings();
    const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
    const todayDate = formatDateInTimezone(new Date(), tz);
    const startDate = req.validatedQuery?.startDate || todayDate;
    const days = Number(req.validatedQuery?.days || 7);
    const departmentFilter = req.validatedQuery?.department || null;
    const projectIdFilter = req.validatedQuery?.projectId || null;

    const endCursor = new Date(`${startDate}T00:00:00Z`);
    endCursor.setUTCDate(endCursor.getUTCDate() + days - 1);
    const endDate = endCursor.toISOString().slice(0, 10);
    const dates = enumerateDateRange(startDate, endDate);

    const visibleIds = await visibleUserIds(User, req.user, { includeSelf: true });
    const memberWhere = {
      id: { [Op.in]: visibleIds },
      status: "ACTIVE",
      isActive: true,
    };
    if (departmentFilter) memberWhere.department = departmentFilter;

    const members = await User.findAll({
      where: memberWhere,
      attributes: ["id", "name", "email", "department", "position", "employeeId"],
      order: [["name", "ASC"]],
      raw: true,
    });
    const memberIds = members.map((m) => m.id);

    const taskWhere = {
      assignedTo: { [Op.in]: memberIds.length ? memberIds : [-1] },
      dueDate: { [Op.between]: [startDate, endDate] },
      status: { [Op.notIn]: ["Completed", "DONE"] },
    };
    if (projectIdFilter) taskWhere.projectId = projectIdFilter;

    const [leaves, holidays, shifts, preferences, tasks] = memberIds.length
      ? await Promise.all([
          LeaveRequest.findAll({
            where: {
              userId: { [Op.in]: memberIds },
              status: { [Op.in]: ["APPROVED", "PENDING"] },
              startDate: { [Op.lte]: endDate },
              endDate: { [Op.gte]: startDate },
            },
            raw: true,
          }),
          loadHolidaySetForRange(startDate, endDate),
          AttendanceShift.findAll({ raw: true }),
          AttendancePreference.findAll({ where: { userId: { [Op.in]: memberIds } }, raw: true }),
          Task.findAll({
            where: taskWhere,
            attributes: ["id", "title", "dueDate", "priority", "assignedTo", "projectId"],
            raw: true,
          }),
        ])
      : [[], { holidays: [], requiredHolidaySet: new Set() }, [], [], []];

    const prefByUser = new Map(preferences.map((p) => [Number(p.userId), p]));
    const shiftById = new Map(shifts.map((s) => [Number(s.id), s]));
    const holidayMap = new Map(holidays.holidays.map((h) => [String(h.holidayDate), h]));

    const tasksByUserDate = new Map();
    for (const t of tasks) {
      const key = `${t.assignedTo}:${t.dueDate}`;
      if (!tasksByUserDate.has(key)) tasksByUserDate.set(key, []);
      tasksByUserDate.get(key).push({ id: t.id, title: t.title, priority: t.priority, projectId: t.projectId });
    }

    const satOff = settings.secondFourthSaturdayOff !== false;
    const dailyCapacity = dates.map((d) => ({
      date: d,
      weekday: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`)),
      isWorkingDay: isWorkingDay(d, settings.workingDays, holidays.requiredHolidaySet, satOff),
      holidayName: holidayMap.get(d)?.name || (satOff && isSecondOrFourthSaturday(d) ? "2nd/4th Sat Off" : null),
      totalHeadcount: members.length,
      availableCount: 0,
      onLeaveCount: 0,
      pendingLeaveCount: 0,
      halfDayCount: 0,
      offCount: 0,
      deadlineCount: 0,
      conflictCount: 0,
      capacityPercent: 100,
      heatLevel: "HIGH",
    }));
    const dailyMap = new Map(dailyCapacity.map((c) => [c.date, c]));

    const memberRows = members.map((member) => {
      const uid = Number(member.id);
      const pref = prefByUser.get(uid);
      const assignedShift = pref?.shiftId ? shiftById.get(Number(pref.shiftId)) : null;
      const deptShift = shifts.find((s) => s.department === member.department) || null;
      const effective = resolveEffectiveRules(settings, assignedShift, deptShift);
      const memberLeaves = leaves.filter((l) => Number(l.userId) === uid);

      const cells = dates.map((d) => {
        const cap = dailyMap.get(d);
        const dayTasks = tasksByUserDate.get(`${uid}:${d}`) || [];
        cap.deadlineCount += dayTasks.length;

        const approvedLeave = memberLeaves.find(
          (l) => l.status === "APPROVED" && String(l.startDate) <= d && String(l.endDate) >= d
        );
        const pendingLeave = memberLeaves.find(
          (l) => l.status === "PENDING" && String(l.startDate) <= d && String(l.endDate) >= d
        );

        let state = "AVAILABLE";
        let leaveInfo = null;
        if (!cap.isWorkingDay) {
          state = cap.holidayName ? "HOLIDAY" : "WEEKOFF";
          cap.offCount += 1;
        } else if (approvedLeave) {
          state = approvedLeave.durationType === "HALF_DAY" ? "HALF_DAY" : "ON_LEAVE";
          leaveInfo = { id: approvedLeave.id, type: approvedLeave.leaveType, duration: approvedLeave.durationType };
          if (state === "HALF_DAY") {
            cap.halfDayCount += 1;
            cap.availableCount += 0.5;
          } else {
            cap.onLeaveCount += 1;
          }
        } else if (pendingLeave) {
          state = "LEAVE_PENDING";
          leaveInfo = { id: pendingLeave.id, type: pendingLeave.leaveType, duration: pendingLeave.durationType };
          cap.pendingLeaveCount += 1;
          cap.availableCount += 1;
        } else {
          cap.availableCount += 1;
        }

        const deadlineConflict = (state === "ON_LEAVE" || state === "LEAVE_PENDING" || state === "HALF_DAY") && dayTasks.length > 0;
        if (deadlineConflict) cap.conflictCount += 1;

        return {
          date: d,
          state,
          leave: leaveInfo,
          tasksDue: dayTasks,
          deadlineConflict,
        };
      });

      return {
        ...member,
        shiftName: effective.shiftName,
        cells,
      };
    });

    for (const cap of dailyCapacity) {
      if (!cap.isWorkingDay || cap.totalHeadcount === 0) {
        cap.capacityPercent = cap.isWorkingDay ? 0 : 0;
        cap.heatLevel = cap.isWorkingDay ? "LOW" : "OFF";
      } else {
        cap.capacityPercent = Math.round((cap.availableCount / cap.totalHeadcount) * 100);
        cap.heatLevel = cap.capacityPercent >= 80 ? "HIGH" : cap.capacityPercent >= 60 ? "MEDIUM" : "LOW";
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        startDate,
        endDate,
        days,
        dates,
        dailyCapacity,
        members: memberRows,
      },
    });
  } catch (error) {
    console.error("Get team availability error:", error);
    return res.status(500).json({ success: false, message: "Unable to load team availability heatmap." });
  }
}

async function listGeoFences(req, res) {
  try {
    const sites = await GeoFenceLocation.findAll({ order: [["name", "ASC"]] });
    return res.status(200).json({ success: true, data: { sites } });
  } catch (error) {
    console.error("List geo-fences error:", error);
    return res.status(500).json({ success: false, message: "Unable to load geo-fence sites." });
  }
}

async function createGeoFence(req, res) {
  try {
    const site = await GeoFenceLocation.create({
      ...req.body,
      createdById: req.user.id,
    });
    return res.status(201).json({ success: true, message: "Geo-fence site added.", data: { site } });
  } catch (error) {
    console.error("Create geo-fence error:", error);
    return res.status(500).json({ success: false, message: "Unable to create geo-fence site." });
  }
}

async function deleteGeoFence(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const deleted = await GeoFenceLocation.destroy({ where: { id } });
    if (!deleted) return res.status(404).json({ success: false, message: "Geo-fence site not found." });
    return res.status(200).json({ success: true, message: "Geo-fence site removed." });
  } catch (error) {
    console.error("Delete geo-fence error:", error);
    return res.status(500).json({ success: false, message: "Unable to delete geo-fence site." });
  }
}

async function getSessionSelfie(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const session = await AttendanceSession.findByPk(id, {
      attributes: ["id", "userId", "hasSelfie", "selfieData", "faceVerificationStatus", "faceMatchScore", "checkInAt"],
    });
    if (!session) return res.status(404).json({ success: false, message: "Session not found." });

    const isSelf = Number(session.userId) === Number(req.user.id);
    if (!isSelf) {
      if (!can(req.user, "attendance:view:any") && !can(req.user, "attendance:view:team")) {
        return res.status(403).json({ success: false, message: "Forbidden." });
      }
      if (!isManager(req.user)) {
        const visible = await visibleUserIds(User, req.user, { includeSelf: true });
        if (!visible.includes(Number(session.userId))) {
          return res.status(403).json({ success: false, message: "Forbidden." });
        }
      }
    }

    return res.status(200).json({ success: true, data: { session } });
  } catch (error) {
    console.error("Get session selfie error:", error);
    return res.status(500).json({ success: false, message: "Unable to load check-in selfie." });
  }
}

async function verifySessionSelfie(req, res) {
  try {
    const { id } = req.validatedParams || req.params;
    const { decision } = req.body;
    const session = await AttendanceSession.findByPk(id);
    if (!session) return res.status(404).json({ success: false, message: "Session not found." });

    if (!isManager(req.user)) {
      const visible = await visibleUserIds(User, req.user, { includeSelf: false });
      if (!visible.includes(Number(session.userId))) {
        return res.status(403).json({ success: false, message: "You do not have permission to verify this selfie." });
      }
    }

    await session.update({ faceVerificationStatus: decision });
    const record = await AttendanceRecord.findByPk(session.attendanceRecordId);
    if (record) {
      await record.update({
        faceVerificationStatus: decision,
        selfieVerified: decision === "VERIFIED",
        updatedById: req.user.id,
      });
    }
    return res.status(200).json({ success: true, message: `Selfie marked as ${decision.toLowerCase()}.` });
  } catch (error) {
    console.error("Verify selfie error:", error);
    return res.status(500).json({ success: false, message: "Unable to update selfie verification." });
  }
}

async function previewHrDigest(req, res) {
  try {
    const date = req.query?.date || null;
    const digest = await buildDailyHrDigest({ targetDate: date });
    return res.status(200).json({ success: true, data: digest });
  } catch (error) {
    console.error("Preview HR digest error:", error);
    return res.status(500).json({ success: false, message: "Unable to generate HR digest preview." });
  }
}

async function triggerHrDigest(req, res) {
  try {
    const date = req.body?.date || null;
    const result = await sendDailyHrDigest({ force: true, targetDate: date });
    return res.status(200).json({
      success: true,
      message: `Daily HR digest dispatched to ${result.sentCount || 0} recipient(s).`,
      data: result,
    });
  } catch (error) {
    console.error("Trigger HR digest error:", error);
    return res.status(500).json({ success: false, message: "Unable to send HR digest." });
  }
}

async function listNotificationLogs(req, res) {
  try {
    const limit = Math.min(200, Number(req.query?.limit || 80));
    const where = {};
    if (req.query?.channel && req.query.channel !== "ALL") where.channel = req.query.channel;
    const logs = await NotificationLog.findAll({
      where,
      include: [{ model: User, as: "user", attributes: ["id", "name", "department"] }],
      order: [["createdAt", "DESC"]],
      limit,
    });
    return res.status(200).json({ success: true, data: { logs } });
  } catch (error) {
    console.error("List notification logs error:", error);
    return res.status(500).json({ success: false, message: "Unable to load notification delivery logs." });
  }
}

async function runAutomatedAlerts(req, res) {
  try {
    const [missedCheckouts, pendingLeaves] = await Promise.all([
      emitMissedCheckoutReminders(),
      emitPendingLeaveReminders(),
    ]);
    return res.status(200).json({
      success: true,
      message: `Automated alerts processed: ${missedCheckouts} missed check-out reminder(s), ${pendingLeaves} pending leave reminder(s).`,
      data: { missedCheckouts, pendingLeaves },
    });
  } catch (error) {
    console.error("Run automated alerts error:", error);
    return res.status(500).json({ success: false, message: "Unable to process automated alerts." });
  }
}

async function listBirthdays(req, res) {
  try {
    const [users, prefs] = await Promise.all([
      User.findAll({
        where: { status: "ACTIVE", isActive: true },
        attributes: ["id", "name", "department", "position", "employeeId"],
        order: [["name", "ASC"]],
        raw: true,
      }),
      AttendancePreference.findAll({
        attributes: ["userId", "dateOfBirth"],
        raw: true,
      }),
    ]);
    const dobByUser = new Map(prefs.map((p) => [Number(p.userId), p.dateOfBirth || null]));
    const members = users.map((u) => ({
      ...u,
      dateOfBirth: dobByUser.get(Number(u.id)) || null,
    }));
    return res.status(200).json({ success: true, data: { members } });
  } catch (error) {
    console.error("List birthdays error:", error);
    return res.status(500).json({ success: false, message: "Unable to load member birthdays." });
  }
}

async function updateMemberBirthday(req, res) {
  try {
    const { userId, dateOfBirth } = req.body;
    const user = await User.findByPk(userId, { attributes: ["id"] });
    if (!user) return res.status(404).json({ success: false, message: "Member not found." });
    const existing = await loadPreferenceRecord(userId);
    await AttendancePreference.upsert({
      userId,
      autoCheckIn: Boolean(existing.autoCheckIn),
      preferredWorkMode: existing.preferredWorkMode || "WFO",
      shiftId: existing.shiftId || null,
      dateOfBirth: dateOfBirth || null,
    });
    if (dateOfBirth) {
      postDailyCelebrationsToChat().catch((err) => console.error("Celebration post failed:", err.message));
    }
    return res.status(200).json({ success: true, message: "Birthday updated." });
  } catch (error) {
    console.error("Update member birthday error:", error);
    return res.status(500).json({ success: false, message: "Unable to update birthday." });
  }
}

async function syncDailyCelebrations(req, res) {
  try {
    const result = await postDailyCelebrationsToChat({ force: true });
    return res.status(200).json({
      success: true,
      message: result.posted > 0
        ? `Posted ${result.posted} celebration card(s) to Team Chat.`
        : "All today's celebrations are already posted (or none today).",
      data: result,
    });
  } catch (error) {
    console.error("Sync daily celebrations error:", error);
    return res.status(500).json({ success: false, message: "Unable to post today's celebrations." });
  }
}

async function getAssignmentCheck(req, res) {
  try {
    const { userId, date } = req.validatedQuery || req.query;
    const result = await checkAssignmentAvailability({ userId: Number(userId), dateStr: date });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error("Assignment availability check error:", error);
    return res.status(500).json({ success: false, message: "Unable to check member availability." });
  }
}

async function getLeaveImpact(req, res) {
  try {
    const { startDate, endDate, userId } = req.validatedQuery || req.query;
    const targetUserId = userId ? Number(userId) : Number(req.user.id);
    if (targetUserId !== Number(req.user.id)) {
      if (!can(req.user, "leave:approve") && !can(req.user, "attendance:view:team") && !isManager(req.user)) {
        return res.status(403).json({ success: false, message: "You do not have permission to view this impact." });
      }
      if (!isManager(req.user)) {
        const visible = await visibleUserIds(User, req.user, { includeSelf: true });
        if (!visible.includes(targetUserId)) {
          return res.status(403).json({ success: false, message: "Target member is outside your scope." });
        }
      }
    }
    const targetUser =
      targetUserId === Number(req.user.id)
        ? req.user
        : await User.findByPk(targetUserId, { attributes: ["id", "department"], raw: true });
    if (!targetUser) return res.status(404).json({ success: false, message: "User not found." });

    const impact = await computeLeaveImpact({
      userId: targetUserId,
      department: targetUser.department,
      startDate,
      endDate,
    });
    return res.status(200).json({ success: true, data: impact });
  } catch (error) {
    console.error("Leave impact check error:", error);
    return res.status(500).json({ success: false, message: "Unable to calculate leave impact." });
  }
}

async function getDashboardToday(req, res) {
  try {
    const todayState = await fetchTodayState(req.user);
    const todayDate = todayState.todayDate;
    const dayStart = new Date(`${todayDate}T00:00:00Z`);
    const dayEnd = new Date(`${todayDate}T23:59:59Z`);

    const [
      dueTodayTasksCount,
      overdueTasksCount,
      openTasksCount,
      openTicketsCount,
      todaysTasks,
      todaysTickets,
      hostedMeetings,
      invitedRows,
    ] = await Promise.all([
      Task.count({
        where: { assignedTo: req.user.id, status: { [Op.notIn]: ["Completed", "DONE"] }, dueDate: todayDate },
      }),
      Task.count({
        where: { assignedTo: req.user.id, status: { [Op.notIn]: ["Completed", "DONE"] }, dueDate: { [Op.lt]: todayDate } },
      }),
      Task.count({
        where: { assignedTo: req.user.id, status: { [Op.notIn]: ["Completed", "DONE"] } },
      }),
      Ticket.count({
        where: { assignedTo: req.user.id, status: { [Op.notIn]: ["Resolved", "Closed", "DONE"] } },
      }),
      Task.findAll({
        where: {
          assignedTo: req.user.id,
          [Op.or]: [
            { updatedAt: { [Op.between]: [dayStart, dayEnd] } },
            { completedAt: todayDate },
            { dueDate: todayDate },
          ],
        },
        attributes: ["id", "title", "status", "priority", "progress", "dueDate"],
        order: [["updatedAt", "DESC"]],
        limit: 8,
        raw: true,
      }),
      Ticket.findAll({
        where: {
          [Op.and]: [
            { [Op.or]: [{ assignedTo: req.user.id }, { resolvedBy: req.user.id }] },
            {
              [Op.or]: [
                { updatedAt: { [Op.between]: [dayStart, dayEnd] } },
                { resolvedAt: { [Op.between]: [dayStart, dayEnd] } },
              ],
            },
          ],
        },
        attributes: ["id", "ticketId", "title", "status", "priority"],
        order: [["updatedAt", "DESC"]],
        limit: 8,
        raw: true,
      }),
      db.Meeting.findAll({
        where: {
          hostId: req.user.id,
          status: { [Op.in]: ["SCHEDULED", "LIVE"] },
          scheduledAt: { [Op.between]: [dayStart, dayEnd] },
        },
        attributes: ["id", "title", "scheduledAt", "durationMinutes", "status"],
        raw: true,
      }),
      db.MeetingParticipant.findAll({
        where: { userId: req.user.id },
        include: [
          {
            model: db.Meeting,
            as: "meeting",
            where: {
              status: { [Op.in]: ["SCHEDULED", "LIVE"] },
              scheduledAt: { [Op.between]: [dayStart, dayEnd] },
            },
            attributes: ["id", "title", "scheduledAt", "durationMinutes", "status"],
          },
        ],
      }),
    ]);

    const meetingsMap = new Map();
    for (const m of hostedMeetings) meetingsMap.set(m.id, m);
    for (const row of invitedRows) {
      if (row.meeting) meetingsMap.set(row.meeting.id, row.meeting.get ? row.meeting.get({ plain: true }) : row.meeting);
    }
    const todaysMeetings = [...meetingsMap.values()].sort(
      (a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt)
    );

    return res.status(200).json({
      success: true,
      data: {
        attendance: todayState,
        tasks: {
          dueTodayCount: dueTodayTasksCount,
          overdueCount: overdueTasksCount,
          openCount: openTasksCount,
          todaysTasks,
        },
        tickets: {
          openCount: openTicketsCount,
          todaysTickets,
        },
        meetings: {
          todaysMeetingsCount: todaysMeetings.length,
          todaysMeetings,
        },
      },
    });
  } catch (error) {
    console.error("Get dashboard today error:", error);
    return res.status(500).json({ success: false, message: "Unable to load today's focus summary." });
  }
}

const AttendanceStreakHistory = require("../models/attendanceStreakHistory.model")(require("../models").sequelize);

async function getReportableUsers(req, res) {
  try {
    const actor = req.user;
    const ids = await visibleUserIds(User, actor, { includeSelf: true });
    const users = await User.findAll({
      where: { id: { [Op.in]: ids } },
      attributes: ["id", "name", "role", "department"],
      order: [["name", "ASC"]],
      raw: true,
    });
    return res.json({ users });
  } catch (err) {
    console.error("getReportableUsers error:", err);
    return res.status(500).json({ message: "Failed to load reportable users" });
  }
}

async function getMonthlyPunchingReport(req, res) {
  try {
    const actor = req.user;
    const scope = await resolveScopedTargetUser(actor, req.query.userId);
    if (!scope.allowed) {
      return res.status(403).json({ message: "You do not have permission to view this user's report" });
    }

    const monthStr = String(req.query.month || new Date().toISOString().slice(0, 7));
    const [year, month] = monthStr.split("-").map(Number);
    if (!year || !month || month < 1 || month > 12) {
      return res.status(400).json({ message: "Invalid month format. Expected YYYY-MM" });
    }

    const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;

    const prevDate = new Date(year, month - 2, 1);
    const prevMonthStr = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
    const prevLastDay = new Date(prevDate.getFullYear(), prevDate.getMonth() + 1, 0).getDate();
    const prevStart = `${prevMonthStr}-01`;
    const prevEnd = `${prevMonthStr}-${String(prevLastDay).padStart(2, "0")}`;

    const [records, prevRecords, holidayRows] = await Promise.all([
      AttendanceRecord.findAll({
        where: { userId: scope.userId, attendanceDate: { [Op.between]: [startDate, endDate] } },
        order: [["attendanceDate", "ASC"]],
        raw: true,
      }),
      AttendanceRecord.findAll({
        where: { userId: scope.userId, attendanceDate: { [Op.between]: [prevStart, prevEnd] } },
        raw: true,
      }),
      AttendanceHoliday.findAll({
        where: { holidayDate: { [Op.between]: [startDate, endDate] } },
        raw: true,
      }).catch(() => []),
    ]);

    const holidayData = {
      requiredHolidaySet: new Set(
        (holidayRows || []).filter((h) => !h.isOptional).map((h) => String(h.holidayDate))
      ),
    };

    const todayStr = new Date().toISOString().slice(0, 10);
    let totalWorkingDays = 0;
    let elapsedWorkingDays = 0;
    let missingDays = 0;
    const missingLogs = [];
    const recordDateSet = new Set(records.map((r) => String(r.attendanceDate || "")));
    for (let d = 1; d <= lastDay; d++) {
      const ds = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const dow = new Date(year, month - 1, d).getDay();
      if (dow !== 0 && dow !== 6 && !holidayData.requiredHolidaySet.has(ds)) {
        totalWorkingDays++;
        if (ds <= todayStr) {
          elapsedWorkingDays++;
          if (!recordDateSet.has(ds) && ds < todayStr) {
            missingDays++;
            const lbl = new Date(ds + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "2-digit" });
            missingLogs.push({ date: lbl, in: "--:--", out: "--:--", val: "Absent" });
          }
        }
      }
    }

    const TZ = "Asia/Kolkata";
    const getIstParts = (dt) => {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: TZ,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date(dt));
      const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
      const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
      return { h, m, totalMin: h * 60 + m };
    };
    const fmtTime = (dt) => {
      if (!dt) return "--:--";
      return new Date(dt).toLocaleTimeString("en-US", {
        timeZone: TZ,
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });
    };
    const fmtDur = (mins) => {
      const m = Math.max(0, Math.round(mins));
      return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
    };

    const SHIFT_START_MIN = 9 * 60 + 30;
    const GRACE_MIN = 15;
    const SHIFT_TARGET_MIN = 8 * 60;

    let workedMinutes = 0;
    let totalLateMinutes = 0;
    let totalExtraMinutes = 0;
    let missedPunchCount = 0;
    let graceUsed = 0;
    const inMinutesList = [];
    const outMinutesList = [];
    const weeklyMinutes = [0, 0, 0, 0];

    const onTimeLogs = [];
    const lateLogs = [];
    const overtimeLogs = [];
    const leaveLogs = [];
    const halfDayLogs = [];
    let onTimeDays = 0;
    let lateDays = 0;
    let leaveDays = 0;
    let halfDayDays = 0;
    let absentDays = missingDays;
    const absentLogs = [...missingLogs];
    let currentStreak = 0;
    let bestStreak = 0;

    for (const r of records) {
      const wm = Number(r.totalMinutes || 0);
      workedMinutes += wm;
      const recDate = String(r.attendanceDate || "");
      const dayNum = Number(recDate.split("-")[2] || 1);
      const weekIdx = Math.min(3, Math.floor((dayNum - 1) / 7));
      weeklyMinutes[weekIdx] += wm;

      const labelDate = new Date(recDate + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "2-digit" });
      const inStr = fmtTime(r.firstCheckInAt);
      const outStr = fmtTime(r.lastCheckOutAt);

      if (r.firstCheckInAt && !r.lastCheckOutAt && recDate < todayStr) {
        missedPunchCount++;
      }

      if (r.firstCheckInAt) {
        const ciMin = getIstParts(r.firstCheckInAt).totalMin;
        inMinutesList.push(ciMin);
        if (ciMin > SHIFT_START_MIN && ciMin <= SHIFT_START_MIN + GRACE_MIN) {
          graceUsed++;
        }
        if (ciMin > SHIFT_START_MIN + GRACE_MIN) {
          totalLateMinutes += ciMin - SHIFT_START_MIN;
        }
      }
      if (r.lastCheckOutAt) {
        const coMin = getIstParts(r.lastCheckOutAt).totalMin;
        outMinutesList.push(coMin);
      }

      if (wm > SHIFT_TARGET_MIN) {
        const ot = wm - SHIFT_TARGET_MIN;
        totalExtraMinutes += ot;
        overtimeLogs.push({ date: labelDate, in: inStr, out: outStr, val: `+${fmtDur(ot)}` });
      }

      const st = String(r.status || "").toUpperCase();
      if (st === "LEAVE") {
        leaveDays++;
        leaveLogs.push({ date: labelDate, in: "Approved", out: "Leave", val: "1d" });
        currentStreak = 0;
      } else if (st === "HALF_DAY" || st === "WFH") {
        halfDayDays++;
        halfDayLogs.push({ date: labelDate, in: inStr, out: outStr, val: fmtDur(wm) });
        currentStreak++;
        bestStreak = Math.max(bestStreak, currentStreak);
      } else if (st === "ABSENT") {
        absentDays++;
        absentLogs.push({ date: labelDate, in: "--:--", out: "--:--", val: "Absent" });
        currentStreak = 0;
      } else if (st === "LATE") {
        lateDays++;
        lateLogs.push({ date: labelDate, in: inStr, out: outStr, val: fmtDur(wm) });
        currentStreak = 0;
      } else if (st === "PRESENT" || st === "COVER" || st === "PARTIAL_COVER") {
        onTimeDays++;
        onTimeLogs.push({ date: labelDate, in: inStr, out: outStr, val: fmtDur(wm) });
        currentStreak++;
        bestStreak = Math.max(bestStreak, currentStreak);
      }
    }

    const coveredLateMinutes = Math.min(totalLateMinutes, totalExtraMinutes);
    const netExtraMinutes = Math.max(0, totalExtraMinutes - totalLateMinutes);
    const netLateMinutes = Math.max(0, totalLateMinutes - totalExtraMinutes);

    // Extra time auto-covers late days into Covered (Present)
    const coveredDays = totalExtraMinutes >= totalLateMinutes ? lateDays : Math.min(lateDays, Math.floor(coveredLateMinutes / 30));
    const uncoveredLateDays = Math.max(0, lateDays - coveredDays);

    const closedDays = records.filter((r) => Boolean(r.lastCheckOutAt) && Number(r.totalMinutes || 0) > 0);
    const closedWorkedMinutes = closedDays.reduce((s, r) => s + Number(r.totalMinutes || 0), 0);
    const avgShiftMinutes = closedDays.length > 0 ? Math.round(closedWorkedMinutes / closedDays.length) : 0;

    const avgMinToTime = (arr) => {
      if (!arr.length) return "--:--";
      const avg = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
      const h = Math.floor(avg / 60);
      const m = avg % 60;
      const ampm = h >= 12 ? "PM" : "AM";
      const h12 = h % 12 === 0 ? 12 : h % 12;
      return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${ampm}`;
    };

    const prevWorked = prevRecords.reduce((s, r) => s + Number(r.totalMinutes || 0), 0);
    const momChangePct = prevWorked > 0 ? Math.round(((workedMinutes - prevWorked) / prevWorked) * 100) : 0;

    let streakHistory = [];
    try {
      await AttendanceStreakHistory.upsert({
        userId: scope.userId,
        month: monthStr,
        currentStreak,
        bestStreak,
      });
      streakHistory = await AttendanceStreakHistory.findAll({
        where: { userId: scope.userId },
        attributes: ["month", "currentStreak", "bestStreak"],
        order: [["month", "DESC"]],
        limit: 4,
        raw: true,
      });
    } catch (_err) {
      streakHistory = [{ month: monthStr, currentStreak, bestStreak }];
    }

    const totalPctDenom = Math.max(1, onTimeDays + coveredDays + uncoveredLateDays + leaveDays + halfDayDays + absentDays);

    return res.json({
      month: monthStr,
      monthTotalDays: lastDay,
      totalWorkingDays,
      elapsedWorkingDays,
      holidaysCount: holidayData.requiredHolidaySet.size,
      workedMinutes,
      workedDisplay: fmtDur(workedMinutes),
      avgInTime: avgMinToTime(inMinutesList),
      avgOutTime: avgMinToTime(outMinutesList),
      avgShiftDisplay: fmtDur(avgShiftMinutes),
      shiftTiming: "09:30 – 05:30",
      lateMinutes: totalLateMinutes,
      coveredLateMinutes,
      netLateMinutes,
      netExtraMinutes,
      currentStreak,
      bestStreak,
      streakHistory,
      graceUsed,
      graceLimit: 3,
      missedPunchCount,
      momChangePct,
      weeklyHours: weeklyMinutes.map((m, i) => ({ week: `W${i + 1}`, hours: Number((m / 60).toFixed(1)) })),
      overtimeLogs,
      breakdown: [
        {
          id: "ontime",
          label: "On-Time",
          sub: `${onTimeDays} days`,
          days: onTimeDays,
          display: fmtDur(onTimeDays * SHIFT_TARGET_MIN),
          pct: Math.round((onTimeDays / totalPctDenom) * 100),
          colorVar: "--success",
          logs: onTimeLogs,
        },
        {
          id: "covered",
          label: "Late (Covered by Extra)",
          sub: `${coveredDays}d · ${fmtDur(totalLateMinutes)} − ${fmtDur(coveredLateMinutes)} = ${fmtDur(netLateMinutes)}`,
          days: coveredDays,
          display: fmtDur(coveredDays * SHIFT_TARGET_MIN),
          pct: Math.round((coveredDays / totalPctDenom) * 100),
          colorVar: "--chart-1",
          logs: lateLogs,
        },
        {
          id: "extra",
          label: "Extra Time",
          sub: "Remaining after late cover",
          days: overtimeLogs.length,
          display: `+${fmtDur(netExtraMinutes)}`,
          pct: workedMinutes > 0 ? Math.round((netExtraMinutes / workedMinutes) * 100) : 0,
          colorVar: "--chart-2",
          logs: overtimeLogs,
        },
        {
          id: "leave",
          label: "Leave",
          sub: `${leaveDays} day${leaveDays === 1 ? "" : "s"}`,
          days: leaveDays,
          display: fmtDur(leaveDays * SHIFT_TARGET_MIN),
          pct: Math.round((leaveDays / totalPctDenom) * 100),
          colorVar: "--warning",
          logs: leaveLogs,
        },
        {
          id: "halfday",
          label: "Half-Day / WFH",
          sub: `${halfDayDays} day${halfDayDays === 1 ? "" : "s"}`,
          days: halfDayDays,
          display: fmtDur(halfDayDays * (SHIFT_TARGET_MIN / 2)),
          pct: Math.round((halfDayDays / totalPctDenom) * 100),
          colorVar: "--chart-4",
          logs: halfDayLogs,
        },
        {
          id: "absent",
          label: "Absent",
          sub: `${absentDays} day${absentDays === 1 ? "" : "s"}`,
          days: absentDays,
          display: fmtDur(absentDays * SHIFT_TARGET_MIN),
          pct: Math.round((absentDays / totalPctDenom) * 100),
          colorVar: "--error",
          logs: absentLogs,
        },
      ],
    });
  } catch (err) {
    console.error("getMonthlyPunchingReport error:", err);
    return res.status(500).json({ message: "Failed to load monthly punching report" });
  }
}

module.exports = {
  getToday,
  checkIn,
  startBreak,
  endBreak,
  checkOut,
  switchWorkMode,
  getCalendar,
  getRecords,
  exportRecordsCsv,
  getStats,
  manualUpdateRecord,
  listCorrectionRequests,
  createCorrectionRequest,
  reviewCorrectionRequest,
  getSettingsAndPreference,
  updatePreference,
  updateSettings,
  listHolidays,
  createHoliday,
  deleteHoliday,
  listBirthdays,
  updateMemberBirthday,
  syncDailyCelebrations,
  listShifts,
  createShift,
  deleteShift,
  assignUserShift,
  getTeamOverview,
  getTeamAvailability,
  getAssignmentCheck,
  getLeaveImpact,
  getDashboardToday,
  listGeoFences,
  createGeoFence,
  deleteGeoFence,
  getSessionSelfie,
  verifySessionSelfie,
  previewHrDigest,
  triggerHrDigest,
  listNotificationLogs,
  runAutomatedAlerts,
  emitMissedCheckoutReminders,
  getReportableUsers,
  getMonthlyPunchingReport,
};
