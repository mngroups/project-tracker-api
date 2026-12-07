import { z } from "zod";
import {
  INVOICE_STATUSES,
  PAYMENT_SCHEMES,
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
