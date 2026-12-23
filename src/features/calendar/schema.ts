import { z } from "zod";
import { SLOT_MINUTES } from "../../db/schema/calendar.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Format jam HH:MM");

const settingsFields = {
  work_days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  work_start: z.string(),
  work_end: z.string(),
  slot_minutes: z.number().int(),
  min_notice_hours: z.number().int(),
  horizon_days: z.number().int(),
};

export const settingsSchema = z.object(settingsFields);

export const settingsBodySchema = z
  .object({
    work_days: settingsFields.work_days.refine((d) => new Set(d).size === d.length, {
      message: "Hari kerja tidak boleh ganda",
    }),
    work_start: time,
    work_end: time,
    slot_minutes: z
      .number()
      .int()
      .refine((m) => (SLOT_MINUTES as readonly number[]).includes(m), {
        message: "Durasi sesi harus 30, 45, 60 atau 90 menit",
      }),
    min_notice_hours: z.number().int().min(0).max(168),
    horizon_days: z.number().int().min(1).max(60),
  })
  .refine((s) => s.work_start < s.work_end, {
    message: "Jam mulai harus lebih awal dari jam selesai",
    path: ["work_end"],
  });

export const calendarStatusSchema = z.object({
  configured: z.boolean(),
  connected: z.boolean(),
  google_email: z.string().nullable(),
  last_error: z.string().nullable(),
  settings: settingsSchema,
});

export const connectResultSchema = z.object({ url: z.string() });

export const callbackQuerySchema = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(2048).optional(),
  error: z.string().max(200).optional(),
});

export type SettingsBody = z.infer<typeof settingsBodySchema>;
export type SettingsOut = z.infer<typeof settingsSchema>;
export type CalendarStatus = z.infer<typeof calendarStatusSchema>;
