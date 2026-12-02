import { z } from "zod";
import { PROJECT_HEALTHS, PROJECT_STATUSES } from "../../db/schema/index.js";
import { noteSchema } from "../notes/schema.js";
import { awaitingUatSchema } from "../uat/schema.js";
import { weeklyUpdateSchema } from "../updates/schema.js";

export const homeSchema = z.object({
  awaiting: z.array(
    z.object({
      project_id: z.string(),
      project_name: z.string(),
      milestone_id: z.string(),
      milestone_title: z.string(),
      due_date: z.iso.date().nullable(),
      submitted_at: z.string(),
      submitted_by_name: z.string(),
      /** The open UAT session, so the page can say "UAT Sprint 2 · Kamis 14:00". */
      uat: awaitingUatSchema.nullable(),
    })
  ),
  projects: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      status: z.enum(PROJECT_STATUSES),
      health: z.enum(PROJECT_HEALTHS),
      pm_name: z.string().nullable(),
      progress: z.number(),
      progress_delta: z.number().nullable(),
      unseen_count: z.number(),
      next_milestone: z.object({ title: z.string(), due_date: z.iso.date().nullable() }).nullable(),
      latest_note: noteSchema.nullable(),
      latest_update: weeklyUpdateSchema.nullable(),
    })
  ),
  insights: z.object({
    tasks_done_week: z.number(),
    files_added_week: z.number(),
    on_target: z.number(),
    /** Active projects with enough history to forecast: the denominator of `on_target`. */
    forecastable: z.number(),
    late: z.number(),
    active: z.number(),
  }),
});

export type Home = z.infer<typeof homeSchema>;
