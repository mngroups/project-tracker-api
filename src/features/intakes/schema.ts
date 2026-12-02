import { presignResponseSchema } from "@mono/auth";
import { z } from "zod";
import { BUDGET_RANGES, INTAKE_KINDS, INTAKE_STATUSES } from "../../db/schema/index.js";
import { projectFields } from "../projects/schema.js";
import { PROJECT_TEMPLATE_IDS } from "../projects/templates.js";

export const MAX_INTAKE_FILES = 5;

const timestamp = z.string();
const date = z.iso.date();

/** Trimmed, bounded text. */
const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1, "Wajib diisi").max(max);
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const projectType = z.enum([...PROJECT_TEMPLATE_IDS, "lainnya"]);

export const tokenParamsSchema = z.object({ token: z.string().min(1).max(200) });
export const idParamsSchema = z.object({ id: z.uuid() });
export const fileParamsSchema = z.object({ id: z.uuid(), fileId: z.uuid() });

// ---- request bodies -------------------------------------------------------------------------

/** Draft save: every field optional; empty strings are allowed (an unfilled field). */
export const draftBodySchema = z.object({
  company_name: text(150).optional(),
  contact_name: text(100).optional(),
  contact_email: z.union([z.literal(""), email]).optional(),
  contact_phone: text(30).optional(),
  contact_title: text(100).optional(),
  project_title: text(150).optional(),
  project_type: z.union([z.literal(""), projectType]).optional(),
  goals: text(4000).optional(),
  scope: text(4000).optional(),
  target_users: text(2000).optional(),
  target_date: date.nullable().optional(),
  budget_range: z.enum(BUDGET_RANGES).nullable().optional(),
  references: text(2000).optional(),
});

/** Submit: the required fields must be filled. `website` is a honeypot real people leave empty. */
export const submitBodySchema = z.object({
  company_name: required(150),
  contact_name: required(100),
  contact_email: email,
  contact_phone: required(30),
  contact_title: text(100).default(""),
  project_title: required(150),
  project_type: projectType,
  goals: required(4000),
  scope: required(4000),
  target_users: text(2000).default(""),
  target_date: date.nullable().default(null),
  budget_range: z.enum(BUDGET_RANGES).nullable().default(null),
  references: text(2000).default(""),
  website: z.string().max(500).optional(),
});

export const presignBodySchema = z.object({
  filename: z.string().min(1).max(255),
  content_type: z.string().min(1),
  size: z.number().int().positive(),
});
export const commitBodySchema = z.object({
  upload_uuid: z.string().min(1).max(100),
  s3_key: z.string().min(1).max(600),
  file_name: z.string().trim().min(1).max(255),
});

export const listQuerySchema = z.object({ status: z.enum(INTAKE_STATUSES).optional() });

export const createLinkBodySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("public") }),
  z.object({
    kind: z.literal("invite"),
    label: required(150),
    contact_name: text(100).optional(),
    contact_email: z.union([z.literal(""), email]).optional(),
    company_name: text(150).optional(),
  }),
]);

export const rejectBodySchema = z.object({ reason: required(1000) });

export const approveBodySchema = projectFields
  .pick({
    code: true,
    name: true,
    pm_name: true,
    pm_email: true,
    pm_phone: true,
    start_date: true,
    target_date: true,
  })
  .partial()
  .required({ code: true, name: true })
  .extend({
    template_id: z.enum(PROJECT_TEMPLATE_IDS).optional(),
    create_client_account: z.boolean().default(true),
  })
  .refine((v) => !v.start_date || !v.target_date || v.target_date >= v.start_date, {
    message: "Tanggal target tidak boleh sebelum tanggal mulai",
    path: ["target_date"],
  });

// ---- responses ------------------------------------------------------------------------------

export const draftFieldsSchema = z.object({
  company_name: z.string(),
  contact_name: z.string(),
  contact_email: z.string(),
  contact_phone: z.string(),
  contact_title: z.string(),
  project_title: z.string(),
  project_type: z.string(),
  goals: z.string(),
  scope: z.string(),
  target_users: z.string(),
  target_date: date.nullable(),
  budget_range: z.enum(BUDGET_RANGES).nullable(),
  references: z.string(),
});

