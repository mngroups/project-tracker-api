import { type EmailData, renderEmail } from "../templates.js";

const approval: EmailData = {
  kind: "approval_request",
  projectName: "Website Toko X",
  milestoneTitle: "Desain UI",
  submittedOn: "2026-12-09",
  href: "https://app.test/projects/p1?tab=milestone&modal=approval&target=m1",
};
const invoice: EmailData = {
  kind: "invoice_issued",
  projectName: "Website Toko X",
  invoiceNumber: "INV/2026/12/0001",
  total: 10_000_000,
  outstanding: 10_000_000,
  dueDate: "2026-12-23",
  bank: { name: "BCA", account: "1234567890", holder: "PT Acme" },
  href: "https://app.test/projects/p1?tab=pembayaran&modal=invoice&target=i1",
};
const weekly: EmailData = {
  kind: "weekly_summary",
  projectName: "Website Toko X",
  weekStart: "2026-11-30",
  weekEnd: "2026-12-06",
  summary: {
    tasks_done: 4,
    files_added: 1,
    milestones: [{ title: "Desain UI", type: "milestone_approved" }],
    progress: 45,
    progress_delta: 10,
    forecast: null,
    empty: false,
  },
  openInvoices: [{ number: "INV/2026/12/0001", outstanding: 5_000_000, dueDate: "2026-12-23" }],
  href: "https://app.test/projects/p1",
  unsubscribeHref: "https://app.test/email/berhenti?t=tok",
};

describe("renderEmail subjects", () => {
  it.each([
    [approval, "Perlu persetujuan: Desain UI — Website Toko X"],
    [
      { ...approval, kind: "approval_reminder" } as EmailData,
      "Pengingat: Desain UI menunggu persetujuan sejak 9 Desember 2026",
    ],
    [invoice, "Invoice INV/2026/12/0001 — Website Toko X"],
    [
      { ...invoice, kind: "invoice_reminder", stage: "due_soon" } as EmailData,
      "Invoice INV/2026/12/0001 jatuh tempo 23 Desember 2026",
    ],
    [
      { ...invoice, kind: "invoice_reminder", stage: "due_today" } as EmailData,
      "Invoice INV/2026/12/0001 jatuh tempo 23 Desember 2026",
    ],
    [
      { ...invoice, kind: "invoice_reminder", stage: "overdue" } as EmailData,
      "Invoice INV/2026/12/0001 sudah lewat jatuh tempo",
    ],
    [weekly, "Update mingguan Website Toko X — 30 November – 6 Desember 2026"],
  ])("%#: %s", (data, subject) => {
    expect(renderEmail(data, "PT Acme").subject).toBe(subject);
  });
});

describe("renderEmail bodies", () => {
  it("escapes user text", () => {
    const { html } = renderEmail({ ...approval, milestoneTitle: "<script>x</script>" }, "A&B");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("A&amp;B");
  });

  it("invoice email shows outstanding when partially paid", () => {
    const { html, text } = renderEmail({ ...invoice, outstanding: 5_000_000 }, "PT Acme");
    expect(html).toContain("Sisa tagihan");
    expect(html).toContain("Rp 5.000.000");
    expect(text).toContain("Sisa tagihan: Rp 5.000.000");
  });

  it("fully unpaid invoice shows the total without a separate outstanding line", () => {
    const { html } = renderEmail(invoice, "PT Acme");
    expect(html).toContain("Rp 10.000.000");
    expect(html).not.toContain("Sisa tagihan");
    expect(html).toContain("BCA");
    expect(html).toContain("1234567890");
  });

  it("weekly summary carries the unsubscribe link, action emails do not", () => {
    expect(renderEmail(weekly, "PT Acme").html).toContain("https://app.test/email/berhenti?t=tok");
    expect(renderEmail(weekly, "PT Acme").html).toContain("Berhenti menerima update mingguan");
    expect(renderEmail(approval, "PT Acme").html).not.toContain("Berhenti menerima");
  });

  it("weekly summary shows progress, milestones and open invoices", () => {
    const { html } = renderEmail(weekly, "PT Acme");
    expect(html).toContain("45%");
    expect(html).toContain("Desain UI");
    expect(html).toContain("INV/2026/12/0001");
  });

  it("text version contains the button href and the footer", () => {
    const { text, html } = renderEmail(approval, "PT Acme");
    expect(text).toContain(approval.href);
    expect(html).toContain(approval.href.replaceAll("&", "&amp;"));
    expect(text).toContain("Email ini dikirim otomatis oleh Project Tracker");
  });
});
