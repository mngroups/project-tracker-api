import { presignResponseSchema } from "@mono/auth";
import { z } from "zod";
import { BOOKING_STATUSES, INTAKE_KINDS, INTAKE_STATUSES } from "../../db/schema/index.js";
import { projectFields } from "../projects/schema.js";
import { PROJECT_TEMPLATE_IDS } from "../projects/templates.js";
import { buildDraftSchema, buildSubmitSchema } from "./forms/answers.js";
import { DISCOVERY_V1 } from "./forms/discovery-v1.js";
import { CURRENT_FORM_VERSION, FORM_VERSIONS, formFor } from "./forms/index.js";
import { QUESTION_TYPES } from "./forms/spec.js";

export const MAX_INTAKE_FILES = 5;

const timestamp = z.string();

/** Trimmed, bounded text. */
const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1, "Wajib diisi").max(max);
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const tokenParamsSchema = z.object({ token: z.string().min(1).max(200) });
export const idParamsSchema = z.object({ id: z.uuid() });
export const fileParamsSchema = z.object({ id: z.uuid(), fileId: z.uuid() });

// ---- request bodies -------------------------------------------------------------------------

/**
 * Draft save: `answers` holds any subset of the form's questions (lenient: types and lengths).
 * Keys sent replace the stored ones; unknown keys are dropped.
 */
export const draftBodySchema = z.object({ answers: buildDraftSchema(DISCOVERY_V1) });

/**
 * Submit: the full answer set, checked against the spec of `form_version` (required, `showIf`,
 * option membership). No `form_version` means the Discovery form. `website` is a honeypot real
 * people leave empty. The answers in the parsed body are the validated ones.
 */
export const submitBodySchema = z
  .object({
    form_version: z.enum(FORM_VERSIONS).default(CURRENT_FORM_VERSION),
    answers: z.record(z.string(), z.unknown()),
    website: z.string().max(500).optional(),
  })
  .transform((body, ctx) => {
    const parsed = buildSubmitSchema(formFor(body.form_version)).safeParse(body.answers);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.issues.push({
          code: "custom",
          message: issue.message,
          path: ["answers", ...issue.path],
          input: body.answers,
        });
      }
      return z.NEVER;
    }
    return { ...body, answers: parsed.data as Record<string, unknown> };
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
  z.object({ kind: z.literal("website") }),
  z.object({ kind: z.literal("booking") }),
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
    name: true,
    pm_name: true,
    pm_email: true,
    pm_phone: true,
    start_date: true,
    target_date: true,
  })
  .partial()
  .required({ name: true })
  .extend({
    template_id: z.enum(PROJECT_TEMPLATE_IDS).optional(),
    create_client_account: z.boolean().default(true),
  })
  .refine((v) => !v.start_date || !v.target_date || v.target_date >= v.start_date, {
    message: "Tanggal target tidak boleh sebelum tanggal mulai",
    path: ["target_date"],
  });

// ---- responses ------------------------------------------------------------------------------

export const slotsSchema = z.object({
  available: z.boolean(),
  slot_minutes: z.number(),
  slots: z.array(z.string()),
});

export const answersSchema = z.record(z.string(), z.unknown());

const optionSchema = z.object({ value: z.string(), label: z.string() });
export const questionSchema = z.object({
  id: z.string(),
  label: z.string(),
  type: z.enum(QUESTION_TYPES),
  required: z.boolean(),
  help: z.string().optional(),
  placeholder: z.string().optional(),
  options: z.array(optionSchema).optional(),
  allow_other: z.boolean().optional(),
  show_if: z.object({ question: z.string(), values: z.array(z.string()) }).optional(),
  max_length: z.number().optional(),
  priority_of: z.string().optional(),
  required_unless: z.string().optional(),
});
export const formSpecSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  estimated_minutes: z.number(),
  steps: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string().optional(),
      questions: z.array(questionSchema),
    })
  ),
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
  form: formSpecSchema,
  form_version: z.string(),
  answers: answersSchema,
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
  services: z.array(z.string()),
  link_kind: z.enum(INTAKE_KINDS),
  link_label: z.string(),
  files_count: z.number(),
  submitted_at: timestamp.nullable(),
  created_at: timestamp,
  project_id: z.string().nullable(),
  meeting_start: timestamp.nullable(),
  meeting_end: timestamp.nullable(),
  booking_status: z.enum(BOOKING_STATUSES).nullable(),
  lead_id: z.string().nullable(),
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

export const intakeDetailSchema = intakeSummarySchema.extend({
  contact_phone: z.string(),
  form_version: z.string(),
  form: formSpecSchema,
  answers: answersSchema,
  /** The built-in template that fits the chosen services, to preselect on approve. */
  suggested_template_id: z.string().nullable(),
  reject_reason: z.string().nullable(),
  decided_by_name: z.string().nullable(),
  decided_at: timestamp.nullable(),
  link_id: z.string(),
  files: z.array(publicFileSchema.extend({ created_at: timestamp })),
});

export const downloadSchema = z.object({ url: z.string(), expires_in: z.number() });

const linkStatusSchema = z.object({
  id: z.string().nullable(),
  active: z.boolean(),
  created_at: timestamp.nullable(),
  /** The live link's token, for copying it again; null when it cannot be shown. */
  token: z.string().nullable(),
});

export const linkListSchema = z.object({
  public: linkStatusSchema,
  website: linkStatusSchema,
  booking: linkStatusSchema,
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

export type FormSpecJson = z.infer<typeof formSpecSchema>;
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
