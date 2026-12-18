const { Op } = require("sequelize");
const db = require("../models");
const {
  DEFAULT_SETTINGS,
  formatDateInTimezone,
  formatTimeInTimezone,
  isWorkingDay,
  monthRange,
} = require("./attendanceHelpers");
const { buildDailyHrDigest } = require("./hrDigest");
const { sendEmailChannel, logDelivery, blockingEmailStatuses } = require("./notificationDispatcher");

const TERMINAL_TASK_STATUSES = new Set(["Completed", "DONE"]);
const TERMINAL_TICKET_STATUSES = new Set(["Resolved", "Closed", "DONE"]);

const PRIORITY_RANK = {
  URGENT: 0,
  P0: 0,
  HIGH: 1,
  P1: 1,
  MEDIUM: 2,
  P2: 2,
  LOW: 3,
};

/* -------------------------------------------------------------------------- */
/*  Branding & themes (all configurable through environment variables)        */
/* -------------------------------------------------------------------------- */

function getBrand() {
  return {
    name: process.env.COMPANY_NAME || "TaskManager",
    logoUrl: process.env.COMPANY_LOGO_URL || "",
    appUrl: process.env.APP_URL || process.env.FRONTEND_URL || "",
    supportEmail: process.env.SUPPORT_EMAIL || "",
    adminName: process.env.WORK_REPORT_ADMIN_NAME || "",
  };
}

const REPORT_THEMES = {
  todo: {
    badge: "MORNING TO-DO REPORT",
    accent: "#2563eb",
    accentSoft: "#eff6ff",
    headerFrom: "#0f172a",
    cta: "Open Today's Plan",
    salutation: "Good morning",
  },
  eod: {
    badge: "DAY-END (EOD) REPORT",
    accent: "#0d9488",
    accentSoft: "#f0fdfa",
    headerFrom: "#0f172a",
    cta: "Review Day Summary",
    salutation: "Good evening",
  },
  monthly: {
    badge: "MONTHLY WORK REPORT",
    accent: "#4f46e5",
    accentSoft: "#eef2ff",
    headerFrom: "#0f172a",
    cta: "Open Full Dashboard",
    salutation: "Hello",
  },
};

/* -------------------------------------------------------------------------- */
/*  Generic helpers                                                           */
/* -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getWorkReportRecipients(recipientOverride = null) {
  const raw =
    recipientOverride ||
    process.env.WORK_REPORT_EMAIL ||
    process.env.SMTP_USER ||
    "";
  return [...new Set(
    String(raw)
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  )];
}

async function loadSettingsPlain() {
  const row = db.AttendanceSetting?.findOne
    ? await db.AttendanceSetting.findOne({ order: [["id", "ASC"]] })
    : null;
  return row?.get ? row.get({ plain: true }) : { ...DEFAULT_SETTINGS };
}

function toTzDate(value, timezone) {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  return formatDateInTimezone(dt, timezone);
}

function previousMonthString(dateStr) {
  const [y, m] = String(dateStr).slice(0, 7).split("-").map(Number);
  if (!y || !m) return new Date().toISOString().slice(0, 7);
  const dt = new Date(Date.UTC(y, m - 2, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(monthStr) {
  const [y, m] = String(monthStr).split("-").map(Number);
  if (!y || !m) return monthStr;
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function formatPrettyDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ""))) return String(dateStr || "");
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function comparePriority(a, b) {
  const rankA = PRIORITY_RANK[String(a.priority || "").toUpperCase()] ?? 9;
  const rankB = PRIORITY_RANK[String(b.priority || "").toUpperCase()] ?? 9;
  if (rankA !== rankB) return rankA - rankB;
  const dueA = a.dueDate || "9999-12-31";
  const dueB = b.dueDate || "9999-12-31";
  return dueA.localeCompare(dueB);
}

function diffDays(laterDateStr, earlierDateStr) {
  if (!laterDateStr || !earlierDateStr) return 0;
  const a = Date.parse(`${laterDateStr}T00:00:00Z`);
  const b = Date.parse(`${earlierDateStr}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((a - b) / 86400000));
}

function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function truncate(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
}

function isInProgress(item) {
  return String(item.status).toLowerCase().includes("progress") || item.status === "IN_REVIEW";
}

/* -------------------------------------------------------------------------- */
/*  Data normalisation                                                        */
/* -------------------------------------------------------------------------- */

function normalizeWorkItems(tasks, tickets, usersById, timezone) {
  const items = [];

  for (const t of tasks) {
    const assignee = usersById.get(Number(t.assignedTo)) || null;
    const isDone = TERMINAL_TASK_STATUSES.has(t.status);
    items.push({
      itemType: "task",
      id: t.id,
      code: `TASK-${t.id}`,
      title: t.title,
      description: t.description ? String(t.description).trim() : "",
      status: t.status,
      isDone,
      priority: t.priority || "Medium",
      progress: Number(t.progress ?? (isDone ? 100 : 0)),
      department: t.department || assignee?.department || "General",
      assigneeId: t.assignedTo ? Number(t.assignedTo) : null,
      assigneeName: assignee?.name || "Unassigned",
      resolverName: null,
      dueDate: toTzDate(t.dueDate, timezone),
      createdDate: toTzDate(t.createdAt, timezone),
      updatedDate: toTzDate(t.updatedAt, timezone),
      doneDate: isDone ? (toTzDate(t.completedAt, timezone) || toTzDate(t.updatedAt, timezone)) : null,
      note: isDone && t.completedBy ? `Completed by ${String(t.completedBy).trim()}` : "",
    });
  }

  for (const k of tickets) {
    const assignee = usersById.get(Number(k.assignedTo)) || null;
    const resolver = usersById.get(Number(k.resolvedBy)) || null;
    const isDone = TERMINAL_TICKET_STATUSES.has(k.status);
    items.push({
      itemType: "ticket",
      id: k.id,
      code: k.ticketId || `TKT-${k.id}`,
      title: k.title,
      description: k.description ? String(k.description).trim() : "",
      status: k.status,
      isDone,
      priority: k.priority || "P2",
      progress: Number(k.progress ?? (isDone ? 100 : 0)),
      department: k.department || assignee?.department || "General",
      assigneeId: k.assignedTo ? Number(k.assignedTo) : null,
      assigneeName: assignee?.name || "Unassigned",
      resolverName: resolver?.name || null,
      dueDate: toTzDate(k.deadline, timezone),
      createdDate: toTzDate(k.createdAt, timezone),
      updatedDate: toTzDate(k.updatedAt, timezone),
      doneDate: isDone ? (toTzDate(k.resolvedAt, timezone) || toTzDate(k.updatedAt, timezone)) : null,
      note: k.rootCause ? String(k.rootCause).trim() : "",
    });
  }

  return items;
}

/* -------------------------------------------------------------------------- */
/*  Email building blocks                                                     */
/* -------------------------------------------------------------------------- */

function renderPill(text, bg, color) {
  return `<span style="display:inline-block;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;line-height:1.3;background:${bg};color:${color};white-space:nowrap;">${escapeHtml(text)}</span>`;
}

