import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import type { InvoiceDetail, InvoiceSnapshot } from "../../billing/schema.js";
import { DEFAULT_LAYOUT, renderInvoicePdf } from "../render.js";

const SAMPLE = new URL(
  "../../../../../docs/superpowers/specs/assets/2026-12-07-letterhead-template.png",
  import.meta.url
);

const snapshot: InvoiceSnapshot = {
  issuer: {
    issuer_name: "PT Monexa Digital",
    issuer_address: "Jl. Contoh 1, Jakarta",
    issuer_npwp: "01.234.567.8-901.000",
    issuer_phone: null,
    issuer_email: "finance@monexa.test",
    bank_name: "BCA",
    bank_account: "1234567890",
    bank_holder: "PT Monexa Digital",
    invoice_prefix: "INV",
    default_due_days: 14,
    footer_note: "Terima kasih atas kepercayaan Anda.",
  },
  client: { name: "PT Klien Sejahtera", address: "Jl. Klien 2", npwp: null, email: null },
  project: { code: "P-2026-001", name: "Website Toko" },
  org: { slug: "monexa", name: "Monexa" },
  letterhead: { id: "00000000-0000-4000-8000-000000000001", s3Key: "k", layout: DEFAULT_LAYOUT },
};

function invoice(items: number): InvoiceDetail {
  return {
    id: "00000000-0000-4000-8000-000000000002",
    project_id: "00000000-0000-4000-8000-000000000003",
    number: "INV/2026/12/0001",
    status: "issued",
    term_id: null,
    issue_date: "2026-12-07",
    due_date: "2026-12-21",
    subtotal: 20_000_000,
    dpp: 18_333_333,
    ppn: 2_199_999,
    total: 22_199_999,
    ppn_enabled: true,
    notes: "",
    settled: 0,
    items: Array.from({ length: items }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      description: `Pekerjaan ${i + 1}`,
      qty: 1,
      unit_price: 500_000,
      amount: 500_000,
    })),
    payments: [],
    snapshot,
  };
}

const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;

describe("renderInvoicePdf", () => {
  it("renders on the letterhead with a logo", async () => {
    const background = existsSync(SAMPLE) ? readFileSync(SAMPLE) : null;
    const logo = await sharp({
      create: { width: 200, height: 60, channels: 4, background: "#0a7" },
    })
      .png()
      .toBuffer();
    const pdf = await renderInvoicePdf({ invoice: invoice(2), snapshot, logo, background });
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(pages(pdf)).toBe(1);
  });

  it("flows long invoices onto more pages", async () => {
    const pdf = await renderInvoicePdf({
      invoice: invoice(40),
      snapshot,
      logo: null,
      background: null,
    });
    expect(pages(pdf)).toBeGreaterThanOrEqual(2);
  });

  it("renders without logo, letterhead or PPN", async () => {
    const plain = { ...invoice(1), ppn_enabled: false, dpp: 0, ppn: 0, total: 20_000_000 };
    const pdf = await renderInvoicePdf({
      invoice: plain,
      snapshot: { ...snapshot, letterhead: null },
      logo: null,
      background: null,
      draft: true,
    });
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  });
});

describe("fitBox", () => {
  it("scales a logo down into the slot, keeping its aspect ratio", async () => {
    const { fitBox } = await import("../render.js");
    expect(fitBox({ width: 1000, height: 300 }, { maxWidth: 70, maxHeight: 17 })).toEqual({
      width: 56.67,
      height: 17,
    });
    expect(fitBox({ width: 1000, height: 100 }, { maxWidth: 70, maxHeight: 17 })).toEqual({
      width: 70,
      height: 7,
    });
  });
});
