import { AppError } from "@mono/server-kit";
import type { Presigner } from "../../app.js";
import { type Caller, systemCaller } from "../../auth-context.js";
import type { LetterheadRow } from "../../db/schema/index.js";
import type { InvoicesService } from "../billing/invoices.js";
import { computeTotals } from "../billing/money.js";
import type { BillingRepository } from "../billing/repository.js";
import type {
  BillingProfile,
  InvoiceDetail,
  InvoiceSnapshot,
  LetterheadLayout,
  LetterheadSnapshot,
} from "../billing/schema.js";
import { requireBilling, toProfile } from "../billing/service.js";
import type { LetterheadRepository } from "./letterhead-repository.js";
import { fetchLogo, loadBackground } from "./logo.js";
import {
  LETTERHEAD_MAX_BYTES,
  LETTERHEAD_TYPES,
  type Letterhead,
  type PutLetterheadBody,
} from "./schema.js";

export const DOC_MESSAGES = {
  notFound: "Data tidak ditemukan",
  notA4: "Gambar harus berukuran A4 (rasio 1:1,414)",
  badKey: "File template tidak ditemukan, unggah ulang",
  noProfile: "Lengkapi profil penagihan terlebih dahulu",
} as const;

const A4_RATIO = 210 / 297;
const PREFIX = "letterheads";

const snapshotOf = (row: LetterheadRow): LetterheadSnapshot => ({
  id: row.id,
  s3Key: row.s3Key,
  layout: row.layout as LetterheadLayout,
});

const MAILABLE = new Set(["issued", "partially_paid", "paid"]);

/** `INV/2026/12/0001` → `INV-2026-12-0001.pdf`. */
export const pdfFilename = (number: string | null) =>
  `${(number ?? "draft-invoice").replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`;

export type DocumentsDeps = {
  letterheads: LetterheadRepository;
  billing: BillingRepository;
  invoices: Pick<InvoicesService, "get">;
  /** Presigner whose keys start with `letterheads/`. */
  presigner: Pick<Presigner, "presign" | "presignDownload" | "stat">;
  authIssuer: string;
  fetchImpl?: typeof fetch;
};

