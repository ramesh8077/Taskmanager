let configured = false;
let webPushModulePromise;

function getWebPush() {
  webPushModulePromise ||= import("web-push");
  return webPushModulePromise;
}

function vapidPublicKey() {
  return process.env.VAPID_PUBLIC_KEY || "";
}

async function configureWebPush() {
  if (configured) return getWebPush();
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return null;
  const webpush = await getWebPush();
  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
  return webpush;
}

const PUSH_NOTIFICATION_TYPES = new Set([
  "task_assigned",
  "ticket_assigned",
  "MEETING_INVITATION",
  "MEETING_CANCELLED",
  "team_chat",
  "chat_mention",
  "attendance_request",
  "attendance_reviewed",
  "leave_request",
  "leave_reviewed",
  "missed_checkout_reminder",
  "hr_daily_digest",
  "late_arrival",
  "shift_changed",
  "pending_leave_reminder",
  "attendance_security_flag",
  "timesheet_submitted",
  "timesheet_reviewed",
]);

function shouldSendPushForNotification(type) {
  return PUSH_NOTIFICATION_TYPES.has(type);
}

async function sendPushForNotification(notification) {
  let webpush;
  try {
    webpush = await configureWebPush();
    if (!webpush || !shouldSendPushForNotification(notification?.type)) return;
  } catch (error) {
    console.error("Browser push configuration is invalid:", error.message);
    return;
  }

  try {
    const { PushSubscription } = require("../models");
    const subscriptions = await PushSubscription.findAll({ where: { userId: notification.userId } });
    const payload = JSON.stringify({
      id: notification.id,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      link: notification.link,
      tag: notification.dedupeKey || `notification-${notification.id}`,
    });

    await Promise.all(subscriptions.map(async (subscription) => {
      try {
        await webpush.sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          expirationTime: subscription.expirationTime,
        }, payload, { TTL: 60 * 60 * 24 });
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await subscription.destroy();
          return;
        }
        console.error("Browser push delivery failed:", error.statusCode || error.message);
      }
    }));
  } catch (error) {
    console.error("Unable to send browser push notification:", error.message);
  }
}

module.exports = { sendPushForNotification, shouldSendPushForNotification, vapidPublicKey };
