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
      /** Set at send time when the client can pay online; goes with `amountDue`. */
      payHref?: string;
      /** What the pay link asks for: outstanding less PPh 23 still to be withheld. */
      amountDue?: number;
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
    }
  | {
      /** To the org's Marketing and Project Managers: a calon project came in. */
      kind: "intake_submitted";
      companyName: string;
      contactName: string;
      contactEmail: string;
      contactPhone: string;
      projectTitle: string;
      /** Which link it came through. */
      source: "website" | "public" | "invite" | "booking";
      /** YYYY-MM-DD (Jakarta). */
      submittedOn: string;
      /** The discovery slot line, when the prospect picked one. */
      meetingLine?: string;
      href: string;
    }
  | {
      /** To the org's Project Managers: a project was created, by hand or from a calon project. */
      kind: "project_created";
      projectName: string;
      code: string | null;
      createdByName: string;
      fromIntake: boolean;
      startDate: string | null;
      targetDate: string | null;
      href: string;
    }
  | {
      /** To billing staff: a client paid online (or a sandbox test payment went through). */
      kind: "online_payment_received";
      variant: "normal" | "sandbox";
      projectName: string;
      invoiceNumber: string;
      amount: number;
      paymentType: string;
      orderId: string;
      /** YYYY-MM-DD (Jakarta). */
      paidOn: string;
      href: string;
    }
  | {
      /** To billing staff: online money needs a look (refund it in Midtrans, say). */
      kind: "online_payment_alert";
      variant: "overpaid" | "void" | "refunded";
      projectName: string;
      invoiceNumber: string;
      amount: number;
      paymentType: string;
      orderId: string;
      /** Midtrans' status, e.g. `refund` or `chargeback`. */
      transactionStatus: string;
      href: string;
    };

export type RenderedEmail = { subject: string; html: string; text: string };

/** Who the email is from, as the header and footer show it. */
export type EmailBrand = {
  orgName: string;
  /** The org logo travels as an inline attachment with content id `org-logo`. */
  hasLogo: boolean;
  /** Issuer address from the billing profile; line breaks are kept. */
  address: string | null;
  /** True when Reply-To reaches a person, so the footer may invite replies. */
  canReply: boolean;
};

/** Content ids of the inline images the dispatcher attaches. */
export const ORG_LOGO_CID = "org-logo";
export const PT_LOGO_CID = "pt-logo";

const SENT_BY = "Dikirim otomatis oleh Project Tracker";
const BRAND = "#0097b2";
const INK = "#0f172a";
const MUTED = "#64748b";
const LINE = "#e2e8f0";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";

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
  html: `<p style="margin:0 0 16px;line-height:1.6">${escapeHtml(text)}</p>`,
  text,
});

const heading = (text: string): Part => ({
  html: `<p style="margin:24px 0 8px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${MUTED}">${escapeHtml(text)}</p>`,
  text: `${text}:`,
});

function rows(pairs: [string, string][]): Part {
  const cells = pairs
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 0;color:${MUTED};font-size:14px">${escapeHtml(label)}</td>` +
        `<td align="right" style="padding:6px 0;font-weight:600;font-size:14px;color:${INK}">${escapeHtml(value)}</td></tr>`
    )
    .join("");
  return {
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${cells}</table>`,
    text: pairs.map(([label, value]) => `${label}: ${value}`).join("\n"),
  };
}

function list(items: string[]): Part {
  return {
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${items
      .map(
        (i) =>
          `<tr><td style="padding:8px 0;border-bottom:1px solid ${LINE};font-size:14px;line-height:1.5">${escapeHtml(i)}</td></tr>`
      )
      .join("")}</table>`,
    text: items.map((i) => `- ${i}`).join("\n"),
  };
}

type Tone = "info" | "warn" | "danger";
const TONES: Record<Tone, [string, string]> = {
  info: ["#e0f2f7", "#006c80"],
  warn: ["#fef3c7", "#92400e"],
  danger: ["#fee2e2", "#b91c1c"],
};

