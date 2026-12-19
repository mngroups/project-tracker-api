import { randomUUID } from "node:crypto";
import { AppError } from "@mono/server-kit";
import type { Presigner } from "../../app.js";
import type { IntakeAttachmentRow, IntakeLinkRow, IntakeRow } from "../../db/schema/index.js";
import { isUniqueViolation } from "../projects/repository.js";
import type { Answers } from "./forms/answers.js";
import { sanitizeAnswers } from "./forms/answers.js";
import {
  CURRENT_FORM_VERSION,
  FORM_VERSIONS,
  formFor,
  promote,
  serializeForm,
} from "./forms/index.js";
import type { FormSpec } from "./forms/spec.js";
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
  formNotAllowed: "Formulir ini tidak bisa dikirim lewat tautan ini",
  websiteOnly: "Tautan ini hanya untuk formulir di website",
} as const;

/**
 * Which forms each link accepts. Invites carry a Discovery draft. The public link still takes the
 * website form, for sites set up before the website link existed.
 */
const FORMS_OF: Record<IntakeLinkRow["kind"], readonly SubmitBody["form_version"][]> = {
  public: FORM_VERSIONS,
  invite: [CURRENT_FORM_VERSION],
  website: ["website-lead-v1"],
};

type FilePresigner = Pick<Presigner, "presign" | "stat">;

export const intakeKeyPrefix = (intakeId: string) => `intake/${intakeId}`;

const answersOf = (row: IntakeRow): Answers => row.answers;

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
  limits: { maxBytes: number; allowedTypes: readonly string[] },
  /** After a calon project is submitted: tells the org's Marketing and PMs. Never throws. */
  onSubmitted?: (orgId: string, intakeId: string) => Promise<void>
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
    if (l.kind === "website") throw new AppError(409, MESSAGES_INTAKE.websiteOnly);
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
      if (l.kind === "website") throw new AppError(409, MESSAGES_INTAKE.websiteOnly);
      const base = (spec: FormSpec, version: string) => ({
        kind: l.kind,
        label: l.label,
        form: serializeForm(spec),
        form_version: version,
      });
      if (l.kind === "public") {
        const spec = formFor(CURRENT_FORM_VERSION);
        return { ...base(spec, spec.id), answers: {}, status: null, files: [] };
      }
      const intake = await repo.findIntakeOfLink(l.orgId, l.id);
      /* v8 ignore next 4 -- @preserve every invite is created together with its intake */
      if (!intake) {
        const spec = formFor(CURRENT_FORM_VERSION);
        return { ...base(spec, spec.id), answers: {}, status: null, files: [] };
      }
      const files = await repo.filesOf(l.orgId, intake.id);
      return {
        ...base(formFor(intake.formVersion), intake.formVersion),
        answers: answersOf(intake),
        status: intake.status,
        files: files.map(toFile),
      };
    },

    async saveDraft(token: string, body: DraftBody): Promise<PublicIntake> {
      const intake = await draftOf(token, MESSAGES_INTAKE.publicNoDraft);
      const saved = await repo.saveDraft(intake.orgId, intake.id, (current) => {
        const answers = { ...current, ...body.answers };
        return { answers, ...promote(answers) };
      });
      if (!saved) throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
      return this.get(token);
    },

    async submit(
      token: string,
      body: SubmitBody
    ): Promise<{ id: string; status: IntakeRow["status"] }> {
      const l = await link(token);
      if (!FORMS_OF[l.kind].includes(body.form_version)) {
        throw new AppError(409, MESSAGES_INTAKE.formNotAllowed);
      }
      // A filled honeypot is a bot: answer as if it worked and keep nothing.
      if (body.website) return { id: randomUUID(), status: "submitted" };
      // Only visible questions are kept: a ticked-then-unticked service leaves nothing behind.
      const answers = sanitizeAnswers(formFor(body.form_version), body.answers);
      const values = { answers, formVersion: body.form_version, ...promote(answers) };
      if (l.kind !== "invite") {
        const row = await repo.insertSubmitted(l.orgId, l.id, values);
        await onSubmitted?.(l.orgId, row.id);
        return { id: row.id, status: row.status };
      }
      const intake = await repo.findIntakeOfLink(l.orgId, l.id);
      /* v8 ignore next -- @preserve every invite is created together with its intake */
      if (!intake) throw new AppError(404, MESSAGES_INTAKE.linkNotFound);
      const row = await repo.submitDraft(l.orgId, intake.id, values);
      if (!row) throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
      await onSubmitted?.(l.orgId, row.id);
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
