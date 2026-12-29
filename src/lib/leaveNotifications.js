const db = require("../models");
const { dispatchMultiChannelAlert, sendEmailChannel, logDelivery } = require("./notificationDispatcher");

const { AttendancePreference } = db;

/**
 * Sends in-app external alerts and the configured LEAVE_NOTIFICATION_EMAIL
 * when a leave application is submitted (manually or via birthday auto-apply).
 */
async function notifyLeaveSubmitted({ applicant, leave, recipients = [], settings }) {
  const tasks = [];
  const leaveType = String(leave.leaveType || "PERSONAL");
  const durationType = String(leave.durationType || "FULL_DAY");
  const startDate = String(leave.startDate);
  const endDate = String(leave.endDate);

  if (recipients.length) {
    tasks.push(
      ...recipients.map(async (recipient) => {
        const pref = await AttendancePreference.findByPk(recipient.id, { raw: true });
        return dispatchMultiChannelAlert({
          user: recipient,
          pref,
          settings,
          eventType: "leave_request",
          title: "Leave application submitted",
          message: `${applicant.name} applied for ${leave.totalDays} day(s) of ${leaveType.toLowerCase()} leave (${startDate} to ${endDate}).`,
          link: "/dashboard/team-attendance",
          dedupeKey: `leave-request-ext:${leave.id}:${recipient.id}`,
          channels: ["EMAIL", "WHATSAPP"],
        });
      })
    );
  }

  const leaveAdminEmails = String(
    process.env.LEAVE_NOTIFICATION_EMAIL || process.env.WORK_REPORT_EMAIL || ""
  )
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const recipientEmails = new Set(
    recipients.map((r) => String(r.email || "").trim().toLowerCase()).filter(Boolean)
  );

  const applicantEmail = String(applicant.email || "").trim();
  const applicantPosition = applicant.position || "Member";
  const applicantDepartment = applicant.department || "General";
  const dynamicFrom = applicantEmail ? `${applicant.name} (${applicantPosition}) <${applicantEmail}>` : null;
  const leaveSubject = `[TaskManager] Leave Application · ${applicant.name} (${leave.totalDays}d ${leaveType})`;
  const leaveReviewUrl = `${(process.env.APP_URL || process.env.FRONTEND_URL || "").replace(/\/+$/, "")}/dashboard/team-attendance`;

  const leaveText = [
    `Dear ${process.env.WORK_REPORT_ADMIN_NAME || "Kanika Mam"},`,
    ``,
    `I hope you are doing well.`,
    ``,
    `I have submitted a leave application for your review. The details are as follows:`,
    ``,
    `Employee: ${applicant.name} (${applicantPosition} · ${applicantDepartment})`,
    `Email: ${applicantEmail || "N/A"}`,
    `Leave Type: ${leaveType}`,
    `Duration: ${durationType}`,
    `Dates: ${startDate} to ${endDate} (${leave.totalDays} day(s))`,
    `Reason: ${leave.reason || "No reason provided"}`,
    ``,
    `You can review the request in Team Attendance:`,
    leaveReviewUrl,
    ``,
    `I kindly request you to review and approve my leave.`,
    ``,
    `Thank you.`,
    ``,
    `Best regards,`,
    `${applicant.name}`,
    `${applicantPosition}, ${applicantDepartment}`,
  ].join("\n");

  for (const targetEmail of leaveAdminEmails) {
    if (recipientEmails.has(targetEmail.toLowerCase())) continue;
    tasks.push(
      (async () => {
        const emailOutcome = await sendEmailChannel({
          to: targetEmail,
          from: dynamicFrom,
          replyTo: applicantEmail || null,
          subject: leaveSubject,
          text: leaveText,
        });
        await logDelivery({
          userId: applicant.id,
          channel: "EMAIL",
          eventType: "leave_request",
          recipient: targetEmail,
          subject: leaveSubject,
          message: leaveText,
          status: emailOutcome.status,
          errorMessage: emailOutcome.error || null,
          dedupeKey: `leave-request-admin:${leave.id}:${targetEmail.toLowerCase()}`,
          metadata: {
            leaveId: leave.id,
            userId: applicant.id,
            from: applicantEmail || undefined,
            leaveType,
            startDate,
            endDate,
            totalDays: leave.totalDays,
          },
        });
      })()
    );
  }

  if (tasks.length) {
    await Promise.allSettled(tasks).catch((err) =>
      console.error("Leave apply external alert failed:", err.message)
    );
  }
}

module.exports = {
  notifyLeaveSubmitted,
};