/** The highlighted summary at the top of the body: a label, one big value, details below. */
function card(c: {
  label: string;
  value: string;
  badge?: { text: string; tone: Tone };
  extra?: string;
  details?: Part;
  /** Text values (a title) read better smaller than amounts. */
  small?: boolean;
}): Part {
  const badge = c.badge
    ? `<span style="display:inline-block;margin-bottom:12px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${TONES[c.badge.tone][0]};color:${TONES[c.badge.tone][1]}">${escapeHtml(c.badge.text)}</span><br>`
    : "";
  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;background:#f0f9fb;border:1px solid #cdeef4;border-radius:12px"><tr><td style="padding:20px 24px">
${badge}<p style="margin:0;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${MUTED}">${escapeHtml(c.label)}</p>
<p style="margin:4px 0 0;font-size:${c.small ? 22 : 30}px;line-height:1.25;font-weight:700;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;color:${INK}">${escapeHtml(c.value)}</p>
${c.extra ?? ""}${c.details ? `<div style="margin-top:16px;border-top:1px solid #cdeef4;padding-top:8px">${c.details.html}</div>` : ""}
</td></tr></table>`;
  const text = [
    ...(c.badge ? [`[${c.badge.text}]`] : []),
    `${c.label}: ${c.value}`,
    ...(c.details ? [c.details.text] : []),
  ].join("\n");
  return { html, text };
}

function button(label: string, href: string): Part {
  return {
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 8px"><tr><td align="center" bgcolor="${BRAND}" style="border-radius:8px"><a href="${escapeHtml(href)}" style="display:block;padding:14px 20px;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px">${escapeHtml(label)}</a></td></tr></table>`,
    text: `${label}: ${href}`,
  };
}

function header(brand: EmailBrand): string {
  // A logo usually carries the name already; the alt text keeps it for blocked images.
  const mark = brand.hasLogo
    ? `<img src="cid:${ORG_LOGO_CID}" alt="${escapeHtml(brand.orgName)}" height="44" style="display:block;height:44px;width:auto;max-width:220px;border:0">`
    : `<span style="font-size:18px;font-weight:700;letter-spacing:-0.01em;color:${INK}">${escapeHtml(brand.orgName)}</span>`;
  return `<tr><td style="padding:24px 32px;border-bottom:1px solid ${LINE}">${mark}</td></tr>`;
}

function footer(brand: EmailBrand, extra?: Part): Part {
  const small = (inner: string) =>
    `<p style="margin:0 0 6px;font-size:12px;line-height:1.6;color:${MUTED}">${inner}</p>`;
  const html = [
    `<p style="margin:0 0 4px;font-size:13px;font-weight:700;color:${INK}">${escapeHtml(brand.orgName)}</p>`,
    brand.address ? small(escapeHtml(brand.address).replaceAll("\n", "<br>")) : "",
    brand.canReply ? small("Ada pertanyaan? Balas email ini untuk menghubungi kami.") : "",
    small(SENT_BY),
    extra ? small(extra.html) : "",
  ].join("");
  const text = [
    brand.orgName,
    ...(brand.address ? [brand.address] : []),
    ...(brand.canReply ? ["Ada pertanyaan? Balas email ini untuk menghubungi kami."] : []),
    SENT_BY,
    ...(extra ? [extra.text] : []),
  ].join("\n");
  return { html, text };
}

/** `preview` is the hidden line inbox lists show next to the subject. */
function layout(brand: EmailBrand, preview: string, lead: string, parts: Part[], extra?: Part) {
  const foot = footer(brand, extra);
  const body = [para("Halo,"), para(lead), ...parts];
  const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:${FONT};color:${INK};-webkit-font-smoothing:antialiased">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preview)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border-top:4px solid ${BRAND}">
${header(brand)}
<tr><td style="padding:28px 32px 8px;font-size:15px;color:${INK}">${body.map((p) => p.html).join("\n")}</td></tr>
<tr><td style="padding:24px 32px 28px;border-top:1px solid ${LINE};background:#f8fafc">${foot.html}</td></tr>
</table>
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%"><tr><td align="center" style="padding:20px 0 8px">
<p style="margin:0 0 6px;font-size:11px;color:#94a3b8">Didukung oleh</p>
<img src="cid:${PT_LOGO_CID}" alt="Project Tracker" width="104" height="28" style="width:104px;height:28px;border:0">
</td></tr></table>
</td></tr></table></body></html>`;
  const text = [
    brand.orgName,
    "",
    ...body.map((p) => `${p.text}\n`),
    "--",
    foot.text,
    "",
    "Didukung oleh Project Tracker",
  ].join("\n");
  return { html, text };
}

const STAGE_BADGE: Record<"due_soon" | "due_today" | "overdue", { text: string; tone: Tone }> = {
  due_soon: { text: "Jatuh tempo 3 hari lagi", tone: "warn" },
  due_today: { text: "Jatuh tempo hari ini", tone: "warn" },
  overdue: { text: "Lewat jatuh tempo", tone: "danger" },
};

function invoiceParts(
  d: Extract<EmailData, { kind: "invoice_issued" | "invoice_reminder" }>
): Part[] {
  const partial = d.outstanding < d.total;
  const details: [string, string][] = [["Nomor invoice", d.invoiceNumber]];
  if (partial) details.push(["Total invoice", formatRupiah(d.total)]);
  details.push(["Jatuh tempo", formatTanggal(d.dueDate)]);
  const parts = [
    card({
      label: partial ? "Sisa tagihan" : "Total tagihan",
      value: formatRupiah(partial ? d.outstanding : d.total),
      ...(d.kind === "invoice_reminder" && { badge: STAGE_BADGE[d.stage ?? "due_soon"] }),
      details: rows(details),
    }),
  ];
  if (d.bank) {
    parts.push(heading("Transfer ke"));
    parts.push(
      rows([
        ["Bank", d.bank.name],
        ["No. rekening", d.bank.account],
        ["Atas nama", d.bank.holder],
      ])
    );
  }
  parts.push({
    html: `<p style="margin:20px 0 16px;font-size:13px;color:${MUTED}">&#128206; PDF invoice terlampir di email ini.</p>`,
    text: "PDF invoice terlampir di email ini.",
  });
  if (d.payHref && d.amountDue) {
    parts.push(button("Bayar online", d.payHref));
    parts.push(para(`Bayar ${formatRupiah(d.amountDue)} langsung dari link ini`));
  }
  parts.push(button("Lihat invoice", d.href));
  return parts;
}

