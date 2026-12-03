import { z } from "zod";

export const forecastSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("insufficient") }),
  z.object({ kind: z.literal("on_target"), date: z.iso.date() }),
  z.object({
    kind: z.literal("late"),
    date: z.iso.date(),
    days_late: z.number(),
    severe: z.boolean(),
  }),
]);

export const insightsSchema = z.object({
  progress: z.number(),
  progress_delta: z.number().nullable(),
  weekly_progress: z.array(z.number()),
  week: z.object({
    tasks_done: z.number(),
    files_added: z.number(),
    milestones_moved: z.number(),
  }),
  forecast: forecastSchema.nullable(),
});

export const cronResultSchema = z.object({ processed: z.number() });

export type Insights = z.infer<typeof insightsSchema>;
