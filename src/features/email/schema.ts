import { z } from "zod";

export const preferenceQuerySchema = z.object({ t: z.string().min(1).max(1000) });
export const preferenceBodySchema = z.object({ weekly_summary: z.boolean() });
export const preferenceSchema = z.object({ email: z.string(), weekly_summary: z.boolean() });
export type Preference = z.infer<typeof preferenceSchema>;
