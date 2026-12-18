import { z } from "zod";
import { PAYMENT_SCHEMES } from "../../db/schema/billing.js";
import { PROJECT_HEALTHS, PROJECT_KINDS, PROJECT_STATUSES } from "../../db/schema/index.js";
import { forecastSchema } from "../insights/schema.js";

export const businessReportQuerySchema = z.object({ org_id: z.uuid() });

/**
 * Facts for Monexa Insight, not totals: the reader owns every definition. This schema is the
 * allowlist of what leaves the tracker, so never add contact details, NPWP or intake answers.
 * Changing or removing a field needs a new `schema_version`.
 */
export const businessReportSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string(),
  projects: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      kind: z.enum(PROJECT_KINDS),
      status: z.enum(PROJECT_STATUSES),
      health: z.enum(PROJECT_HEALTHS),
      progress: z.number(),
      start_date: z.string().nullable(),
      target_date: z.string().nullable(),
      completed_at: z.string().nullable(),
      archived: z.boolean(),
      contract_value: z.number().nullable(),
      payment_scheme: z.enum(PAYMENT_SCHEMES).nullable(),
      retainer_amount: z.number().nullable(),
      retainer_day: z.number().nullable(),
      forecast: forecastSchema.nullable(),
      next_milestone: z.object({ title: z.string(), due_date: z.string().nullable() }).nullable(),
    })
  ),
  awaiting_milestones: z.array(
    z.object({ project_id: z.string(), title: z.string(), submitted_at: z.string() })
  ),
  invoices: z.array(
    z.object({
      id: z.string(),
      project_id: z.string(),
      number: z.string().nullable(),
      status: z.enum(["issued", "partially_paid", "paid"]),
      issue_date: z.string().nullable(),
      due_date: z.string().nullable(),
      subtotal: z.number(),
      ppn: z.number(),
      total: z.number(),
    })
  ),
  payments: z.array(
    z.object({
      invoice_id: z.string(),
      paid_on: z.string(),
      amount_received: z.number(),
      pph23_withheld: z.number(),
    })
  ),
  intakes: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["submitted", "approved", "rejected"]),
      project_title: z.string(),
      company_name: z.string(),
      submitted_at: z.string().nullable(),
      decided_at: z.string().nullable(),
      project_id: z.string().nullable(),
    })
  ),
});

export type BusinessReport = z.infer<typeof businessReportSchema>;
