const nodemailer = require("nodemailer");
const { Op } = require("sequelize");
const db = require("../models");

function loadSmtpAccountsMap() {
  const raw = String(process.env.SMTP_ACCOUNTS_JSON || process.env.WORK_REPORT_SMTP_ACCOUNTS || "").trim();
  const accounts = new Map();
  if (!raw) return accounts;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [email, pass] of Object.entries(parsed)) {
        const normalizedEmail = String(email || "").trim().toLowerCase();
        const normalizedPass = String(pass || "").trim();
        if (normalizedEmail && normalizedPass) {
          accounts.set(normalizedEmail, normalizedPass);
        }
      }
    }
  } catch (err) {
    console.error("Invalid SMTP_ACCOUNTS_JSON:", err.message);
  }
  return accounts;
}

function isEmailTransportConfigured() {
  const user = String(process.env.SMTP_USER || "").trim();
  const pass = String(process.env.SMTP_PASS || "").trim();
  return Boolean(
    String(process.env.EMAIL_WEBHOOK_URL || "").trim() ||
    String(process.env.RESEND_API_KEY || "").trim() ||
    (user && pass) ||
    loadSmtpAccountsMap().size > 0
  );
}

function mailboxOf(value) {
  const text = String(value || "").trim();
  const match = text.match(/<([^>]+)>/);
  return (match ? match[1] : text).trim().toLowerCase();
}

function resolveSmtpCredentials(requestedFrom = null) {
  const requestedMailbox = mailboxOf(requestedFrom);
  if (requestedMailbox) {
    const accounts = loadSmtpAccountsMap();
    if (accounts.has(requestedMailbox)) {
      return { user: requestedMailbox, pass: accounts.get(requestedMailbox) };
    }
  }
  return {
    user: String(process.env.SMTP_USER || "").trim(),
    pass: String(process.env.SMTP_PASS || "").trim(),
  };
}

