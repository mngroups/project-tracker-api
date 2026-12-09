import { type EmailBrand, type EmailData, renderEmail } from "../templates.js";

const brand: EmailBrand = { orgName: "PT Acme", hasLogo: false, address: null, canReply: false };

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
    expect(renderEmail(data, brand).subject).toBe(subject);
  });
});

describe("renderEmail bodies", () => {
  it("escapes user text", () => {
    const { html } = renderEmail(
      { ...approval, milestoneTitle: "<script>x</script>" },
      { ...brand, orgName: "A&B" }
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("A&amp;B");
  });

  it("invoice email shows outstanding when partially paid", () => {
    const { html, text } = renderEmail({ ...invoice, outstanding: 5_000_000 }, brand);
    expect(html).toContain("Sisa tagihan");
    expect(html).toContain("Rp 5.000.000");
    expect(text).toContain("Sisa tagihan: Rp 5.000.000");
  });

  it("fully unpaid invoice shows the total without a separate outstanding line", () => {
    const { html } = renderEmail(invoice, brand);
    expect(html).toContain("Rp 10.000.000");
    expect(html).not.toContain("Sisa tagihan");
    expect(html).toContain("BCA");
    expect(html).toContain("1234567890");
  });

  it("weekly summary carries the unsubscribe link, action emails do not", () => {
    expect(renderEmail(weekly, brand).html).toContain("https://app.test/email/berhenti?t=tok");
    expect(renderEmail(weekly, brand).html).toContain("Berhenti menerima update mingguan");
    expect(renderEmail(approval, brand).html).not.toContain("Berhenti menerima");
  });

  it("weekly summary shows progress, milestones and open invoices", () => {
    const { html } = renderEmail(weekly, brand);
    expect(html).toContain("45%");
    expect(html).toContain("Desain UI");
    expect(html).toContain("INV/2026/12/0001");
  });

  it("text version contains the button href and the footer", () => {
    const { text, html } = renderEmail(approval, brand);
    expect(text).toContain(approval.href);
    expect(html).toContain(approval.href.replaceAll("&", "&amp;"));
    expect(text).toContain("Dikirim otomatis oleh Project Tracker");
  });

  it("header shows the logo instead of the name when the org has one", () => {
    const header = (html: string) => html.slice(0, html.indexOf("Halo,"));
    const withLogo = header(renderEmail(approval, { ...brand, hasLogo: true }).html);
    expect(withLogo).toContain('src="cid:org-logo"');
    expect(withLogo).toContain('alt="PT Acme"');
    expect(withLogo).not.toContain(">PT Acme<");
    const noLogo = header(renderEmail(approval, brand).html);
    expect(noLogo).not.toContain("cid:org-logo");
    expect(noLogo).toContain(">PT Acme<");
  });

  it.each([
    [approval, "Desain UI di Website Toko X menunggu persetujuan Anda"],
    [invoice, "Total tagihan Rp 10.000.000, jatuh tempo 23 Desember 2026"],
    [weekly, "Progress 45% (+10%) · 4 task selesai minggu ini"],
  ])("%#: carries a hidden inbox preview line", (data, preview) => {
    const { html } = renderEmail(data, brand);
    expect(html).toMatch(/<div style="display:none[^"]*">/);
    expect(html).toContain(preview);
  });

  it("footer carries the Project Tracker logo under 'Didukung oleh'", () => {
    const { html, text } = renderEmail(invoice, brand);
    expect(html).toContain("Didukung oleh");
    expect(html).toContain('src="cid:pt-logo"');
    expect(text).toContain("Didukung oleh Project Tracker");
  });

  it("footer shows the issuer address and a reply hint only when replies reach someone", () => {
    const rich = renderEmail(invoice, {
      ...brand,
      address: "Jl. Merdeka 1\nJakarta",
      canReply: true,
    });
    expect(rich.html).toContain("Jl. Merdeka 1<br>Jakarta");
    expect(rich.html).toContain("Balas email ini");
    expect(rich.text).toContain("Jl. Merdeka 1");
    expect(renderEmail(invoice, brand).html).not.toContain("Balas email ini");
  });

  it("greets the reader and leads the invoice card with the amount due", () => {
    const { html } = renderEmail({ ...invoice, outstanding: 5_000_000 }, brand);
    expect(html).toContain("Halo,");
    expect(html.indexOf("Rp 5.000.000")).toBeLessThan(html.indexOf("Rp 10.000.000"));
    expect(html).toContain("PDF invoice terlampir");
  });

  it("reminder shows its stage as a badge", () => {
    const { html } = renderEmail({ ...invoice, kind: "invoice_reminder", stage: "overdue" }, brand);
    expect(html).toContain("Lewat jatuh tempo");
  });
});
