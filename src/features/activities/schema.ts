import { z } from "zod";
import { ACTIVITY_TYPES } from "../../db/schema/index.js";

export const activityItemSchema = z.object({
  id: z.string(),
  type: z.enum(ACTIVITY_TYPES),
  actor_id: z.string(),
  actor_name: z.string(),
  actor_role: z.string(),
  created_at: z.string(),
  is_new: z.boolean(),
  milestone_id: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  count: z.number(),
  children: z.array(
    z.object({
      id: z.string(),
      payload: z.record(z.string(), z.unknown()),
      created_at: z.string(),
    })
  ),
});

export const feedSchema = z.object({
  items: z.array(activityItemSchema),
  total: z.number(),
  last_seen_at: z.string().nullable(),
});

export const unseenSchema = z.object({
  items: z.array(z.object({ project_id: z.string(), count: z.number() })),
});

export const projectParamsSchema = z.object({ id: z.uuid() });
export const feedQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});

export type ActivityItem = z.infer<typeof activityItemSchema>;
export type Feed = z.infer<typeof feedSchema>;
