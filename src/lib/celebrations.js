const db = require("../models");
const { triggerRealtimePoll } = require("./realtimeNotifications");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  formatTimeInTimezone,
} = require("./attendanceHelpers");

function ordinalSuffix(num) {
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  switch (num % 10) {
    case 1:
      return `${num}st`;
    case 2:
      return `${num}nd`;
    case 3:
      return `${num}rd`;
    default:
      return `${num}th`;
  }
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function matchesMonthDay(dateStr, todayDate) {
  if (!dateStr) return false;
  const [todayYearStr, todayMonth, todayDay] = String(todayDate).split("-");
  const todayYear = Number(todayYearStr);
  const [, srcMonth, srcDay] = String(dateStr).slice(0, 10).split("-");
  if (!srcMonth || !srcDay) return false;
  if (srcMonth === "02" && srcDay === "29" && !isLeapYear(todayYear)) {
    return todayMonth === "02" && todayDay === "28";
  }
  return srcMonth === todayMonth && srcDay === todayDay;
}

function findTodaysCelebrations({ todayDate, timezone = DEFAULT_SETTINGS.timezone, members = [] }) {
  const todayYear = Number(String(todayDate).slice(0, 4));
  const celebrations = [];

  for (const member of members) {
    if (!member || !member.id) continue;

    if (member.dateOfBirth && matchesMonthDay(member.dateOfBirth, todayDate)) {
      celebrations.push({
        type: "BIRTHDAY",
        userId: Number(member.id),
        name: member.name,
        department: member.department || "Team",
        yearsCount: null,
      });
    }

    if (member.joinedAt) {
      const joinedDate = formatDateInTimezone(member.joinedAt, timezone);
      const joinedYear = Number(joinedDate.slice(0, 4));
      const yearsCount = todayYear - joinedYear;
      if (yearsCount >= 1 && matchesMonthDay(joinedDate, todayDate)) {
        celebrations.push({
          type: "ANNIVERSARY",
          userId: Number(member.id),
          name: member.name,
          department: member.department || "Team",
          yearsCount,
        });
      }
    }
  }

  return celebrations;
}

function buildCelebrationMessage({ type, name, department, yearsCount }) {
  if (type === "ANNIVERSARY") {
    const nth = ordinalSuffix(Math.max(1, Number(yearsCount || 1)));
    const yrWord = Number(yearsCount) === 1 ? "year" : "years";
    return `🏆 Happy ${nth} Work Anniversary, ${name}! Thank you for ${yearsCount} wonderful ${yrWord} with ${department}! 🎉`;
  }
  return `🎂 Happy Birthday, ${name}! Wishing our ${department} teammate a fantastic day and a great year ahead! 🎉`;
}

async function postDailyCelebrationsToChat({ force = false, minHour = 8 } = {}) {
  const settingRow = await db.AttendanceSetting.findOne({ order: [["id", "ASC"]], raw: true });
  const timezone = settingRow?.timezone || DEFAULT_SETTINGS.timezone;
  const now = new Date();
  const todayDate = formatDateInTimezone(now, timezone);
  const localHour = Number(formatTimeInTimezone(now, timezone).slice(0, 2));

  if (!force && localHour < minHour) {
    return { posted: 0, skippedReason: "BEFORE_MORNING_HOUR" };
  }

  const [users, prefs] = await Promise.all([
    db.User.findAll({
      where: { status: "ACTIVE", isActive: true },
      attributes: ["id", "name", "department", "joinedAt"],
      raw: true,
    }),
    db.AttendancePreference.findAll({
      attributes: ["userId", "dateOfBirth"],
      raw: true,
    }),
  ]);

  const dobByUser = new Map(prefs.map((p) => [Number(p.userId), p.dateOfBirth || null]));
  const members = users.map((u) => ({
    ...u,
    dateOfBirth: dobByUser.get(Number(u.id)) || null,
  }));

  const celebrations = findTodaysCelebrations({ todayDate, timezone, members });
  if (!celebrations.length) return { posted: 0, celebrations: [] };

  let posted = 0;
  for (const cel of celebrations) {
    const messageText = buildCelebrationMessage(cel);
    const createdFlag = await db.sequelize.transaction(async (transaction) => {
      const [record, created] = await db.AttendanceCelebration.findOrCreate({
        where: {
          userId: cel.userId,
          celebrationType: cel.type,
          celebrationDate: todayDate,
        },
        defaults: {
          userId: cel.userId,
          celebrationType: cel.type,
          celebrationDate: todayDate,
          yearsCount: cel.yearsCount,
        },
        transaction,
      });

      if (!created) return false;

      const chatMsg = await db.ChatMessage.create(
        {
          userId: cel.userId,
          messageType: "celebration",
          message: messageText,
          mentions: [cel.userId],
        },
        { transaction }
      );

      await record.update({ chatMessageId: chatMsg.id }, { transaction });

      const recipients = users.filter((u) => Number(u.id) !== Number(cel.userId));
      if (recipients.length) {
        await db.Notification.bulkCreate(
          recipients.map((recipient) => ({
            userId: recipient.id,
            type: "team_chat",
            title: cel.type === "ANNIVERSARY" ? `🏆 ${cel.name}'s Work Anniversary` : `🎂 ${cel.name}'s Birthday`,
            message: messageText,
            link: "/dashboard/chat",
            dedupeKey: `celebration:${cel.type}:${cel.userId}:${todayDate}:${recipient.id}`,
          })),
          { transaction, ignoreDuplicates: true }
        );
      }

      return true;
    });

    if (createdFlag) posted += 1;
  }

  if (posted > 0) {
    triggerRealtimePoll();
  }

  return { posted, todayDate };
}

module.exports = {
  ordinalSuffix,
  findTodaysCelebrations,
  buildCelebrationMessage,
  postDailyCelebrationsToChat,
};
