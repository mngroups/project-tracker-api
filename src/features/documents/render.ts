import { Document, Image, Page, renderToBuffer, StyleSheet, Text, View } from "@react-pdf/renderer";
import { type ComponentType, createElement as h, type ReactElement, type ReactNode } from "react";
import sharp from "sharp";
import type { InvoiceDetail, InvoiceSnapshot, LetterheadLayout } from "../billing/schema.js";
import { formatRupiah } from "./rupiah.js";
import { terbilang } from "./terbilang.js";

/** Measured from the sample letterhead (A4, waves top and bottom). Millimetres. */
export const DEFAULT_LAYOUT: LetterheadLayout = {
  logo: { x: 12, y: 8, maxHeight: 17, maxWidth: 70 },
  content: { top: 42, bottom: 45, left: 20, right: 20 },
  logoFirstPageOnly: false,
};
/** Without a letterhead: a plain page with room for the logo header. */
const PLAIN_LAYOUT: LetterheadLayout = {
  ...DEFAULT_LAYOUT,
  logo: { x: 20, y: 12, maxHeight: 15, maxWidth: 70 },
  content: { top: 35, bottom: 20, left: 20, right: 20 },
};

const MM = 72 / 25.4;
const A4 = { width: 595.28, height: 841.89 };
const BLUE = "#0b6e99";
const MUTED = "#555555";

const s = StyleSheet.create({
  body: { fontFamily: "Helvetica", fontSize: 9.5, color: "#1a1a1a", lineHeight: 1.35 },
  title: { fontFamily: "Helvetica-Bold", fontSize: 20, color: BLUE, letterSpacing: 1 },
  bold: { fontFamily: "Helvetica-Bold" },
  muted: { color: MUTED },
  row: { flexDirection: "row" },
  between: { flexDirection: "row", justifyContent: "space-between" },
  label: { fontSize: 8, color: MUTED, textTransform: "uppercase", marginBottom: 2 },
  th: {
    flexDirection: "row",
    backgroundColor: BLUE,
    color: "#ffffff",
    fontFamily: "Helvetica-Bold",
    paddingVertical: 5,
    paddingHorizontal: 6,
  },
  tr: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#cccccc",
    paddingVertical: 5,
    paddingHorizontal: 6,
  },
  watermark: {
    position: "absolute",
    top: 380,
    left: 120,
    fontSize: 110,
    color: "#d0d0d0",
    opacity: 0.35,
    transform: "rotate(-30deg)",
    fontFamily: "Helvetica-Bold",
  },
});

const COLS = { no: 22, desc: 0, qty: 40, price: 95, amount: 100 };

/** React-PDF wants a format hint for raw bytes. */
const imageSource = (data: Buffer) => ({
  data,
  format: data[0] === 0x89 ? ("png" as const) : ("jpg" as const),
});

// createElement's overloads resolve React-PDF's Text to the SVG signature; the props are
// checked by React-PDF at render time instead.
const PdfText = Text as unknown as ComponentType<Record<string, unknown>>;
const t = (style: object | object[] | undefined, children: ReactNode, extra: object = {}) =>
  h(PdfText, { style, ...extra }, children);

const dateId = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("id-ID", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(`${iso}T00:00:00Z`))
    : "-";

/** The largest size of `img` inside the slot, aspect kept, rounded to 0.01 mm. */
export function fitBox(
  img: { width: number; height: number },
  slot: { maxWidth: number; maxHeight: number }
): { width: number; height: number } {
  const scale = Math.min(slot.maxWidth / img.width, slot.maxHeight / img.height);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { width: round(img.width * scale), height: round(img.height * scale) };
}

export type DocumentPageInput = {
  layout: LetterheadLayout | null;
  background: Buffer | null;
  logo: { data: Buffer; width: number; height: number } | null;
  orgName: string;
  draft?: boolean;
  children: ReactNode[];
};

