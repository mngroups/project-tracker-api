import { randomUUID } from "node:crypto";
import { AppError } from "@mono/server-kit";
import type { Presigner } from "../../app.js";
import type { IntakeAttachmentRow, IntakeLinkRow, IntakeRow } from "../../db/schema/index.js";
import { isUniqueViolation } from "../projects/repository.js";
import { PROJECT_TEMPLATES } from "../projects/templates.js";
import { hashToken, type IntakesRepository } from "./repository.js";
import {
  type CommitBody,
  type DraftBody,
  MAX_INTAKE_FILES,
  type PresignBody,
  type PublicIntake,
  type SubmitBody,
} from "./schema.js";

export const MESSAGES_INTAKE = {
  linkNotFound: "Link tidak ditemukan",
  linkRevoked: "Link sudah tidak berlaku",
  alreadySubmitted: "Formulir sudah dikirim",
  publicNoDraft: "Tautan umum tidak mendukung penyimpanan draf",
  publicNoFiles: "Tautan umum tidak mendukung unggah berkas",
  tooManyFiles: `Maksimal ${MAX_INTAKE_FILES} berkas`,
  invalidFile: "File tidak valid",
  duplicateFile: "File sudah tersimpan",
  notFound: "Data tidak ditemukan",
} as const;

type FilePresigner = Pick<Presigner, "presign" | "stat">;

export const intakeKeyPrefix = (intakeId: string) => `intake/${intakeId}`;

const fields = (row: IntakeRow) => ({
  company_name: row.companyName,
  contact_name: row.contactName,
  contact_email: row.contactEmail,
  contact_phone: row.contactPhone,
  contact_title: row.contactTitle,
  project_title: row.projectTitle,
  project_type: row.projectType,
  goals: row.goals,
  scope: row.scope,
  target_users: row.targetUsers,
  target_date: row.targetDate,
  budget_range: row.budgetRange,
  references: row.references,
});

const toValues = (b: DraftBody | SubmitBody) => ({
  ...(b.company_name !== undefined && { companyName: b.company_name }),
  ...(b.contact_name !== undefined && { contactName: b.contact_name }),
  ...(b.contact_email !== undefined && { contactEmail: b.contact_email }),
  ...(b.contact_phone !== undefined && { contactPhone: b.contact_phone }),
  ...(b.contact_title !== undefined && { contactTitle: b.contact_title }),
  ...(b.project_title !== undefined && { projectTitle: b.project_title }),
  ...(b.project_type !== undefined && { projectType: b.project_type }),
  ...(b.goals !== undefined && { goals: b.goals }),
  ...(b.scope !== undefined && { scope: b.scope }),
  ...(b.target_users !== undefined && { targetUsers: b.target_users }),
  ...(b.target_date !== undefined && { targetDate: b.target_date }),
  ...(b.budget_range !== undefined && { budgetRange: b.budget_range }),
  ...(b.references !== undefined && { references: b.references }),
});

const toFile = (f: IntakeAttachmentRow) => ({
  id: f.id,
  file_name: f.fileName,
  content_type: f.contentType,
  size: f.size,
});

/**
 * The anonymous side: no caller, no login. The org comes ONLY from the token's hash; nothing in
 * a response names an org id or another intake.
 */
