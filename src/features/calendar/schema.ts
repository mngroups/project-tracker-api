import { z } from "zod";
import { SLOT_MINUTES } from "../../db/schema/calendar.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Format jam HH:MM");

const dayHoursEntry = z.object({
  day: z.number().int().min(1).max(7),
  start: z.string(),
  end: z.string(),
});

const settingsFields = {
  work_days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  work_start: z.string(),
  work_end: z.string(),
  day_hours: z.array(dayHoursEntry),
  slot_minutes: z.number().int(),
  min_notice_hours: z.number().int(),
  horizon_days: z.number().int(),
};

export const settingsSchema = z.object(settingsFields);

const dayHoursInput = z
  .array(
    z.object({
      day: z.number().int().min(1).max(7),
      start: time,
      end: time,
    })
  )
  .min(1)
  .max(7)
  .superRefine((rows, ctx) => {
    if (new Set(rows.map((r) => r.day)).size !== rows.length) {
      ctx.addIssue({ code: "custom", message: "Hari kerja tidak boleh ganda" });
    }
    rows.forEach((r, i) => {
      if (r.start >= r.end) {
        ctx.addIssue({
          code: "custom",
          message: "Jam mulai harus lebih awal dari jam selesai",
          path: [i, "end"],
        });
      }
    });
  });

/**
 * Either `day_hours` (per weekday) or the old single window (`work_days` + `work_start` +
 * `work_end`). When `day_hours` is given the old fields are ignored and derived from it.
 */
export const settingsBodySchema = z
  .object({
    work_days: settingsFields.work_days
      .refine((d) => new Set(d).size === d.length, { message: "Hari kerja tidak boleh ganda" })
      .optional(),
    work_start: time.optional(),
    work_end: time.optional(),
    day_hours: dayHoursInput.optional(),
    slot_minutes: z
      .number()
      .int()
      .refine((m) => (SLOT_MINUTES as readonly number[]).includes(m), {
        message: "Durasi sesi harus 30, 45, 60 atau 90 menit",
      }),
    min_notice_hours: z.number().int().min(0).max(168),
    horizon_days: z.number().int().min(1).max(60),
  })
  .superRefine((s, ctx) => {
    if (s.day_hours) return;
    if (!s.work_days || !s.work_start || !s.work_end) {
      ctx.addIssue({
        code: "custom",
        message: "Jam kerja per hari wajib diisi",
        path: ["day_hours"],
      });
    } else if (s.work_start >= s.work_end) {
      ctx.addIssue({
        code: "custom",
        message: "Jam mulai harus lebih awal dari jam selesai",
        path: ["work_end"],
      });
    }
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