function priorityColor(priority) {
  const key = String(priority || "").toUpperCase();
  if (key === "P0" || key === "URGENT") return "#dc2626";
  if (key === "P1" || key === "HIGH") return "#f59e0b";
  if (key === "P2" || key === "MEDIUM") return "#3b82f6";
  return "#94a3b8";
}

function priorityPill(priority) {
  const key = String(priority || "").toUpperCase();
  if (key === "P0" || key === "URGENT") return renderPill(priority, "#fee2e2", "#b91c1c");
  if (key === "P1" || key === "HIGH") return renderPill(priority, "#fef3c7", "#b45309");
  if (key === "P2" || key === "MEDIUM") return renderPill(priority, "#dbeafe", "#1d4ed8");
  return renderPill(priority || "Low", "#f1f5f9", "#475569");
}

function isOverdue(item, referenceDate) {
  return Boolean(!item.isDone && item.dueDate && referenceDate && item.dueDate < referenceDate);
}

function statusPill(item, referenceDate) {
  if (isOverdue(item, referenceDate)) {
    const days = diffDays(referenceDate, item.dueDate);
    return renderPill(`Overdue · ${days}d`, "#fee2e2", "#b91c1c");
  }
  if (item.isDone) return renderPill(item.status, "#dcfce7", "#15803d");
  if (isInProgress(item)) return renderPill(item.status, "#e0e7ff", "#4338ca");
  return renderPill(item.status, "#f1f5f9", "#334155");
}

function typePill(itemType) {
  return itemType === "ticket"
    ? renderPill("TICKET", "#fef2f2", "#991b1b")
    : renderPill("TASK", "#eff6ff", "#1e40af");
}

/** Email-safe horizontal progress bar (table based, works in Outlook). */
function renderProgressBar(percent, color = "#2563eb", height = 6) {
  const p = clampPercent(percent);
  const base = `font-size:0;line-height:0;height:${height}px;`;
  let cells;
  if (p <= 0) {
    cells = `<td style="${base}background:#e2e8f0;border-radius:99px;">&nbsp;</td>`;
  } else if (p >= 100) {
    cells = `<td style="${base}background:${color};border-radius:99px;">&nbsp;</td>`;
  } else {
    cells = `<td width="${p}%" style="${base}background:${color};border-radius:99px 0 0 99px;">&nbsp;</td><td width="${100 - p}%" style="${base}background:#e2e8f0;border-radius:0 99px 99px 0;">&nbsp;</td>`;
  }
  return `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:separate;"><tr>${cells}</tr></table>`;
}

function renderKpiStrip(cards) {
  const widthPct = `${Math.floor(100 / Math.max(1, cards.length))}%`;
  const cells = cards
    .map(
      (c) => `
      <td class="kpi" width="${widthPct}" valign="top" style="padding:6px;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background:#ffffff;border:1px solid #e2e8f0;border-top:4px solid ${c.accent || "#4f46e5"};border-radius:10px;">
          <tr>
            <td style="padding:14px 14px 12px 14px;">
              <div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#64748b;">${escapeHtml(c.label)}</div>
              <div style="font-size:28px;font-weight:800;color:#0f172a;margin:6px 0 3px 0;line-height:1.1;">${escapeHtml(c.value)}</div>
              <div style="font-size:12px;color:#64748b;line-height:1.35;">${escapeHtml(c.sub || "")}</div>
            </td>
          </tr>
        </table>
      </td>`
    )
    .join("");
  return `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin:0 0 12px 0;"><tr>${cells}</tr></table>`;
}

/** A headline "meter" card: label, big percentage and a progress bar. */
function renderMeter(meter, accent) {
  if (!meter) return "";
  const color = meter.color || accent;
  return `
    <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;margin:0 0 18px 0;">
      <tr>
        <td style="padding:14px 16px;">
          <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">
            <tr>
              <td style="font-size:12px;font-weight:700;color:#334155;">${escapeHtml(meter.label)}</td>
              <td align="right" style="font-size:18px;font-weight:800;color:${color};">${clampPercent(meter.percent)}%</td>
            </tr>
            <tr><td colspan="2" style="padding:8px 0 6px 0;">${renderProgressBar(meter.percent, color, 8)}</td></tr>
            <tr><td colspan="2" style="font-size:11.5px;color:#64748b;">${escapeHtml(meter.sub || "")}</td></tr>
          </table>
        </td>
      </tr>
    </table>`;
}

