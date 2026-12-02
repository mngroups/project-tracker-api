import { z } from "zod";
import { UAT_RESULTS, UAT_STATUSES } from "../../db/schema/index.js";
import { optionalHttpUrl } from "../projects/schema.js";

export const uatProjectParamsSchema = z.object({ id: z.uuid(), sid: z.uuid() });
export const uatMilestoneParamsSchema = z.object({ id: z.uuid(), mid: z.uuid() });
export const uatScenarioParamsSchema = z.object({ id: z.uuid(), sid: z.uuid(), scid: z.uuid() });

const trimmedOrNull = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);

const startsAt = z.iso.datetime({ offset: true });
const duration = z.number().int().min(15).max(480);

export const scenarioInputSchema = z.object({
  /** Existing scenario to keep (PATCH); absent: a new one. */
  id: z.uuid().optional(),
  title: z.string().trim().min(1).max(200),
  steps: z.string().trim().max(1000).optional(),
  task_id: z.uuid().nullable().optional(),
});

export const createUatBodySchema = z.object({
  starts_at: startsAt,
  duration_minutes: duration.optional(),
  meeting_url: optionalHttpUrl.optional(),
  staging_url: optionalHttpUrl.optional(),
  build_version: trimmedOrNull(50).optional(),
  review_until: z.iso.date().nullable().optional(),
  notes: z.string().max(2000).optional(),
  /** Omitted: generated from the milestone's non-internal tasks. */
  scenarios: z
    .array(scenarioInputSchema.omit({ id: true }))
    .max(100)
    .optional(),
});

export const updateUatBodySchema = z.object({
  starts_at: startsAt.optional(),
  duration_minutes: duration.optional(),
  meeting_url: optionalHttpUrl.optional(),
  staging_url: optionalHttpUrl.optional(),
  build_version: trimmedOrNull(50).optional(),
  review_until: z.iso.date().nullable().optional(),
  notes: z.string().max(2000).optional(),
  /** The full list, in order: items with `id` are kept (results stay), others added, missing ones removed. */
  scenarios: z.array(scenarioInputSchema).max(100).optional(),
});

export const scenarioResultBodySchema = z.object({
  result: z.enum(["passed", "failed"]),
  note: z.string().trim().max(1000).optional(),
});

export const scenarioSchema = z.object({
  id: z.string(),
  task_id: z.string().nullable(),
  title: z.string(),
  steps: z.string(),
  position: z.number(),
  result: z.enum(UAT_RESULTS),
  client_note: z.string().nullable(),
  tested_by_name: z.string().nullable(),
  tested_at: z.string().nullable(),
  followup_task_id: z.string().nullable(),
});

export const uatSessionSchema = z.object({
  id: z.string(),
  milestone_id: z.string(),
  round: z.number(),
  status: z.enum(UAT_STATUSES),
  starts_at: z.string(),
  ends_at: z.string(),
  duration_minutes: z.number(),
  meeting_url: z.string().nullable(),
  /** The session's own override; null: the project's is used. */
  staging_url: z.string().nullable(),
  build_version: z.string().nullable(),
  review_until: z.iso.date().nullable(),
  notes: z.string(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  scenarios: z.array(scenarioSchema),
});

export const earlierRoundSchema = z.object({
  id: z.string(),
  round: z.number(),
  status: z.enum(UAT_STATUSES),
  starts_at: z.string(),
  scenario_count: z.number(),
  passed_count: z.number(),
  failed_count: z.number(),
});

/** What `GET .../uat` answers: the open session, else the latest one, plus the earlier rounds. */
export const uatViewSchema = z.object({
  session: uatSessionSchema.nullable(),
  earlier_rounds: z.array(earlierRoundSchema),
  /** The session's staging URL, otherwise the project's. */
  effective_staging_url: z.string().nullable(),
  effective_build_version: z.string().nullable(),
});

export type CreateUatBody = z.infer<typeof createUatBodySchema>;
export type UpdateUatBody = z.infer<typeof updateUatBodySchema>;
export type ScenarioResultBody = z.infer<typeof scenarioResultBodySchema>;
export type UatSession = z.infer<typeof uatSessionSchema>;
export type UatView = z.infer<typeof uatViewSchema>;

/** A UAT starting within 24 hours, for the bell. */
export const uatUpcomingSchema = z.object({
  session_id: z.string(),
  project_id: z.string(),
  project_name: z.string(),
  milestone_id: z.string(),
  milestone_title: z.string(),
  round: z.number(),
  starts_at: z.string(),
  meeting_url: z.string().nullable(),
  staging_url: z.string().nullable(),
  starts_in_minutes: z.number(),
  /** Within the next hour: "Mulai 1 jam lagi". */
  soon: z.boolean(),
  label: z.string(),
  href: z.string(),
});
export type UatUpcoming = z.infer<typeof uatUpcomingSchema>;

/** Shown on the home page's awaiting items. */
export const awaitingUatSchema = z.object({
  starts_at: z.string(),
  meeting_url: z.string().nullable(),
  staging_url: z.string().nullable(),
  round: z.number(),
});
