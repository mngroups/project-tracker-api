import { z } from "zod";
import {
  MILESTONE_STATUSES,
  PROJECT_HEALTHS,
  PROJECT_KINDS,
  PROJECT_STATUSES,
  TASK_SOURCES,
  TASK_STATUSES,
} from "../../db/schema/index.js";
import { PROJECT_TEMPLATE_IDS } from "./templates.js";

const date = z.iso.date();
const timestamp = z.string();

const hasBlankOrControl = (v: string) =>
  [...v].some((ch) => ch.charCodeAt(0) <= 0x20 || ch.charCodeAt(0) === 0x7f);

/** `http(s)`, no whitespace/control characters and no `user:pass@`. */
const isHttpUrl = (v: string) => {
  if (hasBlankOrControl(v)) return false;
  try {
    const u = new URL(v);
    return ["http:", "https:"].includes(u.protocol) && !u.username && !u.password;
  } catch {
    return false;
  }
};

/** An `http(s)` URL, or empty/null for "none" (stored as null). */
export const optionalHttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || isHttpUrl(v), {
    message: "URL harus diawali http:// atau https://, tanpa spasi dan tanpa nama pengguna",
  })
  .nullable()
  .transform((v) => (v ? new URL(v).href : null));

export const memberSchema = z.object({
  user_id: z.string(),
  name: z.string(),
  email: z.string(),
  added_at: z.string(),
});
export const memberListSchema = z.array(memberSchema);
export const memberParamsSchema = z.object({ id: z.uuid(), userId: z.string().min(1).max(200) });
export const addMemberBodySchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  name: z.string().trim().min(1).max(100),
});
/** What the PM sees after adding a client; the password is shown once, never stored. */
export const memberGrantSchema = z.object({
  user_id: z.string(),
  email: z.string(),
  name: z.string(),
  created: z.boolean(),
  temporary_password: z.string().optional(),
});
export type AddMemberBody = z.infer<typeof addMemberBodySchema>;
export type MemberGrant = z.infer<typeof memberGrantSchema>;
export type MemberItem = z.infer<typeof memberSchema>;

export const taskSchema = z.object({
  id: z.string(),
  milestone_id: z.string(),
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  assignee_name: z.string().nullable(),
  due_date: date.nullable(),
  position: z.number(),
  is_internal: z.boolean(),
  /** `uat`: a finding from a UAT session ("Temuan UAT"). */
  source: z.enum(TASK_SOURCES).nullable(),
});

export const milestoneSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  position: z.number(),
  due_date: date.nullable(),
  status: z.enum(MILESTONE_STATUSES),
  progress: z.number(),
  decided_by_name: z.string().nullable(),
  decided_at: timestamp.nullable(),
  decision_note: z.string().nullable(),
  tasks: z.array(taskSchema),
});

export const projectListItemSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(PROJECT_KINDS),
  status: z.enum(PROJECT_STATUSES),
  health: z.enum(PROJECT_HEALTHS),
  start_date: date.nullable(),
  target_date: date.nullable(),
  progress: z.number(),
  is_overdue: z.boolean(),
  milestone_count: z.number(),
  milestone_done_count: z.number(),
  awaiting_approval_count: z.number(),
  pm_name: z.string().nullable(),
  pm_email: z.string().nullable(),
  pm_phone: z.string().nullable(),
  updated_at: timestamp,
});

export const projectSchema = projectListItemSchema.extend({
  description: z.string(),
  completed_at: timestamp.nullable(),
  /** "Lingkungan uji": where the client tries the work. */
  staging_url: z.string().nullable(),
  staging_version: z.string().nullable(),
  /** The Discovery this project came from; null for clients (staff only). */
  intake_id: z.string().nullable(),
  milestones: z.array(milestoneSchema),
});

export const projectListSchema = z.object({
  items: z.array(projectListItemSchema),
  total: z.number(),
});

export const projectSummarySchema = z.object({
  total: z.number(),
  on_track: z.number(),
  at_risk: z.number(),
  off_track: z.number(),
  completed: z.number(),
  awaiting_approval: z.number(),
});

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  health: z.enum(PROJECT_HEALTHS).optional(),
  kind: z.enum(PROJECT_KINDS).optional(),
});

export const idParamsSchema = z.object({ id: z.uuid() });

export const projectFields = z.object({
  staging_url: optionalHttpUrl,
  staging_version: z
    .string()
    .trim()
    .max(50)
    .nullable()
    .transform((v) => v || null),
  name: z.string().trim().min(1).max(150),
  kind: z.enum(PROJECT_KINDS),
  description: z.string().max(2000),
  status: z.enum(PROJECT_STATUSES),
  health: z.enum(PROJECT_HEALTHS),
  start_date: date.nullable(),
  target_date: date.nullable(),
  pm_name: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .transform((v) => v || null),
  pm_email: z
    .union([z.literal(""), z.email().max(254)])
    .nullable()
    .transform((v) => v || null),
  // Kept as digits in international form so it can build a wa.me link: "0812…" -> "62812…".
  pm_phone: z
    .string()
    .trim()
    .nullable()
    .transform((v) => {
      const digits = (v ?? "").replace(/[\s\-().+]/g, "");
      return digits.startsWith("0") ? `62${digits.slice(1)}` : digits || null;
    })
    .refine((v) => v === null || /^[1-9][0-9]{7,14}$/.test(v), {
      message: "Nomor WhatsApp tidak valid",
    }),
});

const targetNotBeforeStart = (v: { start_date?: string | null; target_date?: string | null }) =>
  !v.start_date || !v.target_date || v.target_date >= v.start_date;
const dateOrder = {
  message: "Tanggal target tidak boleh sebelum tanggal mulai",
  path: ["target_date"],
};

export const createBodySchema = projectFields
  .partial()
  .required({ name: true })
  .extend({ template_id: z.enum(PROJECT_TEMPLATE_IDS).optional(), lead_id: z.uuid().optional() })
  .refine(targetNotBeforeStart, dateOrder);
export const updateBodySchema = projectFields.partial().refine(targetNotBeforeStart, dateOrder);

export const projectTemplateListSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    milestones: z.array(
      z.object({
        title: z.string(),
        description: z.string(),
        task_count: z.number(),
      })
    ),
  })
);

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type TaskItem = z.infer<typeof taskSchema>;
export type MilestoneItem = z.infer<typeof milestoneSchema>;
export type ProjectListItem = z.infer<typeof projectListItemSchema>;
export type Project = z.infer<typeof projectSchema>;
export type ProjectSummary = z.infer<typeof projectSummarySchema>;
export type ListQuery = z.infer<typeof listQuerySchema>;
export type CreateBody = z.infer<typeof createBodySchema>;
export type UpdateBody = z.infer<typeof updateBodySchema>;
export type ProjectTemplateList = z.infer<typeof projectTemplateListSchema>;