function renderItemRow(item, referenceDate) {
  const overdue = isOverdue(item, referenceDate);
  const barColor = overdue ? "#dc2626" : item.isDone ? "#16a34a" : "#2563eb";
  const ownerLine =
    item.resolverName && item.resolverName !== item.assigneeName
      ? `${escapeHtml(item.assigneeName)} · Resolved by ${escapeHtml(item.resolverName)}`
      : `${escapeHtml(item.assigneeName)} · ${escapeHtml(item.department)}`;
  const noteHtml = item.note
    ? `<div style="font-size:11.5px;color:#475569;margin-top:4px;line-height:1.4;">Note: ${escapeHtml(truncate(item.note, 120))}</div>`
    : "";
  const dueLabel = item.dueDate ? formatPrettyDate(item.dueDate) : "No due date";

  return `
    <tr>
      <td style="padding:0;border-top:1px solid #e2e8f0;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">
          <tr>
            <td width="4" style="width:4px;background:${priorityColor(item.priority)};font-size:0;line-height:0;">&nbsp;</td>
            <td class="stack" valign="top" style="padding:12px 14px;">
              <div style="margin-bottom:5px;">
                ${typePill(item.itemType)}
                <span style="font-size:11px;font-family:Consolas,Monaco,monospace;color:#475569;font-weight:700;margin-left:6px;">${escapeHtml(item.code)}</span>
              </div>
              <div style="font-size:13.5px;font-weight:700;color:#0f172a;line-height:1.35;">${escapeHtml(item.title)}</div>
              <div style="font-size:12px;color:#64748b;margin-top:3px;">${ownerLine}</div>
              ${noteHtml}
              <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin-top:9px;">
                <tr>
                  <td>${renderProgressBar(item.progress, barColor, 6)}</td>
                  <td width="42" align="right" style="font-size:11.5px;font-weight:700;color:#334155;padding-left:8px;white-space:nowrap;">${clampPercent(item.progress)}%</td>
                </tr>
              </table>
            </td>
            <td class="stack stack-right" width="170" valign="top" align="right" style="padding:12px 14px 12px 0;">
              <div>${statusPill(item, referenceDate)}</div>
              <div style="font-size:11.5px;color:#64748b;margin-top:6px;white-space:nowrap;">Due: ${escapeHtml(dueLabel)}</div>
              <div style="margin-top:6px;">${priorityPill(item.priority)}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

function renderSectionHeader(title, count, accent) {
  const badge =
    count != null
      ? `<span style="display:inline-block;margin-left:8px;padding:2px 9px;border-radius:999px;background:${accent};color:#ffffff;font-size:11px;font-weight:700;">${count}</span>`
      : "";
  return `
    <tr>
      <td style="padding:12px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;border-left:4px solid ${accent};">
        <span style="font-size:14px;font-weight:800;color:#0f172a;">${escapeHtml(title)}</span>${badge}
      </td>
    </tr>`;
}

function renderItemsTable({ title, items, emptyMessage, referenceDate, maxRows = 30, accent = "#0f172a" }) {
  const shown = items.slice(0, maxRows);
  const extraCount = Math.max(0, items.length - shown.length);

  const bodyHtml = shown.length
    ? shown.map((item) => renderItemRow(item, referenceDate)).join("")
    : `<tr><td style="padding:18px;text-align:center;color:#64748b;font-size:13px;border-top:1px solid #e2e8f0;">${escapeHtml(emptyMessage)}</td></tr>`;

  const footer =
    extraCount > 0
      ? `<tr><td style="padding:10px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#475569;">+ ${extraCount} more item(s) available inside TaskManager.</td></tr>`
      : "";

  return `
    <div style="margin-bottom:18px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        ${renderSectionHeader(title, items.length, accent)}
        ${bodyHtml}
        ${footer}
      </table>
    </div>`;
}

function renderSummaryTable({ title, headers, rows, emptyMessage, accent = "#0f172a", alertColumns = [] }) {
  const thHtml = headers
    .map(
      (h, idx) =>
        `<th align="${idx <= 1 ? "left" : "right"}" style="padding:9px 12px;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#475569;">${escapeHtml(h)}</th>`
    )
    .join("");

  const bodyHtml = rows.length
    ? rows
        .map((cells, rIdx) => {
          const bg = rIdx % 2 === 1 ? "#f8fafc" : "#ffffff";
          const tds = cells
            .map((val, cIdx) => {
              const alert = alertColumns.includes(cIdx) && Number(val) > 0;
              const color = cIdx === 0 ? "#0f172a" : alert ? "#b91c1c" : "#334155";
              const weight = cIdx === 0 || alert ? "700" : "400";
              return `<td align="${cIdx <= 1 ? "left" : "right"}" style="padding:9px 12px;border-top:1px solid #e2e8f0;font-size:12.5px;color:${color};font-weight:${weight};">${escapeHtml(val)}</td>`;
            })
            .join("");
          return `<tr style="background:${bg};">${tds}</tr>`;
        })
        .join("")
    : `<tr><td colspan="${headers.length}" style="padding:16px;text-align:center;color:#64748b;font-size:13px;border-top:1px solid #e2e8f0;">${escapeHtml(emptyMessage)}</td></tr>`;

  return `
    <div style="margin-bottom:18px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        <tr>
          <td colspan="${headers.length}" style="padding:12px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;border-left:4px solid ${accent};font-size:14px;font-weight:800;color:#0f172a;">${escapeHtml(title)}</td>
        </tr>
        <tr style="background:#f1f5f9;">${thHtml}</tr>
        ${bodyHtml}
      </table>
    </div>`;
}

function renderNarrativeCard({ greeting = "Dear Kanika Mam,", intro, items, closingName, accent }) {
  const listHtml = items.length
    ? `<ol style="margin:12px 0 14px 20px;padding:0;color:#1e293b;font-size:13.5px;line-height:1.6;">
        ${items
          .slice(0, 15)
          .map((item) => {
            const detail = item.description
              ? truncate(item.description, 160)
              : `${item.status} (${clampPercent(item.progress)}%)${item.dueDate ? ` · Due ${item.dueDate}` : ""}`;
            const ownerTag =
              item.assigneeName && item.assigneeName !== "Unassigned"
                ? ` <span style="color:#64748b;font-size:12px;">(${escapeHtml(item.assigneeName)})</span>`
                : "";
            return `<li style="margin-bottom:6px;"><strong>${escapeHtml(item.title)}:</strong> ${escapeHtml(detail)}${ownerTag}</li>`;
          })
          .join("")}
      </ol>
      ${items.length > 15 ? `<p style="margin:0 0 10px 0;font-size:12px;color:#64748b;">Showing top 15 of ${items.length} items by priority.</p>` : ""}`
    : `<p style="margin:10px 0 14px 0;font-size:13px;color:#64748b;">No pending items for this period.</p>`;

  return `
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-left:4px solid ${accent};border-radius:10px;padding:18px 20px;margin-bottom:16px;font-size:13.5px;line-height:1.6;color:#1e293b;">
      <p style="margin:0 0 10px 0;font-weight:700;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 10px 0;">I hope you are doing well.</p>
      <p style="margin:0 0 6px 0;">${escapeHtml(intro)}</p>
      ${listHtml}
      <p style="margin:14px 0 0 0;">Thanks &amp; Regards,<br /><strong>${escapeHtml(closingName)}</strong></p>
    </div>`;
}

function renderCtaButton(label, url, accent) {
  if (!url) return "";
  return `
    <table cellpadding="0" cellspacing="0" border="0" role="presentation" align="center" style="margin:6px auto 18px auto;">
      <tr>
        <td align="center" bgcolor="${accent}" style="border-radius:8px;">
          <a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:12px 28px;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:8px;background:${accent};">${escapeHtml(label)} &rarr;</a>
        </td>
      </tr>
    </table>`;
}

function renderEmailDocument({
  type = "todo",
  title,
  subtitle,
  summaryNote,
  preheader = "",
  narrativeHtml = "",
  meter = null,
  kpiCards,
  sectionsHtml,
  timezone,
  generatedAt = "",
}) {
  const theme = REPORT_THEMES[type] || REPORT_THEMES.todo;
  const brand = getBrand();

  const logoHtml = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${escapeHtml(brand.name)}" height="30" style="display:block;height:30px;max-width:180px;border:0;" />`
    : `<span style="font-size:16px;font-weight:800;color:#ffffff;letter-spacing:0.02em;">${escapeHtml(brand.name)}</span>`;

  const summaryHtml = summaryNote
    ? `<tr>
        <td style="padding:16px 20px 0 20px;">
          <div style="padding:12px 14px;border-radius:8px;background:${theme.accentSoft};border-left:4px solid ${theme.accent};font-size:13px;color:#0f172a;line-height:1.5;">
            <strong style="color:${theme.accent};">Highlights:</strong> ${escapeHtml(summaryNote)}
          </div>
        </td>
      </tr>`
    : "";

  const supportLine = brand.supportEmail
    ? ` · Need help? <a href="mailto:${escapeHtml(brand.supportEmail)}" style="color:${theme.accent};text-decoration:none;">${escapeHtml(brand.supportEmail)}</a>`
    : "";

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin:0; padding:0; -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
    table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; }
    img { -ms-interpolation-mode:bicubic; }
    @media only screen and (max-width:620px) {
      .container { width:100% !important; border-radius:0 !important; }
      .kpi { display:block !important; width:100% !important; box-sizing:border-box; }
      .stack { display:block !important; width:100% !important; box-sizing:border-box; }
      .stack-right { text-align:left !important; padding:0 14px 12px 14px !important; }
      .hero-title { font-size:19px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#e9eef5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px;">${escapeHtml(preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
  <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background:#e9eef5;padding:24px 10px;">
    <tr>
      <td align="center">
        <table class="container" width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="max-width:780px;background:#f8fafc;border-radius:14px;overflow:hidden;border:1px solid #cbd5e1;">
          <tr>
            <td style="height:5px;line-height:5px;font-size:0;background:${theme.accent};">&nbsp;</td>
          </tr>
          <tr>
            <td style="background:${theme.headerFrom};padding:20px 24px 22px 24px;color:#ffffff;">
              <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">
                <tr>
                  <td align="left" valign="middle">${logoHtml}</td>
                  <td align="right" valign="middle" style="font-size:12px;color:#94a3b8;">${escapeHtml(generatedAt)}</td>
                </tr>
              </table>
              <div style="margin-top:18px;">
                <span style="display:inline-block;padding:4px 11px;border-radius:999px;background:${theme.accent};color:#ffffff;font-size:10.5px;font-weight:800;letter-spacing:0.08em;">${escapeHtml(theme.badge)}</span>
              </div>
              <div class="hero-title" style="font-size:23px;font-weight:800;line-height:1.25;color:#ffffff;margin-top:10px;">${escapeHtml(title)}</div>
              <div style="font-size:13px;color:#cbd5e1;margin-top:5px;line-height:1.45;">${escapeHtml(subtitle)}</div>
            </td>
          </tr>
          ${summaryHtml}
          <tr>
            <td style="padding:18px 20px 6px 20px;">
              ${narrativeHtml}
              ${renderKpiStrip(kpiCards)}
              ${renderMeter(meter, theme.accent)}
              ${sectionsHtml}
              ${renderCtaButton(theme.cta, brand.appUrl, theme.accent)}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px 20px 24px;border-top:1px solid #e2e8f0;background:#ffffff;font-size:11.5px;line-height:1.6;color:#64748b;text-align:center;">
              Sent automatically by <strong style="color:#334155;">${escapeHtml(brand.name)}</strong> · Timezone: ${escapeHtml(timezone)} · Tasks &amp; Tickets Summary${supportLine}<br />
              <span style="color:#94a3b8;">This is an automated report. Please do not reply to this email.</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildTextLines(heading, kpis, sections) {
  const lines = [heading, "", "Summary:"];
  for (const k of kpis) {
    lines.push(`- ${k.label}: ${k.value}${k.sub ? ` (${k.sub})` : ""}`);
  }
  for (const sec of sections) {
    lines.push("", `${sec.title} (${sec.items.length}):`);
    if (!sec.items.length) {
      lines.push(`  ${sec.emptyMessage}`);
      continue;
    }
    for (const item of sec.items.slice(0, 25)) {
      lines.push(
        `  • [${item.code}] ${item.title} — ${item.assigneeName} | ${item.priority} | ${item.status} (${item.progress}%)${item.dueDate ? ` | Due ${item.dueDate}` : ""}`
      );
    }
  }
  const brand = getBrand();
  if (brand.appUrl) lines.push("", `Open ${brand.name}: ${brand.appUrl}`);
  return lines.join("\n");
}

function generatedStamp(timezone) {
  const now = new Date();
  return `${formatDateInTimezone(now, timezone)} ${formatTimeInTimezone(now, timezone).slice(0, 5)}`;
}

/* -------------------------------------------------------------------------- */
/*  Aggregations                                                              */
/* -------------------------------------------------------------------------- */

function summarizeByMember(items, dateStr) {
  const map = new Map();
  for (const item of items) {
    const key = item.assigneeName || "Unassigned";
    if (!map.has(key)) {
      map.set(key, {
        name: key,
        department: item.department || "General",
        openTasks: 0,
        openTickets: 0,
        dueToday: 0,
        overdue: 0,
        doneToday: 0,
        inProgress: 0,
      });
    }
    const row = map.get(key);
    if (!item.isDone) {
      if (item.itemType === "task") row.openTasks += 1;
      else row.openTickets += 1;
      if (item.dueDate && item.dueDate === dateStr) row.dueToday += 1;
      if (item.dueDate && item.dueDate < dateStr) row.overdue += 1;
      if (isInProgress(item)) row.inProgress += 1;
    } else if (item.doneDate === dateStr) {
      row.doneToday += 1;
    }
  }
  return [...map.values()];
}

async function loadRawWorkspaceItems(timezone, userId = null) {
  const [tasks, tickets, users] = await Promise.all([
    db.Task.findAll({
      attributes: [
        "id",
        "title",
        "description",
        "status",
        "priority",
        "progress",
        "department",
        "assignedTo",
        "dueDate",
        "completedBy",
        "completedAt",
        "createdAt",
        "updatedAt",
      ],
      raw: true,
    }),
    db.Ticket.findAll({
      attributes: [
        "id",
        "ticketId",
        "title",
        "description",
        "status",
        "priority",
        "progress",
        "department",
        "assignedTo",
        "resolvedBy",
        "rootCause",
        "deadline",
        "resolvedAt",
        "createdAt",
        "updatedAt",
      ],
      raw: true,
    }),
    db.User.findAll({
      attributes: ["id", "name", "department", "position"],
      raw: true,
    }),
  ]);

  const usersById = new Map(users.map((u) => [Number(u.id), u]));
  const items = normalizeWorkItems(tasks, tickets, usersById, timezone);
  if (userId != null) {
    const targetId = Number(userId);
    return items.filter((item) => item.assigneeId === targetId);
  }
  return items;
}

/* -------------------------------------------------------------------------- */
/*  Report builders                                                           */
/* -------------------------------------------------------------------------- */

async function buildTodoReport({ targetDate = null, settings: providedSettings = null, userId = null, userName = null } = {}) {
  const settings = providedSettings || (await loadSettingsPlain());
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const dateStr = targetDate || formatDateInTimezone(new Date(), tz);
  const brand = getBrand();
  const theme = REPORT_THEMES.todo;
  const items = await loadRawWorkspaceItems(tz, userId);

  const openItems = items.filter((item) => !item.isDone).sort(comparePriority);
  const openTasks = openItems.filter((item) => item.itemType === "task");
  const openTickets = openItems.filter((item) => item.itemType === "ticket");
  const overdueItems = openItems.filter((item) => item.dueDate && item.dueDate < dateStr);
  const dueTodayItems = openItems.filter((item) => item.dueDate && item.dueDate === dateStr);
  const backlogItems = openItems.filter((item) => !item.dueDate || item.dueDate > dateStr);

  const memberRows = summarizeByMember(openItems, dateStr)
    .sort((a, b) => b.overdue - a.overdue || b.dueToday - a.dueToday || (b.openTasks + b.openTickets) - (a.openTasks + a.openTickets))
    .map((m) => [m.name, m.department, m.openTasks, m.openTickets, m.dueToday, m.overdue]);

  const kpiCards = [
    {
      label: "Open Tasks",
      value: openTasks.length,
      sub: `${openTasks.filter(isInProgress).length} in progress`,
      accent: "#2563eb",
    },
    {
      label: "Open Tickets",
      value: openTickets.length,
      sub: `${openTickets.filter(isInProgress).length} in progress`,
      accent: "#7c3aed",
    },
    {
      label: "Due Today",
      value: dueTodayItems.length,
      sub: "Tasks & tickets due today",
      accent: "#d97706",
    },
    {
      label: "Overdue",
      value: overdueItems.length,
      sub: overdueItems.length ? "Needs immediate attention" : "All on schedule",
      accent: overdueItems.length ? "#dc2626" : "#16a34a",
    },
  ];

  // Share of open work that is on schedule (not overdue)
  const onTrackPct = openItems.length
    ? ((openItems.length - overdueItems.length) / openItems.length) * 100
    : 100;
  const meter = {
    label: "On-Track Work",
    percent: onTrackPct,
    sub: `${openItems.length - overdueItems.length} of ${openItems.length} open item(s) are within their deadline`,
    color: overdueItems.length ? "#f59e0b" : "#16a34a",
  };

  const sectionsHtml = [
    renderItemsTable({
      title: "Overdue Tasks & Tickets",
      items: overdueItems,
      emptyMessage: "Great! No overdue tasks or tickets right now.",
      referenceDate: dateStr,
      accent: "#dc2626",
    }),
    renderItemsTable({
      title: `Due Today (${formatPrettyDate(dateStr)})`,
      items: dueTodayItems,
      emptyMessage: "No tasks or tickets have a deadline due today.",
      referenceDate: dateStr,
      accent: "#d97706",
    }),
    renderItemsTable({
      title: "Active Backlog / In Progress",
      items: backlogItems,
      emptyMessage: "No upcoming backlog items open.",
      referenceDate: dateStr,
      maxRows: 20,
      accent: "#2563eb",
    }),
    renderSummaryTable({
      title: "Team To-Do Workload Summary",
      headers: ["Assignee", "Department", "Open Tasks", "Open Tickets", "Due Today", "Overdue"],
      rows: memberRows,
      emptyMessage: "No open tasks or tickets assigned.",
      accent: "#0f172a",
      alertColumns: [5],
    }),
  ].join("");

  const narrativeHtml = renderNarrativeCard({
    greeting: `Dear ${brand.adminName || "Kanika Mam"},`,
    intro: userName ? "Please find below my work plan for today:" : "Please find below the team work plan for today:",
    items: openItems,
    closingName: userName || `${brand.name} Team`,
    accent: theme.accent,
  });

  const subject = `[${brand.name}] Morning To-Do Report (${dateStr}) · ${dueTodayItems.length} Due Today, ${overdueItems.length} Overdue`;
  const summaryNote = `${overdueItems.length} overdue item(s) and ${dueTodayItems.length} item(s) due today need attention first.`;
  const html = renderEmailDocument({
    type: "todo",
    title: `Daily To-Do Plan · ${formatPrettyDate(dateStr)}`,
    subtitle: `${openItems.length} total active items across Tasks & Tickets`,
    summaryNote,
    preheader: `${dueTodayItems.length} due today · ${overdueItems.length} overdue · ${openItems.length} active items`,
    narrativeHtml,
    meter,
    kpiCards,
    sectionsHtml,
    timezone: tz,
    generatedAt: generatedStamp(tz),
  });
  const text = buildTextLines(subject, kpiCards, [
    { title: "Overdue Tasks & Tickets", items: overdueItems, emptyMessage: "None" },
    { title: "Due Today", items: dueTodayItems, emptyMessage: "None" },
    { title: "Active Backlog", items: backlogItems, emptyMessage: "None" },
  ]);

  return {
    type: "todo",
    periodKey: dateStr,
    subject,
    html,
    text,
    stats: {
      openTasks: openTasks.length,
      openTickets: openTickets.length,
      dueToday: dueTodayItems.length,
      overdue: overdueItems.length,
    },
  };
}

async function buildEodReport({ targetDate = null, settings: providedSettings = null, userId = null, userName = null } = {}) {
  const settings = providedSettings || (await loadSettingsPlain());
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const dateStr = targetDate || formatDateInTimezone(new Date(), tz);
  const brand = getBrand();

  const [items, hrDigest] = await Promise.all([
    loadRawWorkspaceItems(tz, userId),
    userId ? Promise.resolve(null) : buildDailyHrDigest({ targetDate: dateStr, settings }).catch(() => null),
  ]);

  const doneToday = items
    .filter((item) => item.isDone && item.doneDate === dateStr)
    .sort(comparePriority);
  const tasksDoneToday = doneToday.filter((i) => i.itemType === "task");
  const ticketsResolvedToday = doneToday.filter((i) => i.itemType === "ticket");

  const createdToday = items
    .filter((item) => item.createdDate === dateStr)
    .sort(comparePriority);

  const activeUpdatedToday = items
    .filter((item) => !item.isDone && item.updatedDate === dateStr)
    .sort(comparePriority);

  const carryForwardOverdue = items
    .filter((item) => !item.isDone && item.dueDate && item.dueDate <= dateStr)
    .sort(comparePriority);

  const memberMap = new Map();
  const ensureMember = (item) => {
    const key = item.assigneeName || "Unassigned";
    if (!memberMap.has(key)) {
      memberMap.set(key, {
        name: key,
        department: item.department || "General",
        tasksDone: 0,
        ticketsDone: 0,
        progressed: 0,
        pendingDue: 0,
      });
    }
    return memberMap.get(key);
  };

  for (const item of [...doneToday, ...activeUpdatedToday, ...carryForwardOverdue]) {
    const row = ensureMember(item);
    if (item.isDone && item.doneDate === dateStr) {
      if (item.itemType === "task") row.tasksDone += 1;
      else row.ticketsDone += 1;
    }
  }
  for (const item of items.filter((i) => !i.isDone)) {
    const row = ensureMember(item);
    if (item.updatedDate === dateStr) row.progressed += 1;
    if (item.dueDate && item.dueDate <= dateStr) row.pendingDue += 1;
  }

  const memberRows = [...memberMap.values()]
    .sort((a, b) => (b.tasksDone + b.ticketsDone) - (a.tasksDone + a.ticketsDone) || b.pendingDue - a.pendingDue)
    .map((m) => [m.name, m.department, m.tasksDone, m.ticketsDone, m.progressed, m.pendingDue]);

  const kpiCards = [
    {
      label: "Tasks Done Today",
      value: tasksDoneToday.length,
      sub: "Marked Completed",
      accent: "#16a34a",
    },
    {
      label: "Tickets Resolved",
      value: ticketsResolvedToday.length,
      sub: "Resolved / Closed today",
      accent: "#0d9488",
    },
    {
      label: "Created Today",
      value: createdToday.length,
      sub: `${createdToday.filter((i) => i.itemType === "task").length} tasks · ${createdToday.filter((i) => i.itemType === "ticket").length} tickets`,
      accent: "#2563eb",
    },
    {
      label: "Pending / Overdue",
      value: carryForwardOverdue.length,
      sub: "Carry-forward due ≤ today",
      accent: carryForwardOverdue.length ? "#dc2626" : "#16a34a",
    },
  ];

  // Of everything that needed closing today, how much did the team close?
  const closedCount = doneToday.length;
  const dayLoad = closedCount + carryForwardOverdue.length;
  const meter = {
    label: "Day-End Closure Rate",
    percent: dayLoad ? (closedCount / dayLoad) * 100 : 100,
    sub: `${closedCount} closed vs ${carryForwardOverdue.length} still pending or overdue`,
    color: "#0d9488",
  };

  const attendanceNote = hrDigest?.summary
    ? `Attendance Today: ${hrDigest.summary.totalPresent}/${hrDigest.summary.totalActive} Present (${hrDigest.summary.late} Late, ${hrDigest.summary.onLeave} On Leave, ${hrDigest.summary.absentWithoutNotice} Absent).`
    : "";

  const sectionsHtml = [
    renderItemsTable({
      title: "Completed & Resolved Today",
      items: doneToday,
      emptyMessage: "No tasks were completed or tickets resolved today.",
      referenceDate: dateStr,
      accent: "#16a34a",
    }),
    renderItemsTable({
      title: "Active Work Updated Today",
      items: activeUpdatedToday,
      emptyMessage: "No open items were updated today.",
      referenceDate: dateStr,
      maxRows: 20,
      accent: "#2563eb",
    }),
    renderItemsTable({
      title: "Carry-Forward Pending / Overdue",
      items: carryForwardOverdue,
      emptyMessage: "Zero pending/overdue items carrying forward!",
      referenceDate: dateStr,
      maxRows: 20,
      accent: "#dc2626",
    }),
    renderItemsTable({
      title: "Newly Created Today",
      items: createdToday,
      emptyMessage: "No new tasks or tickets were created today.",
      referenceDate: dateStr,
      maxRows: 15,
      accent: "#7c3aed",
    }),
    renderSummaryTable({
      title: "Team Day-End Activity Summary",
      headers: ["Member", "Department", "Tasks Done", "Tickets Done", "Updated Open", "Due/Overdue"],
      rows: memberRows,
      emptyMessage: "No member activity recorded today.",
      accent: "#0f172a",
      alertColumns: [5],
    }),
  ].join("");

  const narrativeHtml = renderNarrativeCard({
    greeting: `Dear ${brand.adminName || "Kanika Mam"},`,
    intro: userName
      ? `Please find below my end-of-day work summary for ${formatPrettyDate(dateStr)}:`
      : `Please find below the team end-of-day work summary for ${formatPrettyDate(dateStr)}:`,
    items: doneToday.length ? doneToday : activeUpdatedToday,
    closingName: userName || `${brand.name} Team`,
    accent: REPORT_THEMES.eod.accent,
  });

  const subject = `[${brand.name}] Day-End (EOD) Report (${dateStr}) · ${tasksDoneToday.length} Tasks, ${ticketsResolvedToday.length} Tickets Done`;
  const summaryNote =
    attendanceNote ||
    `Completed ${tasksDoneToday.length} task(s) and resolved/closed ${ticketsResolvedToday.length} ticket(s) today.`;
  const html = renderEmailDocument({
    type: "eod",
    title: `End of Day Work Summary · ${formatPrettyDate(dateStr)}`,
    subtitle: `${doneToday.length} total closures today · ${carryForwardOverdue.length} carry-forward items`,
    summaryNote,
    preheader: `${tasksDoneToday.length} tasks done · ${ticketsResolvedToday.length} tickets resolved · ${carryForwardOverdue.length} carry-forward`,
    narrativeHtml,
    meter,
    kpiCards,
    sectionsHtml,
    timezone: tz,
    generatedAt: generatedStamp(tz),
  });
  const text = buildTextLines(subject, kpiCards, [
    { title: "Completed & Resolved Today", items: doneToday, emptyMessage: "None" },
    { title: "Carry-Forward Pending / Overdue", items: carryForwardOverdue, emptyMessage: "None" },
    { title: "Created Today", items: createdToday, emptyMessage: "None" },
  ]);

  return {
    type: "eod",
    periodKey: dateStr,
    subject,
    html,
    text,
    stats: {
      tasksDoneToday: tasksDoneToday.length,
      ticketsResolvedToday: ticketsResolvedToday.length,
      createdToday: createdToday.length,
      carryForwardOverdue: carryForwardOverdue.length,
    },
  };
}

async function buildMonthlyReport({ month = null, settings: providedSettings = null, userId = null, userName = null } = {}) {
  const settings = providedSettings || (await loadSettingsPlain());
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayStr = formatDateInTimezone(new Date(), tz);
  const targetMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : todayStr.slice(0, 7);
  const monthLabel = formatMonthLabel(targetMonth);
  const { startDate, endDate } = monthRange(targetMonth);
  const brand = getBrand();

  const items = await loadRawWorkspaceItems(tz, userId);

  const tasksCreated = items.filter((i) => i.itemType === "task" && i.createdDate >= startDate && i.createdDate <= endDate);
  const tasksDone = items.filter((i) => i.itemType === "task" && i.isDone && i.doneDate >= startDate && i.doneDate <= endDate);
  const ticketsCreated = items.filter((i) => i.itemType === "ticket" && i.createdDate >= startDate && i.createdDate <= endDate);
  const ticketsDone = items.filter((i) => i.itemType === "ticket" && i.isDone && i.doneDate >= startDate && i.doneDate <= endDate);

  const openCarryOver = items
    .filter((i) => !i.isDone && (!i.createdDate || i.createdDate <= endDate))
    .sort(comparePriority);
  const overdueAsOfEnd = openCarryOver.filter((i) => i.dueDate && i.dueDate <= endDate);

  const taskRate = tasksCreated.length ? Math.round((tasksDone.length / tasksCreated.length) * 100) : (tasksDone.length ? 100 : 0);
  const ticketRate = ticketsCreated.length ? Math.round((ticketsDone.length / ticketsCreated.length) * 100) : (ticketsDone.length ? 100 : 0);

  const deptMap = new Map();
  const ensureDept = (name) => {
    const key = name || "General";
    if (!deptMap.has(key)) {
      deptMap.set(key, { department: key, tasksDone: 0, ticketsDone: 0, created: 0, open: 0, overdue: 0 });
    }
    return deptMap.get(key);
  };

  for (const item of [...tasksCreated, ...ticketsCreated]) {
    ensureDept(item.department).created += 1;
  }
  for (const item of tasksDone) ensureDept(item.department).tasksDone += 1;
  for (const item of ticketsDone) ensureDept(item.department).ticketsDone += 1;
  for (const item of openCarryOver) {
    const d = ensureDept(item.department);
    d.open += 1;
    if (item.dueDate && item.dueDate <= endDate) d.overdue += 1;
  }

  const deptRows = [...deptMap.values()]
    .sort((a, b) => (b.tasksDone + b.ticketsDone) - (a.tasksDone + a.ticketsDone))
    .map((d) => [d.department, d.tasksDone, d.ticketsDone, d.created, d.open, d.overdue]);

  const memberMap = new Map();
  const ensureMember = (item) => {
    const key = item.assigneeName || "Unassigned";
    if (!memberMap.has(key)) {
      memberMap.set(key, { name: key, department: item.department || "General", tasksDone: 0, ticketsDone: 0, open: 0, overdue: 0 });
    }
    return memberMap.get(key);
  };

  for (const item of tasksDone) ensureMember(item).tasksDone += 1;
  for (const item of ticketsDone) ensureMember(item).ticketsDone += 1;
  for (const item of openCarryOver) {
    const m = ensureMember(item);
    m.open += 1;
    if (item.dueDate && item.dueDate <= endDate) m.overdue += 1;
  }

  const memberRows = [...memberMap.values()]
    .sort((a, b) => (b.tasksDone + b.ticketsDone) - (a.tasksDone + a.ticketsDone) || a.overdue - b.overdue)
    .map((m) => [m.name, m.department, m.tasksDone, m.ticketsDone, m.open, m.overdue]);

  const kpiCards = [
    {
      label: "Tasks Done / Created",
      value: `${tasksDone.length} / ${tasksCreated.length}`,
      sub: `${taskRate}% completion ratio`,
      accent: "#2563eb",
    },
    {
      label: "Tickets Resolved / New",
      value: `${ticketsDone.length} / ${ticketsCreated.length}`,
      sub: `${ticketRate}% resolution ratio`,
      accent: "#7c3aed",
    },
    {
      label: "Total Closed Work",
      value: tasksDone.length + ticketsDone.length,
      sub: `${monthLabel}`,
      accent: "#16a34a",
    },
    {
      label: "Open Carry-Over",
      value: openCarryOver.length,
      sub: `${overdueAsOfEnd.length} past due date`,
      accent: overdueAsOfEnd.length ? "#dc2626" : "#64748b",
    },
  ];

  const totalCreated = tasksCreated.length + ticketsCreated.length;
  const totalClosed = tasksDone.length + ticketsDone.length;
  const overallRate = totalCreated ? Math.min(100, Math.round((totalClosed / totalCreated) * 100)) : (totalClosed ? 100 : 0);
  const meter = {
    label: `Overall Completion Rate · ${monthLabel}`,
    percent: overallRate,
    sub: `${totalClosed} item(s) closed against ${totalCreated} created this month`,
    color: overallRate >= 80 ? "#16a34a" : overallRate >= 50 ? "#f59e0b" : "#dc2626",
  };

  const recentClosed = [...tasksDone, ...ticketsDone]
    .sort((a, b) => String(b.doneDate || "").localeCompare(String(a.doneDate || "")));

  const sectionsHtml = [
    renderSummaryTable({
      title: `Department Breakdown (${monthLabel})`,
      headers: ["Department", "Tasks Done", "Tickets Done", "Created", "Open", "Overdue"],
      rows: deptRows,
      emptyMessage: "No department activity recorded for this month.",
      accent: "#4f46e5",
      alertColumns: [5],
    }),
    renderSummaryTable({
      title: `Team Member Performance (${monthLabel})`,
      headers: ["Member", "Department", "Tasks Done", "Tickets Done", "Open", "Overdue"],
      rows: memberRows,
      emptyMessage: "No member activity recorded for this month.",
      accent: "#7c3aed",
      alertColumns: [5],
    }),
    renderItemsTable({
      title: `Completed Tasks & Resolved Tickets (${monthLabel})`,
      items: recentClosed,
      emptyMessage: "No tasks or tickets were closed in this month.",
      referenceDate: endDate,
      maxRows: 25,
      accent: "#16a34a",
    }),
    renderItemsTable({
      title: "Open Carry-Over Items",
      items: openCarryOver,
      emptyMessage: "All items are closed!",
      referenceDate: todayStr < endDate ? todayStr : endDate,
      maxRows: 20,
      accent: "#dc2626",
    }),
  ].join("");

  const narrativeHtml = userName
    ? renderNarrativeCard({
        greeting: `Dear ${brand.adminName || "Kanika Mam"},`,
        intro: `Please find below my monthly work summary for ${monthLabel}:`,
        items: openCarryOver,
        closingName: userName,
        accent: REPORT_THEMES.monthly.accent,
      })
    : "";

  const subject = `[${brand.name}] Monthly Work Report (${monthLabel}) · ${tasksDone.length} Tasks, ${ticketsDone.length} Tickets Completed`;
  const summaryNote = `Closed ${tasksDone.length} task(s) and ${ticketsDone.length} ticket(s) during ${monthLabel}; ${openCarryOver.length} open item(s) remain.`;
  const html = renderEmailDocument({
    type: "monthly",
    title: `Monthly Task & Ticket Summary · ${monthLabel}`,
    subtitle: `Period: ${formatPrettyDate(startDate)} to ${formatPrettyDate(endDate)}`,
    summaryNote,
    preheader: `${totalClosed} items closed · ${overallRate}% completion · ${openCarryOver.length} carry-over`,
    narrativeHtml,
    meter,
    kpiCards,
    sectionsHtml,
    timezone: tz,
    generatedAt: generatedStamp(tz),
  });
  const text = buildTextLines(subject, kpiCards, [
    { title: `Completed & Resolved in ${monthLabel}`, items: recentClosed, emptyMessage: "None" },
    { title: "Open Carry-Over Items", items: openCarryOver, emptyMessage: "None" },
  ]);

  return {
    type: "monthly",
    periodKey: targetMonth,
    subject,
    html,
    text,
    stats: {
      tasksCreated: tasksCreated.length,
      tasksDone: tasksDone.length,
      ticketsCreated: ticketsCreated.length,
      ticketsDone: ticketsDone.length,
      openCarryOver: openCarryOver.length,
      overdueAsOfEnd: overdueAsOfEnd.length,
    },
  };
}

async function buildWorkReport({ type = "todo", targetDate = null, month = null, settings = null, userId = null, userName = null } = {}) {
  const normalized = String(type || "todo").trim().toLowerCase();
  const report =
    normalized === "eod"
      ? await buildEodReport({ targetDate, settings, userId, userName })
      : normalized === "monthly"
        ? await buildMonthlyReport({ month, settings, userId, userName })
        : await buildTodoReport({ targetDate, settings, userId, userName });
  if (userName) {
    const brandTag = `[${getBrand().name}]`;
    report.subject = report.subject.replace(brandTag, `[${getBrand().name} · ${userName}]`);
  }
  return report;
}

/* -------------------------------------------------------------------------- */
/*  Delivery                                                                  */
/* -------------------------------------------------------------------------- */

async function sendWorkReportEmail({
  type = "todo",
  targetDate = null,
  month = null,
  recipientOverride = null,
  force = false,
  settings: providedSettings = null,
} = {}) {
  const settings = providedSettings || (await loadSettingsPlain());
  const recipients = getWorkReportRecipients(recipientOverride);
  if (!recipients.length) {
    return { skipped: true, reason: "No WORK_REPORT_EMAIL or SMTP_USER configured" };
  }

  const report = await buildWorkReport({ type, targetDate, month, settings });
  const eventType = `work_report_${report.type}`;
  const deliveries = [];
  let sentCount = 0;

  for (const email of recipients) {
    const baseDedupe = `work-report:${report.type}:${report.periodKey}:${email.toLowerCase()}`;
    if (!force && db.NotificationLog?.findOne) {
      const existing = await db.NotificationLog.findOne({
        where: {
          eventType,
          dedupeKey: baseDedupe,
          status: { [Op.in]: blockingEmailStatuses() },
        },
        attributes: ["id"],
      });
      if (existing) {
        deliveries.push({ email, status: "ALREADY_SENT" });
        continue;
      }
    }

    const outcome = await sendEmailChannel({
      to: email,
      subject: report.subject,
      text: report.text,
      html: report.html,
    });

    await logDelivery({
      userId: null,
      channel: "EMAIL",
      eventType,
      recipient: email,
      subject: report.subject,
      message: report.text,
      status: outcome.status,
      errorMessage: outcome.error || null,
      dedupeKey: force ? `${baseDedupe}:manual:${Date.now()}` : baseDedupe,
      metadata: {
        type: report.type,
        periodKey: report.periodKey,
        stats: report.stats,
        ...(report.html && report.html.length <= 48000 ? { html: report.html } : {}),
      },
    });

    deliveries.push({ email, ...outcome });
    if (outcome.status === "SENT" || outcome.status === "SIMULATED") {
      sentCount += 1;
    }
  }

  if (!recipientOverride && db.User?.findAll) {
    const targetTo = recipients[0];
    const roleUsers = await db.User.findAll({
      where: {
        status: "ACTIVE",
        isActive: true,
        position: { [Op.in]: ["SUB_MANAGER", "TEAM_LEAD", "EMPLOYEE", "INTERN"] },
      },
      attributes: ["id", "name", "email", "position"],
      raw: true,
    });

    const BATCH_SIZE = 3;
    for (let i = 0; i < roleUsers.length; i += BATCH_SIZE) {
      const batch = roleUsers.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async (member) => {
          const memberEmail = String(member?.email || "").trim();
          if (!memberEmail) return null;

          const userDedupe = `work-report:${report.type}:${report.periodKey}:to:${targetTo.toLowerCase()}:from:${member.id}`;
          if (!force && db.NotificationLog?.findOne) {
            const existing = await db.NotificationLog.findOne({
              where: {
                eventType,
                dedupeKey: userDedupe,
                status: { [Op.in]: blockingEmailStatuses() },
              },
              attributes: ["id"],
            });
            if (existing) {
              return { delivery: { email: targetTo, from: memberEmail, userId: member.id, status: "ALREADY_SENT" }, sent: false };
            }
          }

          const personalReport = await buildWorkReport({
            type,
            targetDate,
            month,
            settings,
            userId: member.id,
            userName: member.name,
          });

          const dynamicFrom = `${member.name} (${member.position}) <${memberEmail}>`;
          const outcome = await sendEmailChannel({
            to: targetTo,
            from: dynamicFrom,
            replyTo: memberEmail,
            subject: personalReport.subject,
            text: personalReport.text,
            html: personalReport.html,
          });

          await logDelivery({
            userId: member.id,
            channel: "EMAIL",
            eventType,
            recipient: targetTo,
            subject: personalReport.subject,
            message: personalReport.text,
            status: outcome.status,
            errorMessage: outcome.error || null,
            dedupeKey: force ? `${userDedupe}:manual:${Date.now()}` : userDedupe,
            metadata: {
              type: personalReport.type,
              periodKey: personalReport.periodKey,
              userId: member.id,
              from: memberEmail,
              stats: personalReport.stats,
              ...(personalReport.html && personalReport.html.length <= 48000 ? { html: personalReport.html } : {}),
            },
          });

          return {
            delivery: { email: targetTo, from: memberEmail, userId: member.id, ...outcome },
            sent: outcome.status === "SENT" || outcome.status === "SIMULATED",
          };
        })
      );

      for (const item of batchResults) {
        if (!item) continue;
        deliveries.push(item.delivery);
        if (item.sent) sentCount += 1;
      }
    }
  }

  return {
    skipped: false,
    type: report.type,
    periodKey: report.periodKey,
    subject: report.subject,
    sentCount,
    deliveries,
    stats: report.stats,
  };
}

