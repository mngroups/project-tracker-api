import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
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
import { milestones, projects, tasks } from "./projects.js";

export const UAT_STATUSES = ["scheduled", "in_review", "passed", "failed", "cancelled"] as const;
export const UAT_OPEN_STATUSES = ["scheduled", "in_review"] as const;
export const UAT_RESULTS = ["untested", "passed", "failed"] as const;

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** One client UAT round of a milestone. At most one is open (scheduled or in review) at a time. */
export const uatSessions = pgTable(
  "uat_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    milestoneId: uuid("milestone_id")
      .notNull()
      .references(() => milestones.id, { onDelete: "cascade" }),
    round: integer("round").notNull(),
    status: text("status", { enum: UAT_STATUSES }).notNull().default("scheduled"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(60),
    meetingUrl: varchar("meeting_url", { length: 500 }),
    /** Null: use the project's staging URL. */
    stagingUrl: varchar("staging_url", { length: 500 }),
    buildVersion: varchar("build_version", { length: 50 }),
    /** Last day of the client's self-test window; null: no window. */
    reviewUntil: date("review_until", { mode: "string" }),
    notes: varchar("notes", { length: 2000 }).notNull().default(""),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "uat_sessions_status_check",
      sql`${t.status} in ('scheduled', 'in_review', 'passed', 'failed', 'cancelled')`
    ),
    uniqueIndex("uat_sessions_one_open_idx")
      .on(t.milestoneId)
      .where(sql`${t.status} in ('scheduled', 'in_review')`),
    uniqueIndex("uat_sessions_milestone_round_idx").on(t.milestoneId, t.round),
    index("uat_sessions_org_starts_idx").on(t.orgId, t.startsAt),
  ]
);

export const uatScenarios = pgTable(
  "uat_scenarios",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => uatSessions.id, { onDelete: "cascade" }),
    /** Set when the scenario was generated from a task. */
    taskId: uuid("task_id").references((): AnyPgColumn => tasks.id, { onDelete: "set null" }),
    title: varchar("title", { length: 200 }).notNull(),
    steps: varchar("steps", { length: 1000 }).notNull().default(""),
    position: integer("position").notNull(),
    result: text("result", { enum: UAT_RESULTS }).notNull().default("untested"),
    clientNote: varchar("client_note", { length: 1000 }),
    testedByName: text("tested_by_name"),
    testedAt: timestamp("tested_at", { withTimezone: true }),
    /** The task a failed scenario became when the client asked for changes. */
    followupTaskId: uuid("followup_task_id").references((): AnyPgColumn => tasks.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    check("uat_scenarios_result_check", sql`${t.result} in ('untested', 'passed', 'failed')`),
    index("uat_scenarios_session_position_idx").on(t.sessionId, t.position),
  ]
);

export type UatSessionRow = typeof uatSessions.$inferSelect;
export type UatScenarioRow = typeof uatScenarios.$inferSelect;
export type UatStatus = (typeof UAT_STATUSES)[number];
export type UatResult = (typeof UAT_RESULTS)[number];
