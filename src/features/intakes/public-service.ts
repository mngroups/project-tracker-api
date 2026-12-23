import { randomUUID } from "node:crypto";
import { AppError } from "@mono/server-kit";
import type { Presigner } from "../../app.js";
import type { IntakeAttachmentRow, IntakeLinkRow, IntakeRow } from "../../db/schema/index.js";
import { GoogleCalendarError } from "../../integrations/google/calendar.js";
import { type Booking, MESSAGES_BOOKING } from "../calendar/booking.js";
import { DEFAULT_SETTINGS } from "../calendar/service.js";
import { formatWib, toWibIso } from "../calendar/slots.js";
import type { LeadHooks } from "../leads/hooks.js";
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
import { hashToken, type IntakesRepository, SLOT_TAKEN } from "./repository.js";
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
  bookingOnly: "Tautan ini hanya untuk booking discovery",
  websiteOnly: "Tautan ini hanya untuk formulir di website",
  slotTaken: SLOT_TAKEN,
  dayTimeRequired: "Pilih hari dan waktu yang diinginkan",
  alreadyBooked: (when: string) => `Anda sudah punya jadwal discovery pada ${when}`,
} as const;

/**
 * Which forms each link accepts. Invites carry a Discovery draft. The public link still takes the
 * website form, for sites set up before the website link existed.
 */
const FORMS_OF: Record<IntakeLinkRow["kind"], readonly SubmitBody["form_version"][]> = {
  public: FORM_VERSIONS.filter((v) => v !== "booking-v1"),
  invite: ["discovery-v1", "discovery-v2"],
  website: ["website-lead-v1"],
  booking: ["booking-v1"],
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
  onSubmitted?: (orgId: string, intakeId: string) => Promise<void>,
  /** Marketing's Google Calendar: free slots and the event of a booked one. Absent = feature off. */
  booking?: Booking,
  /** Links the submission to a lead, and moves the lead when a slot is booked. Never throws. */
  leadHooks?: Pick<LeadHooks, "onIntakeSubmitted" | "onBooked">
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
    if (l.kind === "booking") throw new AppError(409, MESSAGES_INTAKE.bookingOnly);
    if (l.kind === "public") throw new AppError(409, publicMessage);
    const intake = await repo.findIntakeOfLink(l.orgId, l.id);
    /* v8 ignore next -- @preserve every invite is created together with its intake */
    if (!intake) throw new AppError(404, MESSAGES_INTAKE.linkNotFound);
    if (intake.status !== "draft") throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
    return intake;
  }

  /**
   * The slot a submit asks for, checked against Marketing's calendar. `null` when none is wanted.
   * When Google cannot answer (unreachable, revoked, not connected) the slot is kept unverified:
   * the unique index still guards races and Marketing is told to invite by hand (`verified: false`).
   * Without the feature (no booking dependency) the slot is dropped and day/time take over.
   */
  async function chooseSlot(
    l: IntakeLinkRow,
    answers: Answers
  ): Promise<{ start: Date; end: Date; verified: boolean; access?: string } | null> {
    const picked = answers.meeting_slot;
    if (typeof picked !== "string" || !picked) return null;
    const start = new Date(picked);
    const email = typeof answers.email === "string" ? answers.email : "";
    const digits = (typeof answers.whatsapp === "string" ? answers.whatsapp : "").replace(
      /\D/g,
      ""
    );
    const existing = await repo.findFutureBooking(l.orgId, email, digits, new Date());
    if (existing?.meetingStart) {
      throw new AppError(409, MESSAGES_INTAKE.alreadyBooked(formatWib(existing.meetingStart)));
    }
    const free = (await booking?.freeSlots(l.orgId)) ?? {
      available: false,
      slotMinutes: 0,
      slots: [],
    };
    if (!free.available) {
      if (!booking) {
        delete answers.meeting_slot;
        const filled = (v: unknown) => Array.isArray(v) && v.length > 0;
        if (!filled(answers.meeting_days) || !filled(answers.meeting_times)) {
          throw new AppError(422, MESSAGES_INTAKE.dayTimeRequired);
        }
        return null;
      }
      const minutes = free.slotMinutes || DEFAULT_SETTINGS.slotMinutes;
      return { start, end: new Date(start.getTime() + minutes * 60_000), verified: false };
    }
    if (!free.slots.some((s) => s.getTime() === start.getTime())) {
      throw new AppError(409, MESSAGES_INTAKE.slotTaken);
    }
    return {
      start,
      end: new Date(start.getTime() + free.slotMinutes * 60_000),
      verified: true,
      ...(free.access && { access: free.access }),
    };
  }

  /** Creates the Calendar event. A failure never loses the submission: it is flagged for Marketing. */
  async function book(row: IntakeRow, access?: string): Promise<void> {
    if (!booking) return;
    try {
      const event = await booking.book(row.orgId, row, access);
      await repo.setBooking(row.orgId, row.id, {
        status: event ? "booked" : "failed",
        eventId: event?.eventId ?? null,
      });
    } catch (err) {
      await repo
        .setBooking(row.orgId, row.id, { status: "failed", eventId: null })
        .catch(() => undefined);
      if (err instanceof GoogleCalendarError && err.kind === "revoked") {
        await booking.markError(row.orgId, MESSAGES_BOOKING.revoked).catch(() => undefined);
      }
    }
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
      if (l.kind === "booking") {
        const spec = formFor("booking-v1");
        return { ...base(spec, spec.id), answers: {}, status: null, files: [] };
      }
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

    async slots(
      token: string
    ): Promise<{ available: boolean; slot_minutes: number; slots: string[] }> {
      const l = await link(token);
      if (l.kind === "website") throw new AppError(409, MESSAGES_INTAKE.websiteOnly);
      const free = (await booking?.freeSlots(l.orgId)) ?? {
        available: false,
        slotMinutes: 0,
        slots: [],
      };
      return {
        available: free.available,
        slot_minutes: free.slotMinutes,
        slots: free.slots.map(toWibIso),
      };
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
      const meeting = await chooseSlot(l, answers);
      const values = {
        answers,
        formVersion: body.form_version,
        ...promote(answers),
        ...(meeting && { meetingStart: meeting.start, meetingEnd: meeting.end }),
      };
      let row: IntakeRow;
      if (l.kind !== "invite") {
        row = await repo.insertSubmitted(l.orgId, l.id, values);
      } else {
        const intake = await repo.findIntakeOfLink(l.orgId, l.id);
        /* v8 ignore next -- @preserve every invite is created together with its intake */
        if (!intake) throw new AppError(404, MESSAGES_INTAKE.linkNotFound);
        const submitted = await repo.submitDraft(l.orgId, intake.id, values);
        if (!submitted) throw new AppError(409, MESSAGES_INTAKE.alreadySubmitted);
        row = submitted;
      }
      // The lead first, so a booking then moves it on to "dijadwalkan".
      await leadHooks?.onIntakeSubmitted(l.orgId, row.id);
      if (meeting?.verified) await book(row, meeting.access);
      else if (meeting) {
        await repo
          .setBooking(row.orgId, row.id, { status: "failed", eventId: null })
          .catch(() => undefined);
      }
      if (meeting) await leadHooks?.onBooked(l.orgId, row.id, meeting.start);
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
