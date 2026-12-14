import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { projects } from "./projects.js";

export const ACTIVITY_TYPES = [
  "task_completed",
  "task_reopened",
  "milestone_started",
  "milestone_submitted",
  "milestone_approved",
  "milestone_completed",
  "milestone_reopened",
  "milestone_changes_requested",
  "file_uploaded",
  "note_posted",
  "project_status_changed",
  "project_health_changed",
  "target_date_changed",
  "project_created_from_intake",
  "uat_scheduled",
  "uat_scenario_failed",
  "uat_completed",
  "invoice_issued",
  "invoice_voided",
  "invoice_payment_recorded",
] as const;

const orgId = () => uuid("org_id").notNull();
const projectId = () =>
  uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: orgId(),
    projectId: projectId(),
    milestoneId: uuid("milestone_id"),
    type: text("type", { enum: ACTIVITY_TYPES }).notNull(),
    actorId: text("actor_id").notNull(),
    actorName: text("actor_name").notNull(),
    actorRole: text("actor_role").notNull().default(""),
    isInternal: boolean("is_internal").notNull().default(false),
    payload: jsonb("payload").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      "activities_type_check",
      sql`${t.type} in (${sql.raw(ACTIVITY_TYPES.map((x) => `'${x}'`).join(", "))})`
    ),
    index("activities_org_project_created_idx").on(t.orgId, t.projectId, t.createdAt.desc()),
  ]
);

export const projectViews = pgTable(
  "project_views",
  {
    orgId: orgId(),
    userId: text("user_id").notNull(),
    projectId: projectId(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ name: "project_views_pk", columns: [t.userId, t.projectId] })]
);

export const projectNotes = pgTable("project_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: orgId(),
  projectId: projectId(),
  authorId: text("author_id").notNull(),
  authorName: text("author_name").notNull(),
  authorRole: text("author_role").notNull().default(""),
  body: varchar("body", { length: 1000 }).notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const progressSnapshots = pgTable(
  "progress_snapshots",
  {
    orgId: orgId(),
    projectId: projectId(),
    day: date("day", { mode: "string" }).notNull(),
    progressClient: integer("progress_client").notNull(),
    progressInternal: integer("progress_internal").notNull(),
    tasksDoneClient: integer("tasks_done_client").notNull(),
    tasksDoneInternal: integer("tasks_done_internal").notNull(),
  },
  (t) => [unique("progress_snapshots_project_day_unique").on(t.projectId, t.day)]
);

export const weeklyUpdates = pgTable(
  "weekly_updates",
  {
    orgId: orgId(),
    projectId: projectId(),
    weekStart: date("week_start", { mode: "string" }).notNull(),
    summaryClient: jsonb("summary_client").notNull(),
    summaryInternal: jsonb("summary_internal").notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("weekly_updates_project_week_unique").on(t.projectId, t.weekStart)]
);

export type ActivityRow = typeof activities.$inferSelect;
export type ProjectViewRow = typeof projectViews.$inferSelect;
export type ProjectNoteRow = typeof projectNotes.$inferSelect;
export type ProgressSnapshotRow = typeof progressSnapshots.$inferSelect;
export type WeeklyUpdateRow = typeof weeklyUpdates.$inferSelect;
