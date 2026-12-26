/**
 * Writes a sample invoice PDF on a letterhead, to eyeball the layout:
 *   pnpm tsx scripts/render-sample-invoice.ts <letterhead.png|jpg> [logo.png] [out.pdf] [items]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { computeTotals } from "../src/features/billing/money.js";
import { DEFAULT_LAYOUT, renderInvoicePdf } from "../src/features/documents/render.js";

const [bgPath, logoPath, out = "sample-invoice.pdf", count = "3"] = process.argv.slice(2);
const items = Array.from({ length: Number(count) }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  description: i === 0 ? "Termin 2: Desain UI/UX dan prototipe" : `Pekerjaan tambahan ${i}`,
  qty: 1,
  unit_price: i === 0 ? 20_000_000 : 1_500_000,
  amount: i === 0 ? 20_000_000 : 1_500_000,
}));
const totals = computeTotals(
  items.reduce((s, i) => s + i.amount, 0),
  true
);
const snapshot = {
  issuer: {
    issuer_name: "PT Monexa Digital Solutions",
    issuer_address: "Jl. Jend. Sudirman No. 1, Jakarta Selatan 12190",
    issuer_npwp: "01.234.567.8-901.000",
    issuer_phone: "021-555-0101",
    issuer_email: "finance@monexa.id",
    bank_name: "Bank Central Asia (BCA)",
    bank_account: "123 456 7890",
    bank_holder: "PT Monexa Digital Solutions",
    invoice_prefix: "INV",
    default_due_days: 14,
    footer_note: "Mohon cantumkan nomor invoice pada berita transfer.",
  },
  client: {
    name: "PT Klien Sejahtera Abadi",
    address: "Jl. Gatot Subroto Kav. 5, Jakarta",
    npwp: "02.345.678.9-012.000",
    email: "ap@klien.co.id",
  },
  project: { code: "PRJ-2026-014", name: "Website & Aplikasi Toko Online" },
  org: { slug: "monexa", name: "Monexa" },
  letterhead: bgPath
    ? { id: "00000000-0000-4000-8000-000000000001", s3Key: "x", layout: DEFAULT_LAYOUT }
    : null,
};
const pdf = await renderInvoicePdf({
  invoice: {
    id: "00000000-0000-4000-8000-000000000002",
    project_id: "00000000-0000-4000-8000-000000000003",
    number: "INV/2026/12/0001",
    status: "issued",
    term_id: null,
    issue_date: "2026-12-07",
    due_date: "2026-12-21",
    ...totals,
    ppn_enabled: true,
    pph23_enabled: false,
    pph23_expected: 0,
    amount_due: totals.total,
    pay_url: null,
    notes: "",
    settled: 0,
    items,
    payments: [],
    snapshot,
  },
  snapshot,
  background: bgPath ? readFileSync(bgPath) : null,
  logo: logoPath ? readFileSync(logoPath) : null,
});
writeFileSync(out, pdf);
console.log(`wrote ${out} (${pdf.length} bytes)`);
