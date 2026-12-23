import { AppError } from "@mono/server-kit";
import type { Presigner } from "../../app.js";
import type { Caller } from "../../auth-context.js";
import type { IntakeAttachmentRow } from "../../db/schema/index.js";
import { type AuthProvisioner, ProvisioningError } from "../../integrations/auth-provisioning.js";
import { decryptToken, encryptToken } from "../../integrations/google/crypto.js";
import type { LeadHooks } from "../leads/hooks.js";
import { isUniqueViolation, type ProjectsRepository } from "../projects/repository.js";
import { findTemplate } from "../projects/templates.js";
import type { Answers } from "./forms/answers.js";
import {
  CURRENT_FORM_VERSION,
  formFor,
  promote,
  serializeForm,
  suggestedTemplate,
} from "./forms/index.js";
import { type FormSpec, OTHER_VALUE, otherKey } from "./forms/spec.js";
import type { IntakeListRow, IntakesRepository } from "./repository.js";
import type {
  ApproveBody,
  ApproveResult,
  CreatedLink,
  CreateLinkBody,
  IntakeDetail,
  IntakeList,
  IntakeSummary,
  LinkList,
  ListQuery,
  PendingIntake,
} from "./schema.js";

export const DOWNLOAD_EXPIRES_IN = 300;
const DESCRIPTION_MAX = 2000;

export const MESSAGES_MANAGE = {
  notFound: "Data tidak ditemukan",
  notSubmitted: "Hanya calon project yang sudah dikirim yang bisa diproses",
  codeConflict: "Gagal membuat kode project karena bentrok dengan project lain. Coba lagi.",
  publicLinkConflict: "Link umum sedang diperbarui, coba lagi",
  websiteLinkConflict: "Link website sedang diperbarui, coba lagi",
  bookingLinkConflict: "Link booking sedang diperbarui, coba lagi",
} as const;

const LINK_CONFLICT = {
  public: MESSAGES_MANAGE.publicLinkConflict,
  website: MESSAGES_MANAGE.websiteLinkConflict,
  booking: MESSAGES_MANAGE.bookingLinkConflict,
} as const;

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** Opens a sealed org-link token; null when there is no key, no seal, or it does not open. */
function openToken(sealed: string | null, key: Buffer | undefined): string | null {
  if (!sealed || !key) return null;
  try {
    return decryptToken(sealed, key);
  } catch {
    return null;
  }
}

const linkStatus = (
  link: { id: string; createdAt: Date; tokenSealed: string | null } | null,
  key: Buffer | undefined
) => ({
  id: link?.id ?? null,
  active: Boolean(link),
  created_at: iso(link?.createdAt ?? null),
  token: openToken(link?.tokenSealed ?? null, key),
});

const summary = (r: IntakeListRow): IntakeSummary => ({
  id: r.id,
  status: r.status,
  company_name: r.companyName,
  contact_name: r.contactName,
  contact_email: r.contactEmail,
  project_title: r.projectTitle,
  services: r.services,
  link_kind: r.linkKind,
  link_label: r.linkLabel,
  files_count: r.filesCount,
  submitted_at: iso(r.submittedAt),
  created_at: r.createdAt.toISOString(),
  project_id: r.projectId,
  meeting_start: iso(r.meetingStart),
  meeting_end: iso(r.meetingEnd),
  booking_status: r.bookingStatus,
  lead_id: r.leadId,
});

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The chosen options of a single/multi question as labels, plus the "Lainnya" text. */
function choiceLabels(spec: FormSpec, id: string, a: Answers): string[] {
  const q = spec.steps.flatMap((s) => s.questions).find((x) => x.id === id);
  const raw = a[id];
  const picks = Array.isArray(raw) ? raw.map(str) : str(raw) ? [str(raw)] : [];
  return picks.map((p) =>
    p === OTHER_VALUE
      ? str(a[otherKey(id)]) || "Lainnya"
      : (q?.options?.find((o) => o.value === p)?.label ?? p)
  );
}

/**
 * The project description (max 2000 characters, the projects column): "Ringkasan Discovery",
 * a digest of what the client asked for. When it does not fit, it is cut with an ellipsis: the
 * full answers stay on the intake.
 */
