import { z } from "zod";
import { ACTIVITY_TYPES } from "../../db/schema/index.js";
import { forecastSchema } from "../insights/schema.js";
import { noteSchema } from "../notes/schema.js";

export const weeklySummarySchema = z.object({
  tasks_done: z.number(),
  files_added: z.number(),
  milestones: z.array(z.object({ title: z.string(), type: z.enum(ACTIVITY_TYPES) })),
  progress: z.number(),
  progress_delta: z.number().nullable(),
  forecast: forecastSchema.nullable(),
  empty: z.boolean(),
});

export const weeklyUpdateSchema = z.object({
  week_start: z.iso.date(),
  summary: weeklySummarySchema,
  notes: z.array(noteSchema),
});

export type WeeklyUpdateItem = z.infer<typeof weeklyUpdateSchema>;
export type WeeklySummary = z.infer<typeof weeklySummarySchema>;
