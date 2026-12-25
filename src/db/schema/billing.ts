import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { attachments, milestones, projects } from "./projects.js";

export const PAYMENT_SCHEMES = [
  "dp_terms",
  "per_milestone",
  "lump_sum",
  "retainer",
  "custom",
] as const;
export const TERM_TRIGGERS = [
  "project_start",
  "project_completed",
  "milestone_approved",
  "date",
  "manual",
] as const;
export const TERM_STATUSES = ["scheduled", "invoiced", "paid", "cancelled"] as const;
export const INVOICE_STATUSES = ["draft", "issued", "partially_paid", "paid", "void"] as const;
export const DOC_TYPES = ["invoice", "bast", "receipt", "charter", "sow", "quotation"] as const;
export const PAYMENT_SOURCES = ["manual", "midtrans"] as const;

export type PaymentScheme = (typeof PAYMENT_SCHEMES)[number];
export type TermTrigger = (typeof TERM_TRIGGERS)[number];
export type TermStatus = (typeof TERM_STATUSES)[number];
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export type DocType = (typeof DOC_TYPES)[number];
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull();
/** Whole rupiah. */
const money = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** The issuer printed on every invoice of an org. */
export const orgBillingProfiles = pgTable("org_billing_profiles", {
  id: id(),
  orgId: orgId().unique(),
  issuerName: varchar("issuer_name", { length: 150 }).notNull(),
  issuerAddress: varchar("issuer_address", { length: 500 }).notNull(),
  issuerNpwp: varchar("issuer_npwp", { length: 30 }),
  issuerPhone: varchar("issuer_phone", { length: 30 }),
  issuerEmail: varchar("issuer_email", { length: 254 }),
  bankName: varchar("bank_name", { length: 100 }).notNull(),
  bankAccount: varchar("bank_account", { length: 50 }).notNull(),
  bankHolder: varchar("bank_holder", { length: 150 }).notNull(),
  invoicePrefix: varchar("invoice_prefix", { length: 20 }).notNull().default("INV"),
  defaultDueDays: integer("default_due_days").notNull().default(14),
  footerNote: varchar("footer_note", { length: 500 }).notNull().default(""),
  updatedBy: text("updated_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One scheduled payment of a project; a trigger turns it into a draft invoice. */
export const paymentTerms = pgTable(
  "payment_terms",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    label: varchar("label", { length: 100 }).notNull(),
    amount: money("amount").notNull(),
    percent: numeric("percent", { precision: 5, scale: 2, mode: "number" }),
    trigger: text("trigger", { enum: TERM_TRIGGERS }).notNull(),
    milestoneId: uuid("milestone_id").references(() => milestones.id, { onDelete: "set null" }),
    dueOn: date("due_on", { mode: "string" }),
    /** Retainer month, `YYYY-MM`. */
    period: varchar("period", { length: 7 }),
    status: text("status", { enum: TERM_STATUSES }).notNull().default("scheduled"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("payment_terms_project_period_unique").on(t.projectId, t.period),
    index("payment_terms_project_position_idx").on(t.projectId, t.position),
    check("payment_terms_trigger_check", sql`${t.trigger} in (${inList(TERM_TRIGGERS)})`),
    check("payment_terms_status_check", sql`${t.status} in (${inList(TERM_STATUSES)})`),
    check("payment_terms_amount_check", sql`${t.amount} >= 0`),
  ]
);

export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    termId: uuid("term_id").references(() => paymentTerms.id, { onDelete: "set null" }),
    /** Assigned on issue. */
    number: varchar("number", { length: 40 }),
    status: text("status", { enum: INVOICE_STATUSES }).notNull().default("draft"),
    issueDate: date("issue_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    subtotal: money("subtotal").notNull(),
    dpp: money("dpp").notNull(),
    ppn: money("ppn").notNull(),
    total: money("total").notNull(),
    ppnEnabled: boolean("ppn_enabled").notNull(),
    pph23Enabled: boolean("pph23_enabled").notNull().default(false),
    /** Bumped to revoke the pay link; the token is derived from the invoice id and this. */
    payLinkVersion: integer("pay_link_version").notNull().default(1),
    payTokenHash: varchar("pay_token_hash", { length: 64 }),
    notes: varchar("notes", { length: 1000 }).notNull().default(""),
    /** Issuer, client, project, org and letterhead as they were on issue. */
    snapshot: jsonb("snapshot"),
    issuedBy: text("issued_by"),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("invoices_org_number_unique").on(t.orgId, t.number),
    unique("invoices_pay_token_hash_unique").on(t.payTokenHash),
    // A term never has two live invoices, whatever triggers race.
    uniqueIndex("invoices_term_live_unique").on(t.termId).where(sql`${t.status} <> 'void'`),
    index("invoices_project_idx").on(t.projectId),
    check("invoices_status_check", sql`${t.status} in (${inList(INVOICE_STATUSES)})`),
  ]
);

export const invoiceItems = pgTable(
  "invoice_items",
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    description: varchar("description", { length: 300 }).notNull(),
    qty: integer("qty").notNull(),
    unitPrice: money("unit_price").notNull(),
    amount: money("amount").notNull(),
  },
  (t) => [index("invoice_items_invoice_idx").on(t.invoiceId, t.position)]
);

export const invoicePayments = pgTable(
  "invoice_payments",
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    amountReceived: money("amount_received").notNull(),
    pph23Withheld: money("pph23_withheld").notNull().default(0),
    reference: varchar("reference", { length: 200 }).notNull().default(""),
    recordedBy: text("recorded_by").notNull(),
    recordedByName: text("recorded_by_name").notNull(),
    source: text("source", { enum: PAYMENT_SOURCES }).notNull().default("manual"),
    /** The online payment attempt that produced this payment. */
    attemptId: uuid("attempt_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: text("deleted_by"),
    deleteReason: varchar("delete_reason", { length: 300 }),
    /** Bukti potong for `pph23Withheld`. */
    pph23SlipReceivedAt: timestamp("pph23_slip_received_at", { withTimezone: true }),
    pph23SlipMarkedBy: text("pph23_slip_marked_by"),
    pph23SlipAttachmentId: uuid("pph23_slip_attachment_id").references(() => attachments.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index("invoice_payments_invoice_idx").on(t.invoiceId),
    // One attempt is never recorded twice, however often Midtrans notifies.
    uniqueIndex("invoice_payments_attempt_unique")
      .on(t.attemptId)
      .where(sql`${t.attemptId} is not null`),
    check("invoice_payments_source_check", sql`${t.source} in (${inList(PAYMENT_SOURCES)})`),
  ]
);

/** Last number handed out per org, document type and year. */
export const documentCounters = pgTable(
  "document_counters",
  {
    orgId: orgId(),
    docType: text("doc_type", { enum: DOC_TYPES }).notNull(),
    year: integer("year").notNull(),
    last: integer("last").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.docType, t.year] })]
);

/** An org's letterhead background; `doc_type` null is the default for every document. */
export const documentLetterheads = pgTable(
  "document_letterheads",
  {
    id: id(),
    orgId: orgId(),
    docType: text("doc_type", { enum: DOC_TYPES }),
    s3Key: text("s3_key").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    layout: jsonb("layout").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique("document_letterheads_org_type_unique").on(t.orgId, t.docType).nullsNotDistinct()]
);

export type BillingProfileRow = typeof orgBillingProfiles.$inferSelect;
export type PaymentTermRow = typeof paymentTerms.$inferSelect;
export type InvoiceRow = typeof invoices.$inferSelect;
export type InvoiceItemRow = typeof invoiceItems.$inferSelect;
export type InvoicePaymentRow = typeof invoicePayments.$inferSelect;
export type LetterheadRow = typeof documentLetterheads.$inferSelect;
