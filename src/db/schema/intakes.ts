import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { projects } from "./projects.js";

export const INTAKE_KINDS = ["public", "invite"] as const;
export const INTAKE_STATUSES = ["draft", "submitted", "approved", "rejected"] as const;
/** Stored as keys; the Indonesian labels live in the FE. */
export const BUDGET_RANGES = [
  "lt_50jt",
  "50_150jt",
  "150_500jt",
  "gt_500jt",
  "belum_tahu",
] as const;

const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

const quoted = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/** A shareable link a prospective client opens without logging in. Only the token's hash is stored. */
export const intakeLinks = pgTable(
  "intake_links",
  {
    id: id(),
    orgId: orgId(),
    kind: text("kind", { enum: INTAKE_KINDS }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    label: varchar("label", { length: 150 }).notNull().default(""),
    createdBy: text("created_by").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("intake_links_kind_check", sql`${t.kind} in (${quoted(INTAKE_KINDS)})`),
    // At most one live public link per org: rotating revokes the old one first.
    uniqueIndex("intake_links_one_public_idx")
      .on(t.orgId)
      .where(sql`${t.kind} = 'public' and ${t.revokedAt} is null`),
    index("intake_links_org_created_idx").on(t.orgId, t.createdAt.desc()),
  ]
);

/** Requirements a prospective client gave before a project exists ("Calon project"). */
export const intakes = pgTable(
  "intakes",
  {
    id: id(),
    orgId: orgId(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => intakeLinks.id),
    status: text("status", { enum: INTAKE_STATUSES }).notNull().default("draft"),
    companyName: varchar("company_name", { length: 150 }).notNull().default(""),
    contactName: varchar("contact_name", { length: 100 }).notNull().default(""),
    contactEmail: varchar("contact_email", { length: 254 }).notNull().default(""),
    contactPhone: varchar("contact_phone", { length: 30 }).notNull().default(""),
    contactTitle: varchar("contact_title", { length: 100 }).notNull().default(""),
    projectTitle: varchar("project_title", { length: 150 }).notNull().default(""),
    /** A template id, or `lainnya`. */
    projectType: text("project_type").notNull().default(""),
    goals: varchar("goals", { length: 4000 }).notNull().default(""),
    scope: varchar("scope", { length: 4000 }).notNull().default(""),
    targetUsers: varchar("target_users", { length: 2000 }).notNull().default(""),
    targetDate: date("target_date", { mode: "string" }),
    budgetRange: text("budget_range", { enum: BUDGET_RANGES }),
    references: varchar("references", { length: 2000 }).notNull().default(""),
    rejectReason: varchar("reject_reason", { length: 1000 }),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check("intakes_status_check", sql`${t.status} in (${quoted(INTAKE_STATUSES)})`),
    check(
      "intakes_budget_check",
      sql`${t.budgetRange} is null or ${t.budgetRange} in (${quoted(BUDGET_RANGES)})`
    ),
    index("intakes_org_status_idx").on(t.orgId, t.status),
    index("intakes_link_idx").on(t.linkId),
  ]
);

export const intakeAttachments = pgTable(
  "intake_attachments",
  {
    id: id(),
    orgId: orgId(),
    intakeId: uuid("intake_id")
      .notNull()
      .references(() => intakes.id, { onDelete: "cascade" }),
    s3Key: text("s3_key").notNull().unique(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("intake_attachments_intake_idx").on(t.intakeId)]
);

export type IntakeLinkRow = typeof intakeLinks.$inferSelect;
export type IntakeRow = typeof intakes.$inferSelect;
export type IntakeAttachmentRow = typeof intakeAttachments.$inferSelect;
