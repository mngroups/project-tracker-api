import { AppError } from "@mono/server-kit";
import type { Presigner } from "../../app.js";
import type { Caller } from "../../auth-context.js";
import type { IntakeAttachmentRow } from "../../db/schema/index.js";
import { type AuthProvisioner, ProvisioningError } from "../../integrations/auth-provisioning.js";
import { isUniqueViolation, type ProjectsRepository } from "../projects/repository.js";
import { findTemplate } from "../projects/templates.js";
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
  duplicateCode: "Kode project sudah dipakai",
  publicLinkConflict: "Link umum sedang diperbarui, coba lagi",
} as const;

const iso = (d: Date | null) => d?.toISOString() ?? null;

const summary = (r: IntakeListRow): IntakeSummary => ({
  id: r.id,
  status: r.status,
  company_name: r.companyName,
  contact_name: r.contactName,
  contact_email: r.contactEmail,
  project_title: r.projectTitle,
  project_type: r.projectType,
  link_kind: r.linkKind,
  link_label: r.linkLabel,
  files_count: r.filesCount,
  submitted_at: iso(r.submittedAt),
  created_at: r.createdAt.toISOString(),
  project_id: r.projectId,
});

const BUDGET_LABELS: Record<string, string> = {
  lt_50jt: "Kurang dari Rp 50 juta",
  "50_150jt": "Rp 50 - 150 juta",
  "150_500jt": "Rp 150 - 500 juta",
  gt_500jt: "Lebih dari Rp 500 juta",
  belum_tahu: "Belum tahu",
};

/**
 * The project description (max 2000 characters, the projects column) is a digest of what the
 * client asked for. When it does not fit, it is cut with an ellipsis: the full text stays on the
 * intake.
 */
export function buildDescription(i: {
  goals: string;
  scope: string;
  targetUsers: string;
  references: string;
  budgetRange: string | null;
  targetDate: string | null;
}): string {
  const parts: [string, string | null][] = [
    ["Tujuan", i.goals],
    ["Ruang lingkup", i.scope],
    ["Pengguna sasaran", i.targetUsers],
    ["Referensi", i.references],
    ["Perkiraan anggaran", i.budgetRange ? (BUDGET_LABELS[i.budgetRange] ?? i.budgetRange) : null],
    ["Target selesai", i.targetDate],
  ];
  const text = parts
    .filter(([, v]) => v?.trim())
    .map(([h, v]) => `${h}:\n${v?.trim()}`)
    .join("\n\n");
  return text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1)}…`;
}

/** Business logic: no Fastify, no SQL. */
export function createIntakesService(
  repo: IntakesRepository,
  projects: ProjectsRepository,
  provisioner: AuthProvisioner,
  presigner: Pick<Presigner, "presignDownload">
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
        company_name: r.companyName,
        contact_phone: r.contactPhone,
        contact_title: r.contactTitle,
        goals: r.goals,
        scope: r.scope,
        target_users: r.targetUsers,
        target_date: r.targetDate,
        budget_range: r.budgetRange,
        references: r.references,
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
      const [pub, invites] = await Promise.all([
        repo.activePublicLink(caller.orgId),
        repo.listLinks(caller.orgId),
      ]);
      return {
        public: {
          id: pub?.id ?? null,
          active: Boolean(pub),
          created_at: iso(pub?.createdAt ?? null),
        },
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

    /** The raw token leaves the server here, once; only its hash is stored. */
    async createLink(caller: Caller, body: CreateLinkBody): Promise<CreatedLink> {
      if (body.kind === "public") {
        try {
          const { link, token } = await repo.rotatePublic(caller.orgId, caller.userId);
          return { id: link.id, kind: "public", token, intake_id: null };
        } catch (err) {
          if (isUniqueViolation(err)) throw new AppError(409, MESSAGES_MANAGE.publicLinkConflict);
          throw err;
        }
      }
      const { link, intake, token } = await repo.createInvite(
        caller.orgId,
        caller.userId,
        body.label,
        {
          ...(body.company_name && { companyName: body.company_name }),
          ...(body.contact_name && { contactName: body.contact_name }),
          ...(body.contact_email && { contactEmail: body.contact_email }),
        }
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
            code: body.code,
            name: body.name,
            description: buildDescription(intake),
            pmName: body.pm_name ?? null,
            pmEmail: body.pm_email ?? null,
            pmPhone: body.pm_phone ?? null,
            startDate: body.start_date ?? null,
            targetDate: body.target_date ?? null,
            createdBy: caller.userId,
          },
          plan: template?.milestones ?? [],
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError(409, MESSAGES_MANAGE.duplicateCode);
        throw err;
      }
      // Lost a race with another decision.
      if (!created) throw new AppError(409, MESSAGES_MANAGE.notSubmitted);
      const projectId = created.project.id;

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
