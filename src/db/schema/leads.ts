import { sql } from "drizzle-orm";
import { check, date, index, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { projects } from "./projects.js";

export const LEAD_STAGES = [
  "new",
  "contacted",
  "discovery_scheduled",
  "discovery_done",
  "proposal",
  "won",
  "lost",
] as const;
export const LEAD_SOURCES = [
  "website",
  "instagram",
  "referral",
  "event",
  "whatsapp",
  "threads",
  "tiktok",
  "komunitas",
  "lainnya",
] as const;
export const LEAD_PLATFORMS = ["omza", "shopify"] as const;
export const LEAD_ACTIVITY_KINDS = ["note", "stage_change", "system"] as const;

const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const quoted = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/** A prospective client before any discovery form: the "Calon client" pipeline. */
export const leads = pgTable(
  "leads",
  {
    id: id(),
    orgId: orgId(),
    name: varchar("name", { length: 100 }).notNull(),
    businessName: varchar("business_name", { length: 150 }).notNull().default(""),
    whatsapp: varchar("whatsapp", { length: 30 }).notNull().default(""),
    email: varchar("email", { length: 254 }).notNull().default(""),
    source: text("source", { enum: LEAD_SOURCES }).notNull().default("lainnya"),
    services: text("services").array().notNull().default(sql`'{}'::text[]`),
    platform: text("platform", { enum: LEAD_PLATFORMS }),
    stage: text("stage", { enum: LEAD_STAGES }).notNull().default("new"),
    lostReason: varchar("lost_reason", { length: 500 }),
    notes: varchar("notes", { length: 5000 }).notNull().default(""),
    ownerId: text("owner_id"),
    ownerName: text("owner_name"),
    nextFollowUpOn: date("next_follow_up_on", { mode: "string" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check("leads_stage_check", sql`${t.stage} in (${quoted(LEAD_STAGES)})`),
    check("leads_source_check", sql`${t.source} in (${quoted(LEAD_SOURCES)})`),
    check(
      "leads_platform_check",
      sql`${t.platform} is null or ${t.platform} in (${quoted(LEAD_PLATFORMS)})`
    ),
    index("leads_org_stage_idx").on(t.orgId, t.stage),
    index("leads_org_follow_up_idx").on(t.orgId, t.nextFollowUpOn),
    index("leads_org_updated_idx").on(t.orgId, t.updatedAt.desc()),
  ]
);

export const leadActivities = pgTable(
  "lead_activities",
  {
    id: id(),
    orgId: orgId(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: LEAD_ACTIVITY_KINDS }).notNull(),
    /** The lead's stage when written (the new stage for a change); null on older rows. */
    stage: text("stage", { enum: LEAD_STAGES }),
    body: varchar("body", { length: 2000 }).notNull(),
    createdBy: text("created_by").notNull(),
    createdByName: text("created_by_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("lead_activities_kind_check", sql`${t.kind} in (${quoted(LEAD_ACTIVITY_KINDS)})`),
    check(
      "lead_activities_stage_check",
      sql`${t.stage} is null or ${t.stage} in (${quoted(LEAD_STAGES)})`
    ),
    index("lead_activities_lead_idx").on(t.leadId, t.createdAt.desc()),
  ]
);

export type LeadRow = typeof leads.$inferSelect;
export type LeadActivityRow = typeof leadActivities.$inferSelect;