/** Letterheads and PDF rendering. No Fastify, no SQL. */
export function createDocumentsService(d: DocumentsDeps) {
  const fetchImpl = d.fetchImpl ?? fetch;

  async function present(row: LetterheadRow): Promise<Letterhead> {
    const { url } = await d.presigner.presignDownload({ key: row.s3Key, filename: "kop.jpg" });
    return {
      id: row.id,
      doc_type: row.docType,
      s3_key: row.s3Key,
      width: row.width,
      height: row.height,
      layout: row.layout as LetterheadLayout,
      url,
    };
  }

  async function mustProfile(caller: Caller): Promise<BillingProfile> {
    const profile = await d.billing.getProfile(caller.orgId);
    if (!profile) throw new AppError(422, DOC_MESSAGES.noProfile);
    return toProfile(profile);
  }

  async function render(invoice: InvoiceDetail, snapshot: InvoiceSnapshot, draft: boolean) {
    const [logo, background] = await Promise.all([
      fetchLogo(d.authIssuer, snapshot.org.slug, fetchImpl),
      snapshot.letterhead
        ? loadBackground(d.presigner, snapshot.letterhead.s3Key, fetchImpl)
        : Promise.resolve(null),
    ]);
    // Loaded on first use: the PDF renderer (React, fontkit, sharp) costs about a
    // second on every cold start, and only invoice PDFs need it.
    const { renderInvoicePdf } = await import("./render.js");
    return renderInvoicePdf({ invoice, snapshot, logo, background, draft });
  }

  async function letterheadFor(orgId: string): Promise<LetterheadSnapshot | null> {
    const row = await d.letterheads.forDocument(orgId, "invoice");
    return row ? snapshotOf(row) : null;
  }

  return {
    letterheadFor,

    async list(caller: Caller): Promise<Letterhead[]> {
      requireBilling(caller);
      return Promise.all((await d.letterheads.list(caller.orgId)).map(present));
    },

    presign(caller: Caller, body: { filename: string; content_type: string; size: number }) {
      requireBilling(caller);
      return d.presigner.presign({
        filename: body.filename,
        contentType: body.content_type,
        size: body.size,
        maxBytes: LETTERHEAD_MAX_BYTES,
        allowedTypes: LETTERHEAD_TYPES,
      });
    },

    async put(caller: Caller, body: PutLetterheadBody): Promise<Letterhead> {
      requireBilling(caller);
      if (Math.abs(body.width / body.height - A4_RATIO) > A4_RATIO * 0.02) {
        throw new AppError(422, DOC_MESSAGES.notA4);
      }
      if (!body.s3_key.startsWith(`${PREFIX}/`) || !(await d.presigner.stat(body.s3_key))) {
        throw new AppError(422, DOC_MESSAGES.badKey);
      }
      const row = await d.letterheads.upsert(caller.orgId, {
        docType: body.doc_type,
        s3Key: body.s3_key,
        width: body.width,
        height: body.height,
        layout: body.layout,
        updatedBy: caller.userId,
      });
      return present(row);
    },

    async setLayout(caller: Caller, id: string, layout: LetterheadLayout): Promise<Letterhead> {
      requireBilling(caller);
      const row = await d.letterheads.setLayout(caller.orgId, id, layout, caller.userId);
      if (!row) throw new AppError(404, DOC_MESSAGES.notFound);
      return present(row);
    },

    async remove(caller: Caller, id: string): Promise<null> {
      requireBilling(caller);
      if (!(await d.letterheads.remove(caller.orgId, id))) {
        throw new AppError(404, DOC_MESSAGES.notFound);
      }
      return null;
    },

    /** A sample invoice on a letterhead, to tune the layout before saving. */
    async preview(caller: Caller, body: { layout: LetterheadLayout; s3_key: string | null }) {
      requireBilling(caller);
      const issuer = await mustProfile(caller);
      const saved = await letterheadFor(caller.orgId);
      const s3Key = body.s3_key ?? saved?.s3Key ?? null;
      if (s3Key && !s3Key.startsWith(`${PREFIX}/`)) throw new AppError(422, DOC_MESSAGES.badKey);
      const totals = computeTotals(15_000_000, true);
      const snapshot: InvoiceSnapshot = {
        issuer,
        client: {
          name: "PT Contoh Klien",
          address: "Jl. Contoh No. 1, Jakarta",
          npwp: null,
          email: null,
        },
        project: { code: "CONTOH-001", name: "Contoh Proyek" },
        org: { slug: caller.orgSlug, name: caller.orgName },
        letterhead: s3Key
          ? { id: saved?.id ?? "00000000-0000-4000-8000-000000000000", s3Key, layout: body.layout }
          : null,
      };
      const invoice: InvoiceDetail = {
        id: "00000000-0000-4000-8000-000000000000",
        project_id: "00000000-0000-4000-8000-000000000000",
        number: `${issuer.invoice_prefix}/0000/00/0000`,
        status: "issued",
        term_id: null,
        issue_date: null,
        due_date: null,
        ...totals,
        ppn_enabled: true,
        pph23_enabled: false,
        pph23_expected: 0,
        amount_due: totals.total,
        pay_url: null,
        notes: "",
        settled: 0,
        items: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            description: "Contoh pekerjaan (pratinjau)",
            qty: 1,
            unit_price: 15_000_000,
            amount: 15_000_000,
          },
        ],
        payments: [],
        snapshot: null,
      };
      return render(invoice, snapshot, true);
    },

    /**
     * The invoice as a PDF. Issued: exactly as on issue (snapshot). Draft (team only, the
     * visibility rule of `invoices.get`): today's profile and letterhead, watermarked.
     */
    async invoicePdf(caller: Caller, id: string): Promise<{ filename: string; pdf: Buffer }> {
      const invoice = await d.invoices.get(caller, id);
      let snapshot = invoice.snapshot;
      if (!snapshot) {
        const project = await d.billing.findProject(caller.orgId, invoice.project_id);
        if (!project) throw new AppError(404, DOC_MESSAGES.notFound);
        snapshot = {
          issuer: await mustProfile(caller),
          client: {
            name: project.billingName ?? "-",
            address: project.billingAddress,
            npwp: project.billingNpwp,
            email: project.billingEmail,
          },
          project: { code: project.code, name: project.name },
          org: { slug: caller.orgSlug, name: caller.orgName },
          letterhead: await letterheadFor(caller.orgId),
        };
      }
      const draft = invoice.status === "draft" || invoice.status === "void";
      return { filename: pdfFilename(invoice.number), pdf: await render(invoice, snapshot, draft) };
    },

    /**
     * An issued invoice's PDF with no user (email attachments from cron or retries). Null for
     * a draft, a void invoice, or one outside the org: those must never be mailed.
     */
    async renderIssuedInvoicePdf(
      orgId: string,
      id: string
    ): Promise<{ filename: string; pdf: Buffer } | null> {
      const invoice = await d.invoices.get(systemCaller(orgId), id).catch((error: unknown) => {
        if (error instanceof AppError && error.code === 404) return null;
        throw error;
      });
      if (!invoice?.snapshot || !MAILABLE.has(invoice.status)) return null;
      return {
        filename: pdfFilename(invoice.number),
        pdf: await render(invoice, invoice.snapshot, false),
      };
    },
  };
}

export type DocumentsService = ReturnType<typeof createDocumentsService>;
