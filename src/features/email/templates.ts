import { formatRupiah } from "../documents/rupiah.js";
import type { WeeklySummary } from "../updates/schema.js";

type Bank = { name: string; account: string; holder: string };

export type EmailData =
  | {
      kind: "approval_request" | "approval_reminder";
      projectName: string;
      milestoneTitle: string;
      /** YYYY-MM-DD (Jakarta). */
      submittedOn: string;
      href: string;
    }
  | {
      kind: "invoice_issued" | "invoice_reminder";
      projectName: string;
      invoiceNumber: string;
      total: number;
      outstanding: number;
      dueDate: string;
      stage?: "due_soon" | "due_today" | "overdue";
      bank: Bank | null;
      href: string;
    }
  | {
      kind: "weekly_summary";
      projectName: string;
      weekStart: string;
      weekEnd: string;
      summary: WeeklySummary;
      openInvoices: { number: string; outstanding: number; dueDate: string }[];
      href: string;
      /** The FE page (body link). */
      unsubscribeHref: string;
      /** RFC 8058 one-click target for the List-Unsubscribe header; rows queued before it existed fall back to the page. */
      oneClickHref?: string;
    };

export type RenderedEmail = { subject: string; html: string; text: string };

const FOOTER = "Email ini dikirim otomatis oleh Project Tracker";
const BRAND = "#0097b2";

const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