const REMINDER_LEAD: Record<"due_soon" | "due_today" | "overdue", string> = {
  due_soon: "akan jatuh tempo dalam 3 hari",
  due_today: "jatuh tempo hari ini",
  overdue: "sudah melewati tanggal jatuh tempo",
};

function progressBar(pct: number): string {
  const w = Math.max(0, Math.min(100, Math.round(pct)));
  const fill =
    w > 0
      ? `<td width="${w}%" style="background:${BRAND};height:8px;font-size:0;line-height:0">&nbsp;</td>`
      : "";
  const rest =
    w < 100
      ? `<td style="background:#cdeef4;height:8px;font-size:0;line-height:0">&nbsp;</td>`
      : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;border-radius:4px;overflow:hidden"><tr>${fill}${rest}</tr></table>`;
}

/** `45% (+10%)`; no delta when it did not move. */
function progressText(s: WeeklySummary): string {
  const delta = s.progress_delta ? ` (${s.progress_delta > 0 ? "+" : ""}${s.progress_delta}%)` : "";
  return `${s.progress}%${delta}`;
}

function weeklyParts(d: Extract<EmailData, { kind: "weekly_summary" }>): Part[] {
  const s = d.summary;
  const parts: Part[] = [
    card({
      label: "Progress project",
      value: progressText(s),
      extra: progressBar(s.progress),
      details: rows([
        ["Task selesai", String(s.tasks_done)],
        ["File baru", String(s.files_added)],
      ]),
    }),
  ];
  if (s.milestones.length > 0) {
    parts.push(heading("Milestone minggu ini"));
    parts.push(list(s.milestones.map((m) => m.title)));
  }
  if (d.openInvoices.length > 0) {
    parts.push(heading("Tagihan terbuka"));
    parts.push(
      list(
        d.openInvoices.map(
          (i) =>
            `${i.number} — ${formatRupiah(i.outstanding)}, jatuh tempo ${formatTanggal(i.dueDate)}`
        )
      )
    );
  }
  parts.push({ html: '<div style="height:16px"></div>', text: "" });
  parts.push(button("Buka project", d.href));
  return parts;
}

function weeklyPreview(d: Extract<EmailData, { kind: "weekly_summary" }>): string {
  return `Progress ${progressText(d.summary)} · ${d.summary.tasks_done} task selesai minggu ini`;
}

const SOURCE_LABEL: Record<"website" | "public" | "invite" | "booking", string> = {
  website: "Formulir website",
  public: "Tautan umum",
  invite: "Undangan",
  booking: "Link booking",
};