/** One A4 page flow on the org's letterhead: background and logo on every page. */
export function documentPage(p: DocumentPageInput): ReactElement {
  const layout = p.layout ?? PLAIN_LAYOUT;
  const { logo: slot, content } = layout;
  const logoFixed = !layout.logoFirstPageOnly;
  const logoBox = { position: "absolute" as const, top: slot.y * MM, left: slot.x * MM };
  return h(
    Page,
    {
      size: "A4",
      style: {
        ...s.body,
        paddingTop: content.top * MM,
        paddingBottom: content.bottom * MM,
        paddingLeft: content.left * MM,
        paddingRight: content.right * MM,
      },
    },
    p.background &&
      h(Image, {
        fixed: true,
        src: imageSource(p.background),
        style: { position: "absolute", top: 0, left: 0, width: A4.width, height: A4.height },
      }),
    p.logo
      ? h(Image, {
          fixed: logoFixed,
          src: imageSource(p.logo.data),
          style: (() => {
            const box = fitBox(p.logo, slot);
            return { ...logoBox, width: box.width * MM, height: box.height * MM };
          })(),
        })
      : t({ ...logoBox, ...s.bold, fontSize: 14, color: BLUE }, p.orgName, { fixed: logoFixed }),
    p.draft && t(s.watermark, "DRAFT", { fixed: true }),
    ...p.children,
    t(
      {
        position: "absolute",
        bottom: (content.bottom - 8) * MM,
        right: content.right * MM,
        fontSize: 7.5,
        color: MUTED,
      },
      undefined,
      {
        fixed: true,
        render: ({ pageNumber, totalPages }: { pageNumber: number; totalPages: number }) =>
          totalPages > 1 ? `Halaman ${pageNumber} dari ${totalPages}` : "",
      }
    )
  );
}

