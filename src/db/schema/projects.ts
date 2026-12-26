import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { intakes } from "./intakes.js";
import { uatScenarios } from "./uat.js";

export const PROJECT_STATUSES = [
  "planning",
  "in_progress",
  "on_hold",
  "completed",
  "cancelled",
] as const;
export const PROJECT_HEALTHS = ["on_track", "at_risk", "off_track"] as const;
/** `internal`: the team's own work: no client, no billing, milestones finish without approval. */
export const PROJECT_KINDS = ["client", "internal"] as const;
export const MILESTONE_STATUSES = [
  "pending",
  "in_progress",
  "awaiting_approval",
  "approved",
  "changes_requested",
] as const;
export const TASK_STATUSES = ["todo", "in_progress", "done"] as const;
export const TASK_SOURCES = ["uat"] as const;

const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const projects = pgTable(
  "projects",
  {
    id: id(),
    orgId: orgId(),
    code: varchar("code", { length: 20 }).notNull(),
    name: varchar("name", { length: 150 }).notNull(),
    kind: text("kind", { enum: PROJECT_KINDS }).notNull().default("client"),
    description: varchar("description", { length: 2000 }).notNull().default(""),
    /** The Discovery this project came from, if any. */
    intakeId: uuid("intake_id").references((): AnyPgColumn => intakes.id, { onDelete: "set null" }),
    pmName: varchar("pm_name", { length: 100 }),
    /** How a client reaches the PM: shown as "Hubungi PM" on the project. */
    pmEmail: varchar("pm_email", { length: 254 }),
    /** WhatsApp number in international form, digits only (e.g. 6281234567890). */
    pmPhone: varchar("pm_phone", { length: 20 }),
    /** "Lingkungan uji": where the client tries the work; a UAT session may override it. */
    stagingUrl: varchar("staging_url", { length: 500 }),
    stagingVersion: varchar("staging_version", { length: 50 }),
    status: text("status", { enum: PROJECT_STATUSES }).notNull().default("planning"),
    health: text("health", { enum: PROJECT_HEALTHS }).notNull().default("on_track"),
    startDate: date("start_date", { mode: "string" }),
    targetDate: date("target_date", { mode: "string" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Billing: null contract value means billing is not set up. Whole rupiah. */
    contractValue: bigint("contract_value", { mode: "number" }),
    ppnEnabled: boolean("ppn_enabled").notNull().default(false),
    paymentScheme: text("payment_scheme", {
      enum: ["dp_terms", "per_milestone", "lump_sum", "retainer", "custom"],
    }),
    billingName: varchar("billing_name", { length: 150 }),
    billingAddress: varchar("billing_address", { length: 500 }),
    billingNpwp: varchar("billing_npwp", { length: 30 }),
    billingEmail: varchar("billing_email", { length: 254 }),
    retainerAmount: bigint("retainer_amount", { mode: "number" }),
    /** Day of month (1-28) the retainer is billed. */
    retainerDay: integer("retainer_day"),
    /** The client withholds PPh 23 on this project's invoices. */
    pph23Enabled: boolean("pph23_enabled").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("projects_retainer_day_check", sql`${t.retainerDay} between 1 and 28`),
    check(
      "projects_payment_scheme_check",
      sql`${t.paymentScheme} in ('dp_terms', 'per_milestone', 'lump_sum', 'retainer', 'custom')`
    ),
    unique("projects_org_code_unique").on(t.orgId, t.code),
    check(
      "projects_status_check",
      sql`${t.status} in ('planning', 'in_progress', 'on_hold', 'completed', 'cancelled')`
    ),
    check("projects_health_check", sql`${t.health} in ('on_track', 'at_risk', 'off_track')`),
    check("projects_kind_check", sql`${t.kind} in ('client', 'internal')`),
    index("projects_org_updated_idx").on(t.orgId, t.updatedAt.desc()),
  ]
);

export const milestones = pgTable(
  "milestones",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 150 }).notNull(),
    description: varchar("description", { length: 2000 }).notNull().default(""),
    position: integer("position").notNull(),
    dueDate: date("due_date", { mode: "string" }),
    status: text("status", { enum: MILESTONE_STATUSES }).notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: varchar("decision_note", { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "milestones_status_check",
      sql`${t.status} in ('pending', 'in_progress', 'awaiting_approval', 'approved', 'changes_requested')`
    ),
    index("milestones_project_position_idx").on(t.projectId, t.position),
  ]
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    milestoneId: uuid("milestone_id")
      .notNull()
      .references(() => milestones.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 200 }).notNull(),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("todo"),
    assigneeName: varchar("assignee_name", { length: 100 }),
    dueDate: date("due_date", { mode: "string" }),
    position: integer("position").notNull(),
    isInternal: boolean("is_internal").notNull().default(false),
    /** `uat`: a finding from a UAT session (shown as "Temuan UAT"). */
    source: text("source", { enum: TASK_SOURCES }),
    uatScenarioId: uuid("uat_scenario_id").references((): AnyPgColumn => uatScenarios.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("tasks_status_check", sql`${t.status} in ('todo', 'in_progress', 'done')`),
    check("tasks_source_check", sql`${t.source} in ('uat')`),
    index("tasks_milestone_position_idx").on(t.milestoneId, t.position),
    index("tasks_project_idx").on(t.projectId),
  ]
);

export const attachments = pgTable(
  "attachments",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    milestoneId: uuid("milestone_id").references(() => milestones.id, { onDelete: "set null" }),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    s3Key: text("s3_key").notNull().unique(),
    uploadedBy: text("uploaded_by").notNull(),
    uploadedByName: text("uploaded_by_name").notNull(),
    isInternal: boolean("is_internal").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("attachments_project_created_idx").on(t.projectId, t.createdAt.desc())]
);

/** Who may see a project besides org-wide roles: a Client only sees projects they are a member of. */
export const projectMembers = pgTable(
  "project_members",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    userName: varchar("user_name", { length: 100 }).notNull(),
    userEmail: varchar("user_email", { length: 254 }).notNull(),
    addedBy: text("added_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("project_members_project_user_unique").on(t.projectId, t.userId),
    index("project_members_org_user_idx").on(t.orgId, t.userId),
  ]
);

export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];
export type ProjectRow = typeof projects.$inferSelect;
export type ProjectKind = (typeof PROJECT_KINDS)[number];
export type MilestoneRow = typeof milestones.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
export type ProjectMemberRow = typeof projectMembers.$inferSelect;