function intakeParts(d: Extract<EmailData, { kind: "intake_submitted" }>): Part[] {
  const details: [string, string][] = [
    ["Kontak", d.contactName || "-"],
    ["Email", d.contactEmail || "-"],
    ...(d.contactPhone ? [["Telepon", d.contactPhone] as [string, string]] : []),
    ["Sumber", SOURCE_LABEL[d.source]],
    ["Masuk", formatTanggal(d.submittedOn)],
  ];
  return [
    card({
      label: "Calon project",
      value: d.projectTitle || d.companyName || "Tanpa judul",
      small: true,
      badge: { text: "Baru masuk", tone: "info" },
      details: rows(d.companyName ? [["Perusahaan", d.companyName], ...details] : details),
    }),
    ...(d.meetingLine ? [para(d.meetingLine)] : []),
    para("Tinjau kebutuhannya, lalu setujui menjadi project atau tolak."),
    button("Lihat calon project", d.href),
  ];
}

function projectParts(d: Extract<EmailData, { kind: "project_created" }>): Part[] {
  const details: [string, string][] = [
    ...(d.code ? [["Kode", d.code] as [string, string]] : []),
    ["Dibuat oleh", d.createdByName],
    ...(d.startDate ? [["Mulai", formatTanggal(d.startDate)] as [string, string]] : []),
    ...(d.targetDate ? [["Target selesai", formatTanggal(d.targetDate)] as [string, string]] : []),
  ];
  return [
    card({
      label: "Project",
      value: d.projectName,
      small: true,
      badge: { text: d.fromIntake ? "Dari calon project" : "Project baru", tone: "info" },
      details: rows(details),
    }),
    para("Atur milestone, tim dan penagihannya dari halaman project."),
    button("Buka project", d.href),
  ];
}

type OnlinePaymentData = Extract<
  EmailData,
  { kind: "online_payment_received" | "online_payment_alert" }
>;

const PAYMENT_COPY: Record<
  OnlinePaymentData["variant"],
  {
    subject: (d: OnlinePaymentData) => string;
    badge: { text: string; tone: Tone };
    lead: (d: OnlinePaymentData) => string;
    next: string;
  }
> = {
  normal: {
    subject: (d) => `Pembayaran diterima: ${d.invoiceNumber} — ${formatRupiah(d.amount)}`,
    badge: { text: "Lunas via Midtrans", tone: "info" },
    lead: (d) =>
      `Klien membayar invoice ${d.invoiceNumber} untuk project ${d.projectName} lewat Midtrans. Pembayarannya sudah tercatat.`,
    next: "Tidak ada yang perlu dilakukan. Bukti potong PPh 23 (jika ada) bisa ditandai dari halaman invoice.",
  },
  sandbox: {
    subject: (d) => `Pembayaran uji berhasil: ${d.invoiceNumber}`,
    badge: { text: "MODE UJI — tidak ada uang sungguhan", tone: "warn" },
    lead: (d) =>
      `Pembayaran uji untuk invoice ${d.invoiceNumber} berhasil. Akun Midtrans masih memakai kunci sandbox, jadi invoice tidak berubah.`,
    next: "Ganti ke kunci production di Pengaturan agar klien bisa membayar sungguhan.",
  },
  overpaid: {
    subject: (d) => `Kelebihan bayar: ${d.invoiceNumber}`,
    badge: { text: "Kelebihan bayar", tone: "danger" },
    lead: (d) =>
      `Pembayaran Midtrans masuk untuk invoice ${d.invoiceNumber} (${d.projectName}), padahal invoice ini sudah lunas. Pembayarannya tetap dicatat.`,
    next: "Periksa pembayarannya, lalu kembalikan kelebihannya lewat dashboard Midtrans.",
  },
  void: {
    subject: (d) => `Pembayaran masuk, invoice sudah dibatalkan: ${d.invoiceNumber}`,
    badge: { text: "Invoice sudah dibatalkan", tone: "danger" },
    lead: (d) =>
      `Pembayaran Midtrans masuk untuk invoice ${d.invoiceNumber} (${d.projectName}) yang sudah dibatalkan. Pembayarannya dicatat, invoice tetap dibatalkan.`,
    next: "Kembalikan dana lewat dashboard Midtrans, atau hubungi klien.",
  },
  refunded: {
    subject: (d) => `Pembayaran Midtrans dikembalikan: ${d.invoiceNumber}`,
    badge: { text: "Dikembalikan", tone: "warn" },
    lead: (d) =>
      `Midtrans melaporkan pembayaran invoice ${d.invoiceNumber} (${d.projectName}) dikembalikan atau di-chargeback. Invoice tidak diubah otomatis.`,
    next: "Jika dananya memang kembali ke klien, hapus pembayaran Midtrans di invoice dengan alasannya.",
  },
};