export const publicFileSchema = z.object({
  id: z.string(),
  file_name: z.string(),
  content_type: z.string(),
  size: z.number(),
});

export const publicIntakeSchema = z.object({
  kind: z.enum(INTAKE_KINDS),
  label: z.string(),
  templates: z.array(z.object({ id: z.string(), name: z.string() })),
  intake: draftFieldsSchema.nullable(),
  status: z.enum(INTAKE_STATUSES).nullable(),
  files: z.array(publicFileSchema),
});

export const submitResultSchema = z.object({ id: z.string(), status: z.enum(INTAKE_STATUSES) });
export const presignResultSchema = presignResponseSchema;

export const intakeSummarySchema = z.object({
  id: z.string(),
  status: z.enum(INTAKE_STATUSES),
  company_name: z.string(),
  contact_name: z.string(),
  contact_email: z.string(),
  project_title: z.string(),
  project_type: z.string(),
  link_kind: z.enum(INTAKE_KINDS),
  link_label: z.string(),
  files_count: z.number(),
  submitted_at: timestamp.nullable(),
  created_at: timestamp,
  project_id: z.string().nullable(),
});

export const intakeListSchema = z.object({
  items: z.array(intakeSummarySchema),
  counts: z.object({
    draft: z.number(),
    submitted: z.number(),
    approved: z.number(),
    rejected: z.number(),
  }),
});

export const intakeDetailSchema = intakeSummarySchema.extend(draftFieldsSchema.shape).extend({
  reject_reason: z.string().nullable(),
  decided_by_name: z.string().nullable(),
  decided_at: timestamp.nullable(),
  link_id: z.string(),
  files: z.array(publicFileSchema.extend({ created_at: timestamp })),
});

export const downloadSchema = z.object({ url: z.string(), expires_in: z.number() });

export const linkListSchema = z.object({
  public: z.object({
    id: z.string().nullable(),
    active: z.boolean(),
    created_at: timestamp.nullable(),
  }),
  invites: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      created_at: timestamp,
      revoked_at: timestamp.nullable(),
      intake_id: z.string().nullable(),
      intake_status: z.enum(INTAKE_STATUSES).nullable(),
      company_name: z.string(),
      contact_name: z.string(),
      contact_email: z.string(),
    })
  ),
});

/** The raw token is only ever returned here, once. */
export const createdLinkSchema = z.object({
  id: z.string(),
  kind: z.enum(INTAKE_KINDS),
  token: z.string(),
  intake_id: z.string().nullable(),
});

export const approveResultSchema = z.object({
  project_id: z.string(),
  client: z
    .object({
      user_id: z.string(),
      email: z.string(),
      created: z.boolean(),
      temporary_password: z.string().optional(),
    })
    .nullable(),
  client_access: z.enum(["granted", "failed", "skipped"]),
  reason: z.string().optional(),
});

export const pendingIntakeSchema = z.object({
  id: z.string(),
  company_name: z.string(),
  project_title: z.string(),
  submitted_at: timestamp,
  href: z.string(),
});

export type DraftBody = z.infer<typeof draftBodySchema>;
export type SubmitBody = z.infer<typeof submitBodySchema>;
export type PresignBody = z.infer<typeof presignBodySchema>;
export type CommitBody = z.infer<typeof commitBodySchema>;
export type ListQuery = z.infer<typeof listQuerySchema>;
export type CreateLinkBody = z.infer<typeof createLinkBodySchema>;
export type ApproveBody = z.infer<typeof approveBodySchema>;
export type PublicIntake = z.infer<typeof publicIntakeSchema>;
export type IntakeSummary = z.infer<typeof intakeSummarySchema>;
export type IntakeList = z.infer<typeof intakeListSchema>;
export type IntakeDetail = z.infer<typeof intakeDetailSchema>;
export type LinkList = z.infer<typeof linkListSchema>;
export type CreatedLink = z.infer<typeof createdLinkSchema>;
export type ApproveResult = z.infer<typeof approveResultSchema>;
export type PendingIntake = z.infer<typeof pendingIntakeSchema>;
