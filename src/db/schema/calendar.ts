import { sql } from "drizzle-orm";
import {
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const SLOT_MINUTES = [30, 45, 60, 90] as const;

export type DayHours = { day: number; start: string; end: string };

/** The org's connected Google Calendar (one per org) and the working hours bookings may use. */
export const calendarConnections = pgTable(
  "calendar_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull().unique(),
    googleEmail: varchar("google_email", { length: 254 }).notNull(),
    /** AES-GCM sealed with CALENDAR_TOKEN_KEY; never the plain token. */
    refreshTokenEnc: text("refresh_token_enc").notNull(),
    calendarId: text("calendar_id").notNull().default("primary"),
    /** ISO weekdays, Monday=1 … Sunday=7. */
    workDays: integer("work_days").array().notNull().default(sql`'{1,2,3,4,5,6}'::int[]`),
    /** Per-weekday hours; null on old rows (then work_days/work_start/work_end apply). */
    dayHours: jsonb("day_hours").$type<DayHours[]>(),
    workStart: varchar("work_start", { length: 5 }).notNull().default("09:00"),
    workEnd: varchar("work_end", { length: 5 }).notNull().default("17:00"),
    slotMinutes: integer("slot_minutes").notNull().default(60),
    minNoticeHours: integer("min_notice_hours").notNull().default(24),
    horizonDays: integer("horizon_days").notNull().default(14),
    lastError: varchar("last_error", { length: 300 }),
    connectedBy: text("connected_by").notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      "calendar_connections_slot_minutes_check",
      sql`${t.slotMinutes} in (${sql.raw(SLOT_MINUTES.join(", "))})`
    ),
  ]
);

export type CalendarConnectionRow = typeof calendarConnections.$inferSelect;