function onlinePaymentEmail(d: OnlinePaymentData, brand: EmailBrand): RenderedEmail {
  const copy = PAYMENT_COPY[d.variant];
  const details: [string, string][] = [
    ["Invoice", d.invoiceNumber],
    ["Project", d.projectName],
    ["Metode", d.paymentType || "-"],
    ["Order ID", d.orderId],
    d.kind === "online_payment_received"
      ? ["Tanggal bayar", formatTanggal(d.paidOn)]
      : ["Status Midtrans", d.transactionStatus],
  ];
  return {
    subject: copy.subject(d),
    ...layout(brand, copy.subject(d), copy.lead(d), [
      card({
        label: "Jumlah",
        value: formatRupiah(d.amount),
        badge: copy.badge,
        details: rows(details),
      }),
      para(copy.next),
      button("Buka invoice", d.href),
    ]),
  };
}

/** Subject, HTML and plain text for one email. Copy is Indonesian. */
export function renderEmail(data: EmailData, brand: EmailBrand): RenderedEmail {
  switch (data.kind) {
    case "approval_request":
    case "approval_reminder": {
      const since = formatTanggal(data.submittedOn);
      const request = data.kind === "approval_request";
      const subject = request
        ? `Perlu persetujuan: ${data.milestoneTitle} — ${data.projectName}`
        : `Pengingat: ${data.milestoneTitle} menunggu persetujuan sejak ${since}`;
      const lead = request
        ? `Milestone pada project ${data.projectName} sudah selesai dan menunggu persetujuan Anda.`
        : `Milestone pada project ${data.projectName} masih menunggu persetujuan Anda sejak ${since}.`;
      return {
        subject,
        ...layout(
          brand,
          `${data.milestoneTitle} di ${data.projectName} menunggu persetujuan Anda`,
          lead,
          [
            card({
              label: "Milestone",
              value: data.milestoneTitle,
              small: true,
              badge: request
                ? { text: "Perlu persetujuan", tone: "info" }
                : { text: `Menunggu sejak ${since}`, tone: "warn" },
              details: rows([
                ["Project", data.projectName],
                ["Diajukan", since],
              ]),
            }),
            para("Silakan tinjau hasilnya, lalu setujui atau minta revisi."),
            button("Tinjau & Setujui", data.href),
          ]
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
          ? `Berikut invoice untuk project ${data.projectName}.`
          : `Invoice ${data.invoiceNumber} untuk project ${data.projectName} ${REMINDER_LEAD[data.stage ?? "due_soon"]}.`;
      const partial = data.outstanding < data.total;
      const preview = `${partial ? "Sisa tagihan" : "Total tagihan"} ${formatRupiah(partial ? data.outstanding : data.total)}, jatuh tempo ${due}`;
      return { subject, ...layout(brand, preview, lead, invoiceParts(data)) };
    }
    case "weekly_summary": {
      const unsubscribe: Part = {
        html: `<a href="${escapeHtml(data.unsubscribeHref)}" style="color:${MUTED}">Berhenti menerima update mingguan</a>`,
        text: `Berhenti menerima update mingguan: ${data.unsubscribeHref}`,
      };
      const range = formatRange(data.weekStart, data.weekEnd);
      return {
        subject: `Update mingguan ${data.projectName} — ${range}`,
        ...layout(
          brand,
          weeklyPreview(data),
          `Ini ringkasan project ${data.projectName} untuk ${range}.`,
          weeklyParts(data),
          unsubscribe
        ),
      };
    }
    case "intake_submitted": {
      const who = (data.companyName || data.contactName).trim();
      const title = data.projectTitle || data.companyName || "Tanpa judul";
      // A website lead's title already names the company ("Website – Kopi Ana").
      const suffix = who && !title.toLowerCase().includes(who.toLowerCase()) ? ` — ${who}` : "";
      return {
        subject: `Calon project baru: ${title}${suffix}`,
        ...layout(
          brand,
          `${who || "Calon klien"} mengirim kebutuhan project lewat ${SOURCE_LABEL[data.source].toLowerCase()}`,
          `Ada calon project baru${who ? ` dari ${who}` : ""} yang menunggu ditinjau.`,
          intakeParts(data)
        ),
      };
    }
    case "project_created":
      return {
        subject: `Project baru: ${data.projectName}`,
        ...layout(
          brand,
          `${data.projectName} dibuat oleh ${data.createdByName}`,
          data.fromIntake
            ? `Calon project disetujui dan kini menjadi project ${data.projectName}.`
            : `Project ${data.projectName} baru saja dibuat.`,
          projectParts(data)
        ),
      };
    case "online_payment_received":
    case "online_payment_alert":
      return onlinePaymentEmail(data, brand);
  }
}