async function runScheduledWorkReports({ now = new Date(), slot = null } = {}) {
  if (String(process.env.WORK_REPORT_ENABLED || "true").toLowerCase() === "false") {
    return { skipped: true, reason: "WORK_REPORT_ENABLED=false" };
  }
  const recipients = getWorkReportRecipients();
  if (!recipients.length) {
    return { skipped: true, reason: "No WORK_REPORT_EMAIL or SMTP_USER configured" };
  }

  const settings = await loadSettingsPlain();
  const tz = settings.timezone || DEFAULT_SETTINGS.timezone;
  const todayStr = formatDateInTimezone(now, tz);
  const currentHm = formatTimeInTimezone(now, tz).slice(0, 5);
  const dayOfMonth = Number(todayStr.slice(8, 10));

  const holidays = db.AttendanceHoliday?.findAll
    ? await db.AttendanceHoliday.findAll({
        where: { holidayDate: todayStr, isOptional: false },
        attributes: ["holidayDate"],
        raw: true,
      })
    : [];
  const holidaySet = new Set(holidays.map((h) => String(h.holidayDate)));
  const workingDay = isWorkingDay(
    todayStr,
    settings.workingDays,
    holidaySet,
    settings.secondFourthSaturdayOff !== false
  );

  const todoTime = process.env.WORK_REPORT_TODO_TIME || "09:30";
  const eodTime = process.env.WORK_REPORT_EOD_TIME || "18:00";
  const monthlyDay = Number(process.env.WORK_REPORT_MONTHLY_DAY || 1);
  const monthlyTime = process.env.WORK_REPORT_MONTHLY_TIME || "09:30";
  const normalizedSlot = String(slot || "").trim().toLowerCase();
  const forceMorning = normalizedSlot === "morning";
  const forceEod = normalizedSlot === "eod";

  const results = [];

  if (workingDay && (forceMorning || currentHm >= todoTime)) {
    results.push(await sendWorkReportEmail({ type: "todo", targetDate: todayStr, settings }));
  }

  if (workingDay && (forceEod || currentHm >= eodTime)) {
    results.push(await sendWorkReportEmail({ type: "eod", targetDate: todayStr, settings }));
  }

  if (dayOfMonth === monthlyDay && (forceMorning || currentHm >= monthlyTime)) {
    const prevMonth = previousMonthString(todayStr);
    results.push(await sendWorkReportEmail({ type: "monthly", month: prevMonth, settings }));
  }

  return { skipped: false, date: todayStr, currentHm, workingDay, results };
}

module.exports = {
  buildTodoReport,
  buildEodReport,
  buildMonthlyReport,
  buildWorkReport,
  sendWorkReportEmail,
  runScheduledWorkReports,
  previousMonthString,
  getWorkReportRecipients,
};
