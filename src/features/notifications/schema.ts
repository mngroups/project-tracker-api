import { z } from "zod";
import { ACTIVITY_TYPES } from "../../db/schema/index.js";
import { pendingIntakeSchema } from "../intakes/schema.js";
import { uatUpcomingSchema } from "../uat/schema.js";

export const notificationItemSchema = z.object({
  id: z.string(),
  type: z.enum(ACTIVITY_TYPES),
  actor_name: z.string(),
  actor_role: z.string(),
  created_at: z.string(),
  project_id: z.string(),
  project_name: z.string(),
  milestone_id: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  href: z.string(),
});

/** A milestone waiting for this caller's decision: listed until it is decided, never "seen". */
export const notificationActionSchema = z.object({
  project_id: z.string(),
  project_name: z.string(),
  milestone_id: z.string(),
  milestone_title: z.string(),
  due_date: z.string().nullable(),
  href: z.string(),
});

export const notificationsSchema = z.object({
  awaiting: z.array(notificationActionSchema),
  /** Submitted "calon project" waiting for a decision; only for callers with `project.intake:manage`. */
  intakes_pending: z.array(pendingIntakeSchema),
  /** Computed on read: UAT sessions starting within 24 hours (`soon`: within the hour). */
  uat_upcoming: z.array(uatUpcomingSchema),
  items: z.array(notificationItemSchema),
  unseen_count: z.number(),
});

export const notificationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type Notifications = z.infer<typeof notificationsSchema>;