function resolveFromAddress(requestedFrom, activeSmtpUser = null) {
  const smtpUser = String(activeSmtpUser || process.env.SMTP_USER || "").trim();
  const configuredFrom = String(process.env.EMAIL_FROM || "").trim();
  const fallback = configuredFrom || (smtpUser ? `TaskManager <${smtpUser}>` : "");
  const requested = String(requestedFrom || "").trim();
  if (!requested) return fallback;

  const requestedMailbox = mailboxOf(requested);
  const allowed = new Set([mailboxOf(smtpUser), mailboxOf(configuredFrom)].filter(Boolean));
  if (!requestedMailbox || !allowed.size || allowed.has(requestedMailbox)) return requested;

  const sender = smtpUser || mailboxOf(configuredFrom);
  const display = requested.replace(/<[^>]*>/g, "").replace(/["<>]/g, "").trim() || "TaskManager";
  return `"${display}" <${sender}>`;
}

function blockingEmailStatuses() {
  return isEmailTransportConfigured() ? ["SENT"] : ["SENT", "SIMULATED"];
}

function normalizeSmtpPass(raw) {
  const value = String(raw || "").trim();
  const host = String(process.env.SMTP_HOST || "smtp.gmail.com").trim().toLowerCase();
  if (host.includes("gmail.com") || host.includes("google")) {
    return value.replace(/[\s-]+/g, "");
  }
  return value;
}

function createSmtpTransporter(credentials = null) {
  const user = String(credentials?.user ?? process.env.SMTP_USER ?? "").trim();
  const pass = normalizeSmtpPass(credentials?.pass ?? process.env.SMTP_PASS);
  if (!user || !pass) return null;

  const host = String(process.env.SMTP_HOST || "smtp.gmail.com").trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE !== undefined
    ? String(process.env.SMTP_SECURE).toLowerCase() === "true"
    : port === 465;

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}

async function logDelivery({
  userId = null,
  channel,
  eventType,
  recipient,
  subject = null,
  message,
  status,
  errorMessage = null,
  dedupeKey = null,
  metadata = null,
  transaction = null,
}) {
  if (!db.NotificationLog) return null;
  try {
    return await db.NotificationLog.create(
      {
        userId,
        channel,
        eventType,
        recipient: String(recipient || "").slice(0, 191),
        subject: subject ? String(subject).slice(0, 255) : null,
        message: String(message || ""),
        status,
        errorMessage: errorMessage ? String(errorMessage).slice(0, 500) : null,
        dedupeKey: dedupeKey ? String(dedupeKey).slice(0, 191) : null,
        metadata: metadata ? JSON.stringify(metadata) : null,
      },
      transaction ? { transaction } : undefined
    );
  } catch (err) {
    console.error("Failed to persist NotificationLog:", err.message);
    return null;
  }
}

async function sendEmailChannel({ to, subject, text, html, from = null, replyTo = null }) {
  if (!to) return { status: "SKIPPED", error: "Missing recipient email." };

  const smtpCreds = resolveSmtpCredentials(from);
  const fromAddress = resolveFromAddress(from, smtpCreds.user);
  const errors = [];

  const webhookUrl = process.env.EMAIL_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const resp = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.EMAIL_WEBHOOK_SECRET
            ? { Authorization: `Bearer ${process.env.EMAIL_WEBHOOK_SECRET}` }
            : {}),
        },
        body: JSON.stringify({ to, subject, text, html, from: fromAddress, ...(replyTo ? { replyTo } : {}) }),
      });
      if (resp.ok) return { status: "SENT" };
      errors.push(`Email webhook returned HTTP ${resp.status}`);
    } catch (error) {
      errors.push(error.message);
    }
  }

  const resendKey = process.env.RESEND_API_KEY;
  if (resendKey) {
    try {
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendKey}`,
        },
        body: JSON.stringify({
          from: fromAddress || "TaskManager HR <noreply@taskmanager.local>",
          to: [to],
          subject,
          text,
          ...(replyTo ? { reply_to: replyTo } : {}),
          ...(html ? { html } : {}),
        }),
      });
      if (resp.ok) return { status: "SENT" };
      const body = await resp.text();
      errors.push(`Resend HTTP ${resp.status}: ${body.slice(0, 180)}`);
    } catch (error) {
      errors.push(error.message);
    }
  }

  const transporter = createSmtpTransporter(smtpCreds);
  if (transporter) {
    try {
      await transporter.sendMail({
        from: fromAddress,
        to,
        subject,
        text,
        ...(replyTo ? { replyTo } : {}),
        ...(html ? { html } : {}),
      });
      return { status: "SENT" };
    } catch (error) {
      errors.push(error.message);
    }
  }

  if (errors.length) {
    return { status: "FAILED", error: errors.join(" | ").slice(0, 500) };
  }

  return {
    status: "SIMULATED",
    error: "No SMTP, EMAIL_WEBHOOK_URL, or RESEND_API_KEY configured; alert logged for audit.",
  };
}

async function sendWhatsappChannel({ to, message }) {
  if (!to) return { status: "SKIPPED", error: "Missing WhatsApp number." };
  const cleanedPhone = String(to).replace(/[^\d+]/g, "");

  const webhookUrl = process.env.WHATSAPP_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const resp = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.WHATSAPP_WEBHOOK_SECRET
            ? { Authorization: `Bearer ${process.env.WHATSAPP_WEBHOOK_SECRET}` }
            : {}),
        },
        body: JSON.stringify({ to: cleanedPhone, message }),
      });
      if (!resp.ok) {
        return { status: "FAILED", error: `WhatsApp webhook returned HTTP ${resp.status}` };
      }
      return { status: "SENT" };
    } catch (error) {
      return { status: "FAILED", error: error.message };
    }
  }

  // Meta WhatsApp Cloud API
  const waToken = process.env.WHATSAPP_TOKEN;
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (waToken && waPhoneId) {
    try {
      const resp = await fetch(`https://graph.facebook.com/v20.0/${waPhoneId}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${waToken}`,
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: cleanedPhone.replace(/^\+/, ""),
          type: "text",
          text: { body: message },
        }),
      });
      if (!resp.ok) {
        const body = await resp.text();
        return { status: "FAILED", error: `Meta WA HTTP ${resp.status}: ${body.slice(0, 180)}` };
      }
      return { status: "SENT" };
    } catch (error) {
      return { status: "FAILED", error: error.message };
    }
  }

  // Twilio WhatsApp REST API
  const twilioSid = process.env.TWILIO_ACCOUNT_SID;
  const twilioToken = process.env.TWILIO_AUTH_TOKEN;
  const twilioFrom = process.env.TWILIO_WHATSAPP_FROM;
  if (twilioSid && twilioToken && twilioFrom) {
    try {
      const form = new URLSearchParams({
        From: twilioFrom.startsWith("whatsapp:") ? twilioFrom : `whatsapp:${twilioFrom}`,
        To: cleanedPhone.startsWith("whatsapp:") ? cleanedPhone : `whatsapp:${cleanedPhone}`,
        Body: message,
      });
      const auth = Buffer.from(`${twilioSid}:${twilioToken}`).toString("base64");
      const resp = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
        }
      );
      if (!resp.ok) {
        const body = await resp.text();
        return { status: "FAILED", error: `Twilio WA HTTP ${resp.status}: ${body.slice(0, 180)}` };
      }
      return { status: "SENT" };
    } catch (error) {
      return { status: "FAILED", error: error.message };
    }
  }

  return {
    status: "SIMULATED",
    error: "No WHATSAPP_WEBHOOK_URL, Meta WA, or Twilio credentials configured; alert logged for audit.",
  };
}

