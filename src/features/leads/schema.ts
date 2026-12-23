import { z } from "zod";
import {
  LEAD_ACTIVITY_KINDS,
  LEAD_PLATFORMS,
  LEAD_SOURCES,
  LEAD_STAGES,
} from "../../db/schema/index.js";

const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1, "Wajib diisi").max(max);
const email = z.union([z.literal(""), z.string().trim().toLowerCase().pipe(z.email().max(254))]);
const date = z.iso.date();
const services = z.array(required(100)).max(20);

export const idParamsSchema = z.object({ id: z.uuid() });

export const listQuerySchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  owner: z.literal("me").optional(),
  due: z.literal("1").optional(),
  q: z.string().trim().max(100).optional(),
});

export const createBodySchema = z.object({
  name: required(100),
  business_name: text(150).optional(),
  whatsapp: text(30).optional(),
  email: email.optional(),
  source: z.enum(LEAD_SOURCES),
  services: services.optional(),
  platform: z.enum(LEAD_PLATFORMS).nullable().optional(),
  next_follow_up_on: date.nullable().optional(),
});

export const patchBodySchema = z.object({
  name: required(100).optional(),
  business_name: text(150).optional(),
  whatsapp: text(30).optional(),
  email: email.optional(),
  source: z.enum(LEAD_SOURCES).optional(),
  services: services.optional(),
  platform: z.enum(LEAD_PLATFORMS).nullable().optional(),
  stage: z.enum(LEAD_STAGES).optional(),
  lost_reason: text(500).nullable().optional(),
  notes: text(5000).optional(),
  next_follow_up_on: date.nullable().optional(),
});

export const noteBodySchema = z.object({
  body: required(2000),
  next_follow_up_on: date.nullable().optional(),
});

const summaryFields = {
  id: z.string(),
  name: z.string(),
  business_name: z.string(),
  whatsapp: z.string(),
  email: z.string(),
  source: z.enum(LEAD_SOURCES),
  platform: z.enum(LEAD_PLATFORMS).nullable(),
  stage: z.enum(LEAD_STAGES),
  owner_name: z.string().nullable(),
  next_follow_up_on: z.string().nullable(),
  due: z.boolean(),
  updated_at: z.string(),
};

export const leadSummarySchema = z.object(summaryFields);
export const leadListSchema = z.object({ items: z.array(leadSummarySchema) });

export const activitySchema = z.object({
  id: z.string(),
  kind: z.enum(LEAD_ACTIVITY_KINDS),
  stage: z.enum(LEAD_STAGES).nullable(),
  body: z.string(),
  created_by: z.string(),
  created_by_name: z.string(),
  created_at: z.string(),
});

export const leadIntakeSchema = z.object({
  id: z.string(),
  status: z.string(),
  form_version: z.string(),
  submitted_at: z.string().nullable(),
  meeting_start: z.string().nullable(),
  booking_status: z.string().nullable(),
});

export const leadDetailSchema = z.object({
  ...summaryFields,
  services: z.array(z.string()),
  lost_reason: z.string().nullable(),
  notes: z.string(),
  owner_id: z.string().nullable(),
  project_id: z.string().nullable(),
  project_code: z.string().nullable(),
  created_at: z.string(),
  activities: z.array(activitySchema),
  intakes: z.array(leadIntakeSchema),
});

export const inviteResultSchema = z.object({ url: z.string(), token: z.string() });

export type ListQuery = z.infer<typeof listQuerySchema>;
export type CreateBody = z.infer<typeof createBodySchema>;
export type PatchBody = z.infer<typeof patchBodySchema>;
export type NoteBody = z.infer<typeof noteBodySchema>;
export type LeadSummary = z.infer<typeof leadSummarySchema>;
export type LeadList = z.infer<typeof leadListSchema>;
export type LeadDetail = z.infer<typeof leadDetailSchema>;
export type InviteResult = z.infer<typeof inviteResultSchema>;