function invoiceBody(inv: InvoiceDetail, snap: InvoiceSnapshot): ReactNode[] {
  const { issuer, client } = snap;
  const party = (label: string, lines: (string | null)[]) =>
    h(
      View,
      { style: { width: "48%" } },
      t(s.label, label),
      ...lines.filter(Boolean).map((line, i) => t(i === 0 ? s.bold : undefined, line))
    );
  const cell = (width: number, text: string, align: "left" | "right" = "left", style?: object) =>
    t({ ...(width ? { width } : { flex: 1 }), textAlign: align, ...style }, text);
  const totalRow = (label: string, value: number, strong = false) =>
    h(
      View,
      {
        style: {
          ...s.between,
          paddingVertical: 2,
          ...(strong && { borderTopWidth: 1, borderTopColor: BLUE, marginTop: 3, paddingTop: 5 }),
        },
      },
      t(strong ? [s.bold, { fontSize: 11 }] : s.muted, label),
      t(strong ? [s.bold, { fontSize: 11, color: BLUE }] : undefined, formatRupiah(value))
    );

  return [
    h(
      View,
      { key: "head", style: { ...s.between, alignItems: "flex-end", marginBottom: 14 } },
      t(s.title, "INVOICE"),
      h(
        View,
        { style: { alignItems: "flex-end" } },
        t(s.bold, inv.number ?? "DRAFT"),
        t(s.muted, `Tanggal: ${dateId(inv.issue_date)}`),
        t(s.muted, `Jatuh tempo: ${dateId(inv.due_date)}`)
      )
    ),
    h(
      View,
      { key: "parties", style: { ...s.between, marginBottom: 14 } },
      party("Dari", [
        issuer.issuer_name,
        issuer.issuer_address,
        issuer.issuer_npwp && `NPWP: ${issuer.issuer_npwp}`,
        issuer.issuer_email,
        issuer.issuer_phone,
      ]),
      party("Kepada", [
        client.name,
        client.address,
        client.npwp && `NPWP: ${client.npwp}`,
        client.email,
      ])
    ),
    t({ key: "project", marginBottom: 8 }, `Proyek: ${snap.project.name} (${snap.project.code})`),
    h(
      View,
      { key: "th", style: s.th, fixed: true },
      cell(COLS.no, "No"),
      cell(COLS.desc, "Deskripsi"),
      cell(COLS.qty, "Qty", "right"),
      cell(COLS.price, "Harga", "right"),
      cell(COLS.amount, "Jumlah", "right")
    ),
    ...inv.items.map((item, i) =>
      h(
        View,
        { key: item.id, style: s.tr, wrap: false },
        cell(COLS.no, String(i + 1)),
        cell(COLS.desc, item.description),
        cell(COLS.qty, String(item.qty), "right"),
        cell(COLS.price, formatRupiah(item.unit_price), "right"),
        cell(COLS.amount, formatRupiah(item.amount), "right")
      )
    ),
    h(
      View,
      {
        key: "totals",
        wrap: false,
        style: { flexDirection: "row", justifyContent: "flex-end", marginTop: 10 },
      },
      h(
        View,
        { style: { width: 230 } },
        totalRow("Subtotal", inv.subtotal),
        ...(inv.ppn_enabled
          ? [totalRow("DPP Nilai Lain (11/12)", inv.dpp), totalRow("PPN 12%", inv.ppn)]
          : []),
        totalRow("Total", inv.total, true)
      )
    ),
    ...(inv.pph23_enabled
      ? [
          t(
            [s.muted, { marginTop: 6, textAlign: "right" }],
            `Bila dipotong PPh 23 (2% × subtotal): ${formatRupiah(inv.pph23_expected)}. ` +
              `Jumlah dibayar: ${formatRupiah(inv.total - inv.pph23_expected)}`,
            { key: "pph23" }
          ),
        ]
      : []),
    h(
      View,
      {
        key: "words",
        wrap: false,
        style: { marginTop: 10, padding: 8, backgroundColor: "#eef6fa" },
      },
      t(s.label, "Terbilang"),
      t({ fontFamily: "Helvetica-Oblique" }, terbilang(inv.total))
    ),
    h(
      View,
      { key: "pay", wrap: false, style: { ...s.between, marginTop: 16 } },
      h(
        View,
        { style: { width: "55%" } },
        t(s.label, "Pembayaran ke"),
        t(s.bold, issuer.bank_name),
        t(undefined, `No. rekening ${issuer.bank_account}`),
        t(undefined, `a.n. ${issuer.bank_holder}`),
        ...(inv.notes ? [t({ marginTop: 8 }, inv.notes)] : []),
        ...(issuer.footer_note ? [t([s.muted, { marginTop: 8 }], issuer.footer_note)] : [])
      ),
      h(
        View,
        { style: { width: "35%", alignItems: "center" } },
        t(undefined, "Hormat kami,"),
        h(View, { style: { height: 50 } }),
        t(
          [s.bold, { borderTopWidth: 0.5, borderTopColor: "#999999", paddingTop: 3 }],
          issuer.issuer_name
        )
      )
    ),
  ];
}

export type RenderInvoiceInput = {
  invoice: InvoiceDetail;
  snapshot: InvoiceSnapshot;
  logo: Buffer | null;
  background: Buffer | null;
  /** Draft or preview: watermark it. */
  draft?: boolean;
};

/** Pixel size of an image; null (no logo) when it cannot be read. */
async function sized(data: Buffer | null) {
  if (!data) return null;
  try {
    const { width, height } = await sharp(data).metadata();
    return width && height ? { data, width, height } : null;
  } catch {
    return null;
  }
}

export async function renderInvoicePdf(input: RenderInvoiceInput): Promise<Buffer> {
  const { invoice, snapshot } = input;
  const doc = h(
    Document,
    {
      title: invoice.number ?? "Draft invoice",
      author: snapshot.issuer.issuer_name,
      language: "id",
    },
    documentPage({
      layout: snapshot.letterhead?.layout ?? null,
      background: snapshot.letterhead ? input.background : null,
      logo: await sized(input.logo),
      orgName: snapshot.org.name || snapshot.issuer.issuer_name,
      draft: input.draft,
      children: invoiceBody(invoice, snapshot),
    })
  );
  return renderToBuffer(doc as Parameters<typeof renderToBuffer>[0]);
}