/**
 * Dispatch an alert to a user across In-App, Email, and WhatsApp channels
 * respecting workspace settings and per-user preferences.
 */
async function dispatchMultiChannelAlert({
  user,
  pref = null,
  settings = null,
  eventType,
  title,
  message,
  link = "/dashboard/attendance",
  dedupeKey = null,
  channels = ["IN_APP", "EMAIL", "WHATSAPP"],
  metadata = null,
  transaction = null,
}) {
  const results = [];
  const userId = user?.id || null;

  // 1. In-App Notification
  if (channels.includes("IN_APP") && userId && pref?.notifyInApp !== false) {
    let created = false;
    try {
      if (dedupeKey) {
        const [, wasCreated] = await db.Notification.findOrCreate({
          where: { userId, dedupeKey },
          defaults: { userId, type: eventType, title, message: message.slice(0, 500), link, dedupeKey },
          transaction,
        });
        created = wasCreated;
      } else {
        await db.Notification.create(
          {
            userId,
            type: eventType,
            title,
            message: message.slice(0, 500),
            link,
            dedupeKey: `${eventType}:${userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          },
          transaction ? { transaction } : undefined
        );
        created = true;
      }
      if (created) {
        await logDelivery({
          userId,
          channel: "IN_APP",
          eventType,
          recipient: user.email || `user:${userId}`,
          subject: title,
          message,
          status: "SENT",
          dedupeKey,
          metadata,
          transaction,
        });
      }
      results.push({ channel: "IN_APP", status: created ? "SENT" : "DEDUPED" });
    } catch (err) {
      results.push({ channel: "IN_APP", status: "FAILED", error: err.message });
    }
  }

  // 2. Email Channel
  const emailAllowed =
    channels.includes("EMAIL") &&
    settings?.emailNotificationsEnabled !== false &&
    pref?.notifyEmail !== false &&
    Boolean(user?.email);

  if (emailAllowed) {
    let alreadyLogged = false;
    if (dedupeKey && db.NotificationLog) {
      const existing = await db.NotificationLog.findOne({
        where: {
          channel: "EMAIL",
          dedupeKey,
          status: { [Op.in]: blockingEmailStatuses() },
        },
        attributes: ["id"],
        transaction,
      });
      alreadyLogged = Boolean(existing);
    }
    if (!alreadyLogged) {
      const outcome = await sendEmailChannel({
        to: user.email,
        subject: title,
        text: message,
      });
      await logDelivery({
        userId,
        channel: "EMAIL",
        eventType,
        recipient: user.email,
        subject: title,
        message,
        status: outcome.status,
        errorMessage: outcome.error || null,
        dedupeKey,
        metadata,
        transaction,
      });
      results.push({ channel: "EMAIL", ...outcome });
    }
  }

  // 3. WhatsApp Channel
  const whatsappNumber = pref?.whatsappNumber || user?.whatsappNumber || null;
  const whatsappAllowed =
    channels.includes("WHATSAPP") &&
    Boolean(settings?.whatsappNotificationsEnabled) &&
    pref?.notifyWhatsapp !== false &&
    Boolean(whatsappNumber);

  if (whatsappAllowed) {
    let alreadyLogged = false;
    if (dedupeKey && db.NotificationLog) {
      const existing = await db.NotificationLog.findOne({
        where: { channel: "WHATSAPP", dedupeKey },
        attributes: ["id"],
        transaction,
      });
      alreadyLogged = Boolean(existing);
    }
    if (!alreadyLogged) {
      const outcome = await sendWhatsappChannel({
        to: whatsappNumber,
        message: `*${title}*\n${message}`,
      });
      await logDelivery({
        userId,
        channel: "WHATSAPP",
        eventType,
        recipient: whatsappNumber,
        subject: title,
        message,
        status: outcome.status,
        errorMessage: outcome.error || null,
        dedupeKey,
        metadata,
        transaction,
      });
      results.push({ channel: "WHATSAPP", ...outcome });
    }
  }

  return results;
}

module.exports = {
  logDelivery,
  sendEmailChannel,
  sendWhatsappChannel,
  dispatchMultiChannelAlert,
  isEmailTransportConfigured,
  blockingEmailStatuses,
  resolveFromAddress,
  resolveSmtpCredentials,
};
