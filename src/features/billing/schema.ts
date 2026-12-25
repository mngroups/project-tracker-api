import { z } from "zod";
import {
  INVOICE_STATUSES,
  PAYMENT_SCHEMES,
  PAYMENT_SOURCES,
  TERM_STATUSES,
  TERM_TRIGGERS,
} from "../../db/schema/index.js";

const date = z.iso.date();
/** Whole rupiah. */
const rupiah = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);

export const billingProfileBodySchema = z.object({
  issuer_name: z.string().trim().min(1).max(150),
  issuer_address: z.string().trim().min(1).max(500),
  issuer_npwp: optionalText(30),
  issuer_phone: optionalText(30),
  issuer_email: optionalText(254),
  bank_name: z.string().trim().min(1).max(100),
  bank_account: z.string().trim().min(1).max(50),
  bank_holder: z.string().trim().min(1).max(150),
  invoice_prefix: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,20}$/, "Prefix hanya huruf, angka atau tanda minus"),
  default_due_days: z.number().int().min(0).max(365),
  footer_note: z.string().trim().max(500),
});
export type BillingProfileBody = z.output<typeof billingProfileBodySchema>;
export const billingProfileSchema = billingProfileBodySchema.extend({
  issuer_npwp: z.string().nullable(),
  issuer_phone: z.string().nullable(),
  issuer_email: z.string().nullable(),
});
export type BillingProfile = z.infer<typeof billingProfileSchema>;

export const projectBillingBodySchema = z.object({
  contract_value: rupiah.nullable(),
  ppn_enabled: z.boolean(),
  /** Omitted: the stored value is kept (older web clients do not send it). */
  pph23_enabled: z.boolean().optional(),
  billing_name: optionalText(150),
  billing_address: optionalText(500),
  billing_npwp: optionalText(30),
  billing_email: optionalText(254),
});
export type ProjectBillingBody = z.output<typeof projectBillingBodySchema>;

const middleSchema = z.discriminatedUnion("trigger", [
  z.object({ trigger: z.literal("date"), due_on: date }),
  z.object({ trigger: z.literal("milestone_approved"), milestone_id: z.uuid() }),
]);
export const presetBodySchema = z.discriminatedUnion("scheme", [
  z.object({
    scheme: z.literal("dp_terms"),
    percents: z.array(z.number().int().min(1).max(100)).min(2).max(12),
    middle: z.array(middleSchema).max(10),
  }),
  z.object({
    scheme: z.literal("per_milestone"),
    amounts: z
      .array(z.object({ milestone_id: z.uuid(), amount: rupiah }))
      .min(1)
      .max(50),
  }),
  z.object({ scheme: z.literal("lump_sum"), at: z.enum(["start", "end"]) }),
  z.object({
    scheme: z.literal("retainer"),
    amount: rupiah.min(1),
    day: z.number().int().min(1).max(28),
  }),
]);

export const createTermBodySchema = z.object({
  label: z.string().trim().min(1).max(100),
  amount: rupiah,
  trigger: z.enum(TERM_TRIGGERS),
  milestone_id: z.uuid().nullable(),
  due_on: date.nullable(),
});
export type CreateTermBody = z.infer<typeof createTermBodySchema>;
export const updateTermBodySchema = createTermBodySchema.partial();
export type UpdateTermBody = z.infer<typeof updateTermBodySchema>;

export const paymentTermSchema = z.object({
  id: z.uuid(),
  position: z.number().int(),
  label: z.string(),
  amount: z.number(),
  percent: z.number().nullable(),
  trigger: z.enum(TERM_TRIGGERS),
  milestone_id: z.uuid().nullable(),
  due_on: date.nullable(),
  period: z.string().nullable(),
  status: z.enum(TERM_STATUSES),
  /** The term's live invoice, if the caller may see it. */
  invoice_id: z.uuid().nullable(),
});
export type PaymentTerm = z.infer<typeof paymentTermSchema>;

export const invoiceSummarySchema = z.object({
  id: z.uuid(),
  number: z.string().nullable(),
  status: z.enum(INVOICE_STATUSES),
  term_id: z.uuid().nullable(),
  issue_date: date.nullable(),
  due_date: date.nullable(),
  total: z.number(),
  /** Received plus withheld PPh 23. */
  settled: z.number(),
});
export type InvoiceSummary = z.infer<typeof invoiceSummarySchema>;

export const projectBillingSchema = z.object({
  contract_value: z.number().nullable(),
  ppn_enabled: z.boolean(),
  pph23_enabled: z.boolean(),
  payment_scheme: z.enum(PAYMENT_SCHEMES).nullable(),
  billing: z.object({
    name: z.string().nullable(),
    address: z.string().nullable(),
    npwp: z.string().nullable(),
    email: z.string().nullable(),
  }),
  retainer: z.object({ amount: z.number().nullable(), day: z.number().nullable() }),
  terms: z.array(paymentTermSchema),
  invoices: z.array(invoiceSummarySchema),
  totals: z.object({
    contract: z.number(),
    billed: z.number(),
    received: z.number(),
    outstanding: z.number(),
  }),
  sum_matches: z.boolean(),
});
export type ProjectBilling = z.infer<typeof projectBillingSchema>;

export const termParamsSchema = z.object({ id: z.uuid(), tid: z.uuid() });

