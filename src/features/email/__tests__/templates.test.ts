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

  it("invoice email offers Bayar online only when it carries a pay link", () => {
    const payHref = "https://app.test/bayar/tok";
    const { html, text } = renderEmail({ ...invoice, payHref, amountDue: 9_800_000 }, brand);
    expect(html).toContain(`href="${payHref}"`);
    expect(html).toContain("Bayar online");
    expect(text).toContain(`Bayar online: ${payHref}`);
    expect(text).toContain("Bayar Rp 9.800.000 langsung dari link ini");

    const plain = renderEmail(invoice, brand);
    expect(plain.html).not.toContain("Bayar online");
    expect(plain.text).not.toContain("langsung dari link ini");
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

describe("staff emails", () => {
  const intake: EmailData = {
    kind: "intake_submitted",
    companyName: "PT Maju",
    contactName: "Pak Budi",
    contactEmail: "budi@maju.id",
    contactPhone: "0812",
    projectTitle: "Portal Pelanggan",
    source: "invite",
    submittedOn: "2026-12-19",
    href: "https://app.test/calon-project/i1",
  };
  const project: EmailData = {
    kind: "project_created",
    projectName: "Portal Pelanggan",
    code: "PRT",
    createdByName: "Rina",
    fromIntake: false,
    startDate: null,
    targetDate: "2027-03-31",
    href: "https://app.test/projects/p1",
  };

  it("describes a calon project with its contact, source and link", () => {
    const out = renderEmail(intake, brand);
    expect(out.subject).toBe("Calon project baru: Portal Pelanggan — PT Maju");
    expect(out.text).toContain("Ada calon project baru dari PT Maju yang menunggu ditinjau.");
    for (const line of [
      "Perusahaan: PT Maju",
      "Telepon: 0812",
      "Sumber: Undangan",
      "Masuk: 19 Desember 2026",
    ]) {
      expect(out.text).toContain(line);
    }
    expect(out.text).toContain("Lihat calon project: https://app.test/calon-project/i1");
  });

  it("falls back when a calon project has no title, company or phone", () => {
    const out = renderEmail(
      { ...intake, projectTitle: "", companyName: "", contactName: "", contactPhone: "" },
      brand
    );
    expect(out.subject).toBe("Calon project baru: Tanpa judul");
    expect(renderEmail({ ...intake, projectTitle: "Website – PT Maju" }, brand).subject).toBe(
      "Calon project baru: Website – PT Maju"
    );
    expect(out.text).toContain("Ada calon project baru yang menunggu ditinjau.");
    expect(out.text).toContain("Kontak: -");
    expect(out.text).not.toContain("Telepon:");
    expect(out.text).not.toContain("Perusahaan:");
  });

  it("describes a new project, by hand or from a calon project", () => {
    const out = renderEmail(project, brand);
    expect(out.subject).toBe("Project baru: Portal Pelanggan");
    expect(out.text).toContain("Project Portal Pelanggan baru saja dibuat.");
    expect(out.text).toContain("[Project baru]");
    expect(out.text).toContain("Kode: PRT");
    expect(out.text).toContain("Target selesai: 31 Maret 2027");
    expect(out.text).not.toContain("Mulai:");
    const converted = renderEmail({ ...project, fromIntake: true, code: null }, brand);
    expect(converted.text).toContain(
      "Calon project disetujui dan kini menjadi project Portal Pelanggan."
    );
    expect(converted.text).toContain("[Dari calon project]");
    expect(converted.text).not.toContain("Kode:");
  });
});
