import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { intakes } from "./intakes.js";
import { projects } from "./projects.js";

export const EMAIL_KINDS = [
  "approval_request",
  "invoice_issued",
  "approval_reminder",
  "invoice_reminder",
  "weekly_summary",
  "intake_submitted",
  "project_created",
  "online_payment_received",
  "online_payment_alert",
] as const;
export const EMAIL_STATUSES = ["pending", "sent", "failed", "skipped"] as const;

export type EmailKind = (typeof EMAIL_KINDS)[number];
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * Emails (to clients, and to the org's own Marketing and Project Managers) waiting to be sent, sent, or given up on. `dedupe_key` makes every enqueue
 * idempotent per org (a retried cron or a double submit never sends twice).
 */
export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull(),
    /** Null only for an email about a calon project, which has no project yet. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** The calon project an `intake_submitted` email is about. */
    intakeId: uuid("intake_id").references(() => intakes.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: EMAIL_KINDS }).notNull(),
    dedupeKey: varchar("dedupe_key", { length: 200 }).notNull(),
    recipients: text("recipients").array().notNull(),
    data: jsonb("data").notNull(),
    status: text("status", { enum: EMAIL_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    providerId: text("provider_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    unique("email_outbox_org_dedupe_unique").on(t.orgId, t.dedupeKey),
    index("email_outbox_status_created_idx").on(t.status, t.createdAt),
    check("email_outbox_kind_check", sql`${t.kind} in (${inList(EMAIL_KINDS)})`),
    check("email_outbox_status_check", sql`${t.status} in (${inList(EMAIL_STATUSES)})`),
  ]
);

/** Per-address opt-outs. Keyed by email because `billing_email` has no account. */
export const emailPreferences = pgTable(
  "email_preferences",
  {
    orgId: uuid("org_id").notNull(),
    email: varchar("email", { length: 254 }).notNull(),
    weeklySummary: boolean("weekly_summary").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("email_preferences_org_email_unique").on(t.orgId, t.email)]
);

export type EmailOutboxRow = typeof emailOutbox.$inferSelect;
export type EmailPreferenceRow = typeof emailPreferences.$inferSelect;