export const invoiceItemBodySchema = z.object({
  description: z.string().trim().min(1).max(300),
  qty: z.number().int().min(1).max(100_000),
  unit_price: rupiah,
});
export const updateInvoiceBodySchema = z.object({
  items: z.array(invoiceItemBodySchema).min(1).max(100).optional(),
  notes: z.string().trim().max(1000).optional(),
  issue_date: date.nullable().optional(),
  due_date: date.nullable().optional(),
});
export type UpdateInvoiceBody = z.infer<typeof updateInvoiceBodySchema>;
export const pph23BodySchema = z.object({ enabled: z.boolean() });
export const issueBodySchema = z.object({ issue_date: date.optional() });
export type IssueBody = z.infer<typeof issueBodySchema>;
export const paymentBodySchema = z.object({
  paid_on: date,
  amount_received: rupiah,
  pph23_withheld: rupiah,
  reference: z.string().trim().max(200),
});
export type PaymentBody = z.infer<typeof paymentBodySchema>;

/** Only an online payment needs the reason; a manual one is deleted outright. */
export const removePaymentBodySchema = z.object({ reason: z.string().trim().max(300).optional() });
export const slipBodySchema = z.object({ attachment_id: z.uuid().optional() });
export type SlipBody = z.infer<typeof slipBodySchema>;

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Format bulan YYYY-MM");
export const slipsQuerySchema = z.object({
  status: z.enum(["missing", "all"]).default("missing"),
  /** First and last month of `paid_on`, both inclusive. */
  from: month.optional(),
  to: month.optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type SlipsQuery = z.infer<typeof slipsQuerySchema>;
export const slipListSchema = z.object({
  items: z.array(
    z.object({
      payment_id: z.uuid(),
      invoice_id: z.uuid(),
      invoice_number: z.string().nullable(),
      project_id: z.uuid(),
      project_name: z.string(),
      /** Its invoice cannot be opened then. */
      project_archived: z.boolean(),
      client_name: z.string(),
      pph23_withheld: z.number(),
      paid_on: date,
      source: z.enum(PAYMENT_SOURCES),
      received: z.boolean(),
      attachment_id: z.uuid().nullable(),
    })
  ),
  total: z.number().int(),
  page: z.number().int(),
});
export type SlipList = z.infer<typeof slipListSchema>;

export const letterheadLayoutSchema = z.object({
  logo: z.object({
    x: z.number().min(0).max(210),
    y: z.number().min(0).max(297),
    maxHeight: z.number().min(1).max(100),
    maxWidth: z.number().min(1).max(200),
  }),
  content: z.object({
    top: z.number().min(0).max(150),
    bottom: z.number().min(0).max(150),
    left: z.number().min(0).max(80),
    right: z.number().min(0).max(80),
  }),
  logoFirstPageOnly: z.boolean(),
});
export type LetterheadLayout = z.infer<typeof letterheadLayoutSchema>;
export const letterheadSnapshotSchema = z.object({
  id: z.uuid(),
  s3Key: z.string(),
  layout: letterheadLayoutSchema,
});
export type LetterheadSnapshot = z.infer<typeof letterheadSnapshotSchema>;

export const invoiceSnapshotSchema = z.object({
  issuer: billingProfileSchema,
  client: z.object({
    name: z.string(),
    address: z.string().nullable(),
    npwp: z.string().nullable(),
    email: z.string().nullable(),
  }),
  project: z.object({ code: z.string(), name: z.string() }),
  org: z.object({ slug: z.string().nullable(), name: z.string() }),
  letterhead: letterheadSnapshotSchema.nullable(),
});
export type InvoiceSnapshot = z.infer<typeof invoiceSnapshotSchema>;

export const invoiceDetailSchema = invoiceSummarySchema.extend({
  project_id: z.uuid(),
  subtotal: z.number(),
  dpp: z.number(),
  ppn: z.number(),
  ppn_enabled: z.boolean(),
  pph23_enabled: z.boolean(),
  /** 2% of the subtotal when enabled, else 0. */
  pph23_expected: z.number(),
  /** Outstanding less the PPh 23 the client has yet to withhold. */
  amount_due: z.number(),
  /** The client's online payment link; null when there is none. */
  pay_url: z.string().nullable(),
  notes: z.string(),
  items: z.array(
    z.object({
      id: z.uuid(),
      description: z.string(),
      qty: z.number(),
      unit_price: z.number(),
      amount: z.number(),
    })
  ),
  payments: z.array(
    z.object({
      id: z.uuid(),
      paid_on: date,
      amount_received: z.number(),
      pph23_withheld: z.number(),
      /** Null for callers who cannot manage billing. */
      reference: z.string().nullable(),
      recorded_by_name: z.string().nullable(),
      source: z.enum(PAYMENT_SOURCES),
      /** Soft-deleted: shown, but counted in no total. */
      deleted: z.boolean(),
      /** Null for callers who cannot manage billing. */
      delete_reason: z.string().nullable(),
      pph23_slip_received: z.boolean(),
      pph23_slip_attachment_id: z.uuid().nullable(),
    })
  ),
  snapshot: invoiceSnapshotSchema.nullable(),
});
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;
export const invoiceParamsSchema = z.object({ id: z.uuid() });
export const paymentParamsSchema = z.object({ id: z.uuid(), pid: z.uuid() });