/** `2026-12-09` → `9 Desember 2026`. Pure string math: no timezone can shift the day. */
export function formatTanggal(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** `30 November – 6 Desember 2026`; the year once when both ends share it. */
function formatRange(from: string, to: string): string {
  const a = formatTanggal(from);
  const b = formatTanggal(to);
  return from.slice(0, 4) === to.slice(0, 4) ? `${a.slice(0, -5)} – ${b}` : `${a} – ${b}`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** One block of the body: html and its plain-text twin, so both versions stay in step. */
type Part = { html: string; text: string };

const para = (text: string): Part => ({
  html: `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(text)}</p>`,
  text,
});

function rows(pairs: [string, string][]): Part {
  const cells = pairs
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 16px 4px 0;color:#6b7280">${escapeHtml(label)}</td>` +
        `<td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`
    )
    .join("");
  return {
    html: `<table role="presentation" style="margin:0 0 16px;border-collapse:collapse">${cells}</table>`,
    text: pairs.map(([label, value]) => `${label}: ${value}`).join("\n"),
  };
}

function list(items: string[]): Part {
  return {
    html: `<ul style="margin:0 0 16px;padding-left:20px;line-height:1.5">${items
      .map((i) => `<li>${escapeHtml(i)}</li>`)
      .join("")}</ul>`,
    text: items.map((i) => `- ${i}`).join("\n"),
  };
}

function layout(
  orgName: string,
  parts: Part[],
  button: { label: string; href: string },
  extra?: Part
) {
  const href = escapeHtml(button.href);
  const html = `<!DOCTYPE html><html lang="id"><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827">
<table role="presentation" width="100%" style="background:#f3f4f6;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:14px;font-weight:700;color:${BRAND};padding-bottom:24px">${escapeHtml(orgName)}</td></tr>
<tr><td style="font-size:15px">${parts.map((p) => p.html).join("\n")}
<p style="margin:24px 0"><a href="${href}" style="display:inline-block;background:${BRAND};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">${escapeHtml(button.label)}</a></p>
</td></tr>
<tr><td style="border-top:1px solid #e5e7eb;padding-top:16px;font-size:12px;color:#6b7280">${FOOTER}${extra ? `<br>${extra.html}` : ""}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    orgName,
    "",
    ...parts.map((p) => `${p.text}\n`),
    `${button.label}: ${button.href}`,
    "",
    "--",
    FOOTER,
    ...(extra ? [extra.text] : []),
  ].join("\n");
  return { html, text };
}

function invoiceParts(
  d: Extract<EmailData, { kind: "invoice_issued" | "invoice_reminder" }>
): Part[] {
  const amounts: [string, string][] = [
    ["Nomor", d.invoiceNumber],
    ["Total", formatRupiah(d.total)],
  ];
  if (d.outstanding < d.total) amounts.push(["Sisa tagihan", formatRupiah(d.outstanding)]);
  amounts.push(["Jatuh tempo", formatTanggal(d.dueDate)]);
  const parts = [rows(amounts)];
  if (d.bank) {
    parts.push(para("Pembayaran dapat ditransfer ke:"));
    parts.push(
      rows([
        ["Bank", d.bank.name],
        ["No. rekening", d.bank.account],
        ["Atas nama", d.bank.holder],
      ])
    );
  }
  return parts;
}

const REMINDER_LEAD: Record<"due_soon" | "due_today" | "overdue", string> = {
  due_soon: "akan jatuh tempo dalam 3 hari",
  due_today: "jatuh tempo hari ini",
  overdue: "sudah melewati tanggal jatuh tempo",
};

function weeklyParts(d: Extract<EmailData, { kind: "weekly_summary" }>): Part[] {
  const s = d.summary;
  const delta = s.progress_delta ? ` (${s.progress_delta > 0 ? "+" : ""}${s.progress_delta}%)` : "";
  const parts: Part[] = [
    para(`Ringkasan project ${d.projectName} untuk ${formatRange(d.weekStart, d.weekEnd)}.`),
    rows([
      ["Progress", `${s.progress}%${delta}`],
      ["Task selesai", String(s.tasks_done)],
      ["File baru", String(s.files_added)],
    ]),
  ];
  if (s.milestones.length > 0) {
    parts.push(para("Milestone minggu ini:"));
    parts.push(list(s.milestones.map((m) => m.title)));
  }
  if (d.openInvoices.length > 0) {
    parts.push(para("Tagihan terbuka:"));
    parts.push(
      list(
        d.openInvoices.map(
          (i) =>
            `${i.number} — ${formatRupiah(i.outstanding)}, jatuh tempo ${formatTanggal(i.dueDate)}`
        )
      )
    );
  }
  return parts;
}

/** Subject, HTML and plain text for one client email. Copy is Indonesian. */
export function renderEmail(data: EmailData, orgName: string): RenderedEmail {
  switch (data.kind) {
    case "approval_request":
    case "approval_reminder": {
      const since = formatTanggal(data.submittedOn);
      const subject =
        data.kind === "approval_request"
          ? `Perlu persetujuan: ${data.milestoneTitle} — ${data.projectName}`
          : `Pengingat: ${data.milestoneTitle} menunggu persetujuan sejak ${since}`;
      const lead =
        data.kind === "approval_request"
          ? `Milestone "${data.milestoneTitle}" pada project ${data.projectName} sudah selesai dan menunggu persetujuan Anda.`
          : `Milestone "${data.milestoneTitle}" pada project ${data.projectName} masih menunggu persetujuan Anda sejak ${since}.`;
      return {
        subject,
        ...layout(
          orgName,
          [para(lead), para("Silakan tinjau hasilnya, lalu setujui atau minta revisi.")],
          {
            label: "Tinjau & Setujui",
            href: data.href,
          }
        ),
      };
    }
    case "invoice_issued":
    case "invoice_reminder": {
      const due = formatTanggal(data.dueDate);
      const subject =
        data.kind === "invoice_issued"
          ? `Invoice ${data.invoiceNumber} — ${data.projectName}`
          : data.stage === "overdue"
            ? `Invoice ${data.invoiceNumber} sudah lewat jatuh tempo`
            : `Invoice ${data.invoiceNumber} jatuh tempo ${due}`;
      const lead =
        data.kind === "invoice_issued"
          ? `Terlampir invoice ${data.invoiceNumber} untuk project ${data.projectName}.`
          : `Invoice ${data.invoiceNumber} untuk project ${data.projectName} ${REMINDER_LEAD[data.stage ?? "due_soon"]}. Invoice terlampir.`;
      return {
        subject,
        ...layout(orgName, [para(lead), ...invoiceParts(data)], {
          label: "Lihat invoice",
          href: data.href,
        }),
      };
    }
    case "weekly_summary": {
      const unsubscribe: Part = {
        html: `<a href="${escapeHtml(data.unsubscribeHref)}" style="color:#6b7280">Berhenti menerima update mingguan</a>`,
        text: `Berhenti menerima update mingguan: ${data.unsubscribeHref}`,
      };
      return {
        subject: `Update mingguan ${data.projectName} — ${formatRange(data.weekStart, data.weekEnd)}`,
        ...layout(
          orgName,
          weeklyParts(data),
          { label: "Buka project", href: data.href },
          unsubscribe
        ),
      };
    }
  }
}
