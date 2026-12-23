import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { leads } from "./leads.js";
import { projects } from "./projects.js";

export const INTAKE_KINDS = ["public", "invite", "website", "booking"] as const;
export const INTAKE_STATUSES = ["draft", "submitted", "approved", "rejected"] as const;
export const BOOKING_STATUSES = ["booked", "failed"] as const;

const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

const quoted = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * A shareable link a prospective client opens without logging in. The token is looked up by
 * its hash; org links (public, website, booking) also keep it sealed so staff can copy it again.
 */
export const intakeLinks = pgTable(
  "intake_links",
  {
    id: id(),
    orgId: orgId(),
    kind: text("kind", { enum: INTAKE_KINDS }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** AES-GCM sealed raw token (org links only), with a key derived from CALENDAR_TOKEN_KEY. */
    tokenSealed: text("token_sealed"),
    label: varchar("label", { length: 150 }).notNull().default(""),
    createdBy: text("created_by").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** The lead this invite was made for, when it came from the Calon client pipeline. */
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    check("intake_links_kind_check", sql`${t.kind} in (${quoted(INTAKE_KINDS)})`),
    // At most one live public link per org: rotating revokes the old one first.
    uniqueIndex("intake_links_one_public_idx")
      .on(t.orgId)
      .where(sql`${t.kind} = 'public' and ${t.revokedAt} is null`),
    // Likewise one live website link; it is separate so replacing one never breaks the other.
    uniqueIndex("intake_links_one_website_idx")
      .on(t.orgId)
      .where(sql`${t.kind} = 'website' and ${t.revokedAt} is null`),
    // And one live booking link (Omza/Shopify discovery booking).
    uniqueIndex("intake_links_one_booking_idx")
      .on(t.orgId)
      .where(sql`${t.kind} = 'booking' and ${t.revokedAt} is null`),
    index("intake_links_org_created_idx").on(t.orgId, t.createdAt.desc()),
    index("intake_links_lead_idx").on(t.leadId),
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
    /** Which form spec `answers` follow (see features/intakes/forms). */
    formVersion: text("form_version").notNull().default("discovery-v1"),
    /** Everything the client answered, keyed by question id. */
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
    /** Promoted from `answers` on every save: the columns the list, search and approve read. */
    services: text("services").array().notNull().default(sql`'{}'::text[]`),
    companyName: varchar("company_name", { length: 150 }).notNull().default(""),
    contactName: varchar("contact_name", { length: 100 }).notNull().default(""),
    contactEmail: varchar("contact_email", { length: 254 }).notNull().default(""),
    contactPhone: varchar("contact_phone", { length: 30 }).notNull().default(""),
    projectTitle: varchar("project_title", { length: 150 }).notNull().default(""),
    rejectReason: varchar("reject_reason", { length: 1000 }),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    /** Discovery session booked into the org's Google Calendar at submit time. */
    meetingStart: timestamp("meeting_start", { withTimezone: true }),
    meetingEnd: timestamp("meeting_end", { withTimezone: true }),
    calendarEventId: text("calendar_event_id"),
    bookingStatus: text("booking_status", { enum: BOOKING_STATUSES }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check("intakes_status_check", sql`${t.status} in (${quoted(INTAKE_STATUSES)})`),
    index("intakes_org_status_idx").on(t.orgId, t.status),
    index("intakes_link_idx").on(t.linkId),
    index("intakes_lead_idx").on(t.leadId),
    check(
      "intakes_booking_status_check",
      sql`${t.bookingStatus} is null or ${t.bookingStatus} in (${quoted(BOOKING_STATUSES)})`
    ),
    // Two prospects cannot hold the same slot: the loser's submit hits this index.
    uniqueIndex("intakes_org_meeting_start_idx")
      .on(t.orgId, t.meetingStart)
      .where(sql`${t.status} = 'submitted' and ${t.meetingStart} is not null`),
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