export function buildDescription(spec: FormSpec, a: Answers): string {
  const service = (id: string) => {
    const level = (a.service_priority as Record<string, string> | undefined)?.[id];
    const label = choiceLabels(spec, "services", {
      services: [id],
      services_other: a.services_other,
    })[0];
    return `- ${label}${level ? ` (${level === "wajib" ? "Wajib" : "Pelengkap"})` : ""}`;
  };
  const launch = a.target_launch as { flexible?: boolean; date?: string } | undefined;
  const services = Array.isArray(a.services) ? a.services.map(str) : [];
  const metrics = [...choiceLabels(spec, "success_metrics", a), str(a.success_target)].filter(
    Boolean
  );
  const audience = [str(a.audience_traits), str(a.audience_age), str(a.audience_location)].filter(
    Boolean
  );
  const parts: [string, string][] = [
    [
      "Tujuan",
      [choiceLabels(spec, "main_goals", a).join(", "), str(a.vision)].filter(Boolean).join("\n"),
    ],
    ["Ukuran keberhasilan", metrics.join(", ")],
    ["Layanan", services.map(service).join("\n")],
    ["Target audiens", audience.join("\n")],
    ["Anggaran", choiceLabels(spec, "budget", a).join(", ")],
    ["Target peluncuran", launch ? (launch.flexible ? "Fleksibel" : str(launch.date)) : ""],
  ];
  const body = parts
    .filter(([, v]) => v.trim())
    .map(([h, v]) => `${h}:\n${v.trim()}`)
    .join("\n\n");
  if (!body) return "";
  const text = `Ringkasan Discovery\n\n${body}`;
  return text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…`;
}

/** Business logic: no Fastify, no SQL. */
export function createIntakesService(
  repo: IntakesRepository,
  projects: ProjectsRepository,
  provisioner: AuthProvisioner,
  presigner: Pick<Presigner, "presignDownload">,
  /** After an approved calon project became a project: tells the org's Project Managers. */
  onProjectCreated?: (caller: Caller, projectId: string) => Promise<void>,
  /** Keeps the lead of an intake in step with its decision. Never throws. */
  leadHooks?: Pick<LeadHooks, "onApproved" | "onRejected">,
  /** Seals org-link tokens so staff can copy the live link again. None: shown once only. */
  linkKey?: Buffer
) {
  const notFound = () => new AppError(404, MESSAGES_MANAGE.notFound);

  async function mustFind(caller: Caller, id: string) {
    const row = await repo.find(caller.orgId, id);
    if (!row) throw notFound();
    return row;
  }

  const file = (f: IntakeAttachmentRow) => ({
    id: f.id,
    file_name: f.fileName,
    content_type: f.contentType,
    size: f.size,
    created_at: f.createdAt.toISOString(),
  });

  return {
    async list(caller: Caller, q: ListQuery): Promise<IntakeList> {
      const { rows, counts } = await repo.list(caller.orgId, q.status);
      return { items: rows.map(summary), counts };
    },

    async detail(caller: Caller, id: string): Promise<IntakeDetail> {
      const r = await mustFind(caller, id);
      const files = await repo.filesOf(caller.orgId, id);
      return {
        ...summary(r),
        contact_phone: r.contactPhone,
        form_version: r.formVersion,
        form: serializeForm(formFor(r.formVersion)),
        answers: r.answers,
        suggested_template_id: suggestedTemplate(r.services, r.answers.platform ?? r.leadPlatform),
        reject_reason: r.rejectReason,
        decided_by_name: r.decidedByName,
        decided_at: iso(r.decidedAt),
        link_id: r.linkId,
        files: files.map(file),
      };
    },

    async download(caller: Caller, id: string, fileId: string) {
      await mustFind(caller, id);
      const f = await repo.findFile(caller.orgId, id, fileId);
      if (!f) throw notFound();
      return presigner.presignDownload({
        key: f.s3Key,
        filename: f.fileName,
        expiresInSeconds: DOWNLOAD_EXPIRES_IN,
      });
    },

    async links(caller: Caller): Promise<LinkList> {
      const [pub, site, book, invites] = await Promise.all([
        repo.activeLink(caller.orgId, "public"),
        repo.activeLink(caller.orgId, "website"),
        repo.activeLink(caller.orgId, "booking"),
        repo.listLinks(caller.orgId),
      ]);
      return {
        public: linkStatus(pub, linkKey),
        website: linkStatus(site, linkKey),
        booking: linkStatus(book, linkKey),
        invites: invites.map(({ link, intake }) => ({
          id: link.id,
          label: link.label,
          created_at: link.createdAt.toISOString(),
          revoked_at: iso(link.revokedAt),
          intake_id: intake?.id ?? null,
          intake_status: intake?.status ?? null,
          company_name: intake?.companyName ?? "",
          contact_name: intake?.contactName ?? "",
          contact_email: intake?.contactEmail ?? "",
        })),
      };
    },

    /** The raw token leaves the server here; org links also keep it sealed for `links`. */
    async createLink(
      caller: Caller,
      body: CreateLinkBody,
      /** The lead an invite is for (already checked to belong to the caller's org). */
      leadId: string | null = null
    ): Promise<CreatedLink> {
      if (body.kind !== "invite") {
        try {
          const { link, token } = await repo.rotateLink(
            caller.orgId,
            body.kind,
            caller.userId,
            (t) => (linkKey ? encryptToken(t, linkKey) : null)
          );
          return { id: link.id, kind: body.kind, token, intake_id: null };
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new AppError(409, LINK_CONFLICT[body.kind]);
          }
          throw err;
        }
      }
      // The prefill lives in `answers` too, so the first autosave does not wipe it.
      const answers: Answers = {
        ...(body.company_name && { business_name: body.company_name }),
        ...(body.contact_name && { contact_name: body.contact_name }),
        ...(body.contact_email && { email: body.contact_email }),
      };
      const { link, intake, token } = await repo.createInvite(
        caller.orgId,
        caller.userId,
        body.label,
        { answers, formVersion: CURRENT_FORM_VERSION, ...promote(answers) },
        leadId
      );
      return { id: link.id, kind: "invite", token, intake_id: intake.id };
    },

    async revokeLink(caller: Caller, id: string): Promise<null> {
      if (!(await repo.revokeLink(caller.orgId, id))) throw notFound();
      return null;
    },

    async reject(caller: Caller, id: string, reason: string): Promise<null> {
      await mustFind(caller, id);
      if (!(await repo.reject(caller.orgId, id, caller, reason))) {
        throw new AppError(409, MESSAGES_MANAGE.notSubmitted);
      }
      await leadHooks?.onRejected(caller.orgId, id, reason);
      return null;
    },

    async approve(caller: Caller, id: string, body: ApproveBody): Promise<ApproveResult> {
      const intake = await mustFind(caller, id);
      if (intake.status !== "submitted") throw new AppError(409, MESSAGES_MANAGE.notSubmitted);

      const template = body.template_id ? findTemplate(body.template_id) : undefined;
      let created: Awaited<ReturnType<IntakesRepository["approve"]>>;
      try {
        created = await repo.approve({
          orgId: caller.orgId,
          intakeId: id,
          caller,
          project: {
            orgId: caller.orgId,
            name: body.name,
            description: buildDescription(formFor(intake.formVersion), intake.answers),
            intakeId: id,
            pmName: body.pm_name ?? null,
            pmEmail: body.pm_email ?? null,
            pmPhone: body.pm_phone ?? null,
            startDate: body.start_date ?? null,
            targetDate: body.target_date ?? null,
            createdBy: caller.userId,
          },
          plan: template?.milestones ?? [],
          afterApprove: (tx, { project }) =>
            leadHooks?.onApproved(caller.orgId, id, project.id, tx) ?? Promise.resolve(),
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError(409, MESSAGES_MANAGE.codeConflict);
        throw err;
      }
      // Lost a race with another decision.
      if (!created) throw new AppError(409, MESSAGES_MANAGE.notSubmitted);
      const projectId = created.project.id;
      await onProjectCreated?.(caller, projectId);

      if (!body.create_client_account) {
        return { project_id: projectId, client: null, client_access: "skipped" };
      }
      // After the commit: the project stays whatever happens to the account.
      try {
        const user = await provisioner.provisionClient({
          orgId: caller.orgId,
          email: intake.contactEmail,
          name: intake.contactName || intake.companyName,
        });
        await projects.addMember(caller.orgId, projectId, {
          userId: user.user_id,
          name: user.name,
          email: user.email,
          addedBy: caller.userId,
        });
        return {
          project_id: projectId,
          client: {
            user_id: user.user_id,
            email: user.email,
            created: user.created,
            ...(user.temporary_password && { temporary_password: user.temporary_password }),
          },
          client_access: "granted",
        };
      } catch (err) {
        return {
          project_id: projectId,
          client: null,
          client_access: "failed",
          reason: err instanceof ProvisioningError ? (err.reason ?? "unknown") : "unknown",
        };
      }
    },

    async pending(caller: Caller, limit = 50): Promise<PendingIntake[]> {
      const rows = await repo.pending(caller.orgId, limit);
      return rows.map((r) => ({
        id: r.id,
        company_name: r.companyName,
        project_title: r.projectTitle,
        submitted_at: (r.submittedAt ?? r.createdAt).toISOString(),
        href: `/calon-project/${r.id}`,
      }));
    },
  };
}

export type IntakesService = ReturnType<typeof createIntakesService>;