export function createPublicIntakeService(
  repo: IntakesRepository,
  presignerFor: (keyPrefix: string) => FilePresigner,
  limits: { maxBytes: number; allowedTypes: readonly string[] }
) {
  async function link(token: string): Promise<IntakeLinkRow> {
    const row = await repo.findLinkByHash(hashToken(token));
    if (!row) throw new AppError(404, MESSAGES_INTAKE.linkNotFound);
    if (row.revokedAt) throw new AppError(410, MESSAGES_INTAKE.linkRevoked);
    return row;
  }

  /** The single intake of an invite link, while it is still a draft. */
  async function draftOf(token: string, publicMessage: string): Promise<IntakeRow> {
    const l = await link(token);
    if (l.kind === "public") throw new AppError(409, publicMessage);
    const intake = await repo.findIntakeOfLink(l.orgId, l.id);
    /* v8 ignore next -- @preserve every invite is created together with its intake */
    if (!intake) throw new AppError(404, MESSAGES_INTAKE.linkNotFound);
    if (intake.status !== "draft") throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
    return intake;
  }

  return {
    async get(token: string): Promise<PublicIntake> {
      const l = await link(token);
      const templates = PROJECT_TEMPLATES.map((t) => ({ id: t.id, name: t.name }));
      if (l.kind === "public") {
        return { kind: "public", label: l.label, templates, intake: null, status: null, files: [] };
      }
      const intake = await repo.findIntakeOfLink(l.orgId, l.id);
      /* v8 ignore next 3 -- @preserve every invite is created together with its intake */
      if (!intake) {
        return { kind: "invite", label: l.label, templates, intake: null, status: null, files: [] };
      }
      const files = await repo.filesOf(l.orgId, intake.id);
      return {
        kind: "invite",
        label: l.label,
        templates,
        intake: fields(intake),
        status: intake.status,
        files: files.map(toFile),
      };
    },

    async saveDraft(token: string, body: DraftBody): Promise<PublicIntake> {
      const intake = await draftOf(token, MESSAGES_INTAKE.publicNoDraft);
      const saved = await repo.saveDraft(intake.orgId, intake.id, toValues(body));
      if (!saved) throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
      return this.get(token);
    },

    async submit(
      token: string,
      body: SubmitBody
    ): Promise<{ id: string; status: IntakeRow["status"] }> {
      const l = await link(token);
      // A filled honeypot is a bot: answer as if it worked and keep nothing.
      if (body.website) return { id: randomUUID(), status: "submitted" };
      const { website: _honeypot, ...rest } = body;
      const values = toValues(rest);
      if (l.kind === "public") {
        const row = await repo.insertSubmitted(l.orgId, l.id, values);
        return { id: row.id, status: row.status };
      }
      const intake = await repo.findIntakeOfLink(l.orgId, l.id);
      /* v8 ignore next -- @preserve every invite is created together with its intake */
      if (!intake) throw new AppError(404, MESSAGES_INTAKE.linkNotFound);
      const row = await repo.submitDraft(l.orgId, intake.id, values);
      if (!row) throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
      return { id: row.id, status: row.status };
    },

    async presign(token: string, body: PresignBody) {
      const intake = await draftOf(token, MESSAGES_INTAKE.publicNoFiles);
      if ((await repo.countFiles(intake.orgId, intake.id)) >= MAX_INTAKE_FILES) {
        throw new AppError(422, MESSAGES_INTAKE.tooManyFiles);
      }
      return presignerFor(intakeKeyPrefix(intake.id)).presign({
        filename: body.filename,
        contentType: body.content_type,
        size: body.size,
        maxBytes: limits.maxBytes,
        allowedTypes: limits.allowedTypes,
      });
    },

    async commitFile(token: string, body: CommitBody) {
      const intake = await draftOf(token, MESSAGES_INTAKE.publicNoFiles);
      const prefix = intakeKeyPrefix(intake.id);
      // The key must be one this intake's presign produced, and really be in storage.
      if (!body.s3_key.startsWith(`${prefix}/${body.upload_uuid}/`)) {
        throw new AppError(422, MESSAGES_INTAKE.invalidFile);
      }
      const stored = await presignerFor(prefix).stat(body.s3_key);
      if (!stored) throw new AppError(422, MESSAGES_INTAKE.invalidFile);
      try {
        const result = await repo.addFile(intake.orgId, intake.id, MAX_INTAKE_FILES, {
          s3Key: body.s3_key,
          fileName: body.file_name,
          contentType: stored.contentType,
          size: stored.size,
        });
        if (!result.ok) {
          throw new AppError(
            result.reason === "too_many" ? 422 : 409,
            result.reason === "too_many"
              ? MESSAGES_INTAKE.tooManyFiles
              : MESSAGES_INTAKE.alreadySubmitted
          );
        }
        return toFile(result.file);
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError(409, MESSAGES_INTAKE.duplicateFile);
        throw err;
      }
    },
  };
}

export type PublicIntakeService = ReturnType<typeof createPublicIntakeService>;
