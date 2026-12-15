const db = require("../models");
const { triggerRealtimePoll } = require("./realtimeNotifications");
const { DEFAULT_SETTINGS } = require("./attendanceHelpers");

function formatChatTime12h(date = new Date(), timezone = DEFAULT_SETTINGS.timezone) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone || DEFAULT_SETTINGS.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(date));
}

function buildPunchInChatMessage({ name, at = new Date(), timezone = DEFAULT_SETTINGS.timezone }) {
  const actor = name || "Team member";
  return `${actor} has punched in at ${formatChatTime12h(at, timezone)}.`;
}

function buildPunchOutChatMessage({ name, at = new Date(), timezone = DEFAULT_SETTINGS.timezone }) {
  const actor = name || "Team member";
  return `${actor} has punched out at ${formatChatTime12h(at, timezone)}.`;
}

function buildWorkItemCreatedChatMessage({ type, id, title, actorName }) {
  const itemType = type === "ticket" ? "ticket" : "task";
  const actor = actorName || "Team member";
  return `A new ${itemType} ${id} (${title}) has been created by ${actor}.`;
}

function buildTicketResolvedChatMessage({ id, title, actorName }) {
  const actor = actorName || "Team member";
  return `Ticket ${id} (${title}) has been resolved by ${actor}.`;
}

function buildTicketClosedChatMessage({ id, title }) {
  return `Ticket ${id} (${title}) has been closed.`;
}

function buildProcessingCompleteChatMessage({ type, id, title, completionMessage }) {
  const label = type === "ticket" ? "Ticket" : "Task";
  const note = completionMessage ? String(completionMessage).trim() : "";
  return note
    ? `Processing for ${label} ${id} (${title}) is now complete. — ${note}`
    : `Processing for ${label} ${id} (${title}) is now complete.`;
}

async function resolveActorName(user) {
  if (user?.name) return user.name;
  if (user?.id && db.User?.findByPk) {
    const found = await db.User.findByPk(user.id, { attributes: ["name"], raw: true });
    if (found?.name) return found.name;
  }
  return "Team member";
}

async function postActivityToChat({ userId, message, mentions = [] }) {
  try {
    if (!db.ChatMessage?.create || !userId || !message) return null;
    const text = String(message).trim().slice(0, 2000);
    if (!text) return null;

    const created = await db.ChatMessage.create({
      userId,
      messageType: "text",
      message: text,
      mentions: Array.isArray(mentions) ? mentions : [],
    });

    triggerRealtimePoll();
    return created;
  } catch (error) {
    console.error("Automated chat activity post failed:", error?.message || error);
    return null;
  }
}

module.exports = {
  formatChatTime12h,
  buildPunchInChatMessage,
  buildPunchOutChatMessage,
  buildWorkItemCreatedChatMessage,
  buildTicketResolvedChatMessage,
  buildTicketClosedChatMessage,
  buildProcessingCompleteChatMessage,
  resolveActorName,
  postActivityToChat,
};
