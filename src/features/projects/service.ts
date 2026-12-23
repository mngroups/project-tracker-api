import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { MilestoneRow, ProjectRow, TaskRow } from "../../db/schema/index.js";
import { type AuthProvisioner, ProvisioningError } from "../../integrations/auth-provisioning.js";
import type { ActivityRecorder } from "../activities/recorder.js";
import type { LeadLinker } from "../leads/link.js";
import { assertClientProject, hasClientFields, KIND_MESSAGES } from "./kind.js";
import { isOverdue, progressOf } from "./progress.js";
import {
  isUniqueViolation,
  type ProjectsRepository,
  type ProjectWithCounts,
} from "./repository.js";
import type {
  AddMemberBody,
  CreateBody,
  ListQuery,
  MemberGrant,
  MemberItem,
  MilestoneItem,
  Project,
  ProjectListItem,
  ProjectSummary,
  ProjectTemplateList,
  TaskItem,
  UpdateBody,
} from "./schema.js";
import { findTemplate, PROJECT_TEMPLATES } from "./templates.js";

export const MESSAGES = {
  notFound: "Data tidak ditemukan",
  codeConflict: "Gagal membuat kode project karena bentrok dengan project lain. Coba lagi.",
  dateOrder: "Tanggal target tidak boleh sebelum tanggal mulai",
  leadForbidden: "Anda tidak punya izin menghubungkan calon client",
  provisioningFailed: "Gagal membuat akun klien, coba lagi",
} as const;

type Counts = Pick<
  ProjectWithCounts,
  "taskTotal" | "taskDone" | "milestoneCount" | "milestoneDone" | "awaitingCount"
>;

const today = () => new Date().toISOString().slice(0, 10);

const toListItem = (row: ProjectRow, c: Counts): ProjectListItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  kind: row.kind,
  status: row.status,
  health: row.health,
  start_date: row.startDate,
  target_date: row.targetDate,
  progress: progressOf(c.taskDone, c.taskTotal),
  is_overdue: isOverdue(row.targetDate, row.status, today()),
  milestone_count: c.milestoneCount,
  milestone_done_count: c.milestoneDone,
  awaiting_approval_count: c.awaitingCount,
  pm_name: row.pmName,
  pm_email: row.pmEmail,
  pm_phone: row.pmPhone,
  updated_at: row.updatedAt.toISOString(),
});

export const toTask = (t: TaskRow): TaskItem => ({
  id: t.id,
  milestone_id: t.milestoneId,
  title: t.title,
  status: t.status,
  assignee_name: t.assigneeName,
  due_date: t.dueDate,
  position: t.position,
  is_internal: t.isInternal,
  source: t.source,
});

/** Progress counts only client-visible tasks, so a PM quotes the same number the client sees. */
export const clientProgress = (tasks: TaskRow[]): number => {
  const counted = tasks.filter((t) => !t.isInternal);
  return progressOf(counted.filter((t) => t.status === "done").length, counted.length);
};

export const toMilestone = (m: MilestoneRow, tasks: TaskRow[]): MilestoneItem => ({
  id: m.id,
  title: m.title,
  description: m.description,
  position: m.position,
  due_date: m.dueDate,
  status: m.status,
  progress: clientProgress(tasks),
  decided_by_name: m.decidedByName,
  decided_at: m.decidedAt?.toISOString() ?? null,
  decision_note: m.decisionNote,
  tasks: tasks.map(toTask),
});

/** Business logic: no Fastify, no SQL. */
export function createProjectsService(
  repo: ProjectsRepository,
  activity: ActivityRecorder,
  provisioner: AuthProvisioner,
  /** Billing triggers on status changes (start / completion terms). */
  onStatusChange?: (
    orgId: string,
    projectId: string,
    from: ProjectRow["status"],
    to: ProjectRow["status"]
  ) => Promise<void>,
  /** After a project is created and committed: tells the org's Project Managers. Never throws. */
  onCreated?: (caller: Caller, projectId: string) => Promise<void>,
  /** Links a project to the calon client it came from (`lead_id` in the create body). */
  leads?: LeadLinker
) {
  async function detail(caller: Caller, row: ProjectRow): Promise<Project> {
    const [ms, ts] = await Promise.all([
      repo.milestonesOf(caller.orgId, row.id),
      repo.tasksOf(caller.orgId, row.id, caller.canSeeInternal),
    ]);
    const byMilestone = new Map<string, TaskRow[]>();
    for (const t of ts)
      byMilestone.set(t.milestoneId, [...(byMilestone.get(t.milestoneId) ?? []), t]);
    const counted = ts.filter((t) => !t.isInternal);
    return {
      ...toListItem(row, {
        taskTotal: counted.length,
        taskDone: counted.filter((t) => t.status === "done").length,
        milestoneCount: ms.length,
        milestoneDone: ms.filter((m) => m.status === "approved").length,
        awaitingCount: ms.filter((m) => m.status === "awaiting_approval").length,
      }),
      description: row.description,
      completed_at: row.completedAt?.toISOString() ?? null,
      staging_url: row.stagingUrl,
      staging_version: row.stagingVersion,
      intake_id: caller.canManageIntakes ? row.intakeId : null,
      milestones: ms.map((m) => toMilestone(m, byMilestone.get(m.id) ?? [])),
    };
  }

  async function mustFind(caller: Caller, id: string): Promise<ProjectRow> {
    const row = await repo.findProject(caller, id);
    if (!row) throw new AppError(404, MESSAGES.notFound);
    return row;
  }

  const values = (body: UpdateBody) => ({
    ...(body.name !== undefined && { name: body.name }),
    ...(body.kind !== undefined && { kind: body.kind }),
    ...(body.description !== undefined && { description: body.description }),
    ...(body.status !== undefined && { status: body.status }),
    ...(body.health !== undefined && { health: body.health }),
    ...(body.start_date !== undefined && { startDate: body.start_date }),
    ...(body.target_date !== undefined && { targetDate: body.target_date }),
    ...(body.pm_name !== undefined && { pmName: body.pm_name }),
    ...(body.pm_email !== undefined && { pmEmail: body.pm_email }),
    ...(body.pm_phone !== undefined && { pmPhone: body.pm_phone }),
    ...(body.staging_url !== undefined && { stagingUrl: body.staging_url }),
    ...(body.staging_version !== undefined && { stagingVersion: body.staging_version }),
  });

  return {
    async list(caller: Caller, q: ListQuery): Promise<{ items: ProjectListItem[]; total: number }> {
      const { rows, total } = await repo.list(caller, {
        offset: (q.page - 1) * q.page_size,
        limit: q.page_size,
        search: q.search || undefined,
        status: q.status,
        health: q.health,
        kind: q.kind,
      });
      return { items: rows.map((r) => toListItem(r, r)), total };
    },

    async summary(caller: Caller): Promise<ProjectSummary> {
      const s = await repo.summary(caller);
      return {
        total: s.total,
        on_track: s.onTrack,
        at_risk: s.atRisk,
        off_track: s.offTrack,
        completed: s.completed,
        awaiting_approval: s.awaiting,
      };
    },

    /** Fresh state of one project, as this caller may see it. Used by the nested features too. */
    /** The built-in templates, as the create form lists them. */
    templates(): ProjectTemplateList {
      return PROJECT_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        milestones: t.milestones.map((m) => ({
          title: m.title,
          description: m.description,
          task_count: m.tasks.length,
        })),
      }));
    },

    async getDetail(caller: Caller, id: string): Promise<Project> {
      return detail(caller, await mustFind(caller, id));
    },

    async listMembers(caller: Caller, id: string): Promise<MemberItem[]> {
      await mustFind(caller, id);
      const rows = await repo.listMembers(caller.orgId, id);
      return rows.map((m) => ({
        user_id: m.userId,
        name: m.userName,
        email: m.userEmail,
        added_at: m.createdAt.toISOString(),
      }));
    },

    /**
     * Gives a client a login (created when new) and access to this project. The project is
     * resolved through the caller's scope first: `project_members` has no org-consistency FK,
     * so nothing may be provisioned or inserted for a project the caller cannot see.
     */
    async addMember(caller: Caller, id: string, body: AddMemberBody): Promise<MemberGrant> {
      assertClientProject(await mustFind(caller, id));
      let user: Awaited<ReturnType<AuthProvisioner["provisionClient"]>>;
      try {
        user = await provisioner.provisionClient({
          orgId: caller.orgId,
          email: body.email,
          name: body.name,
        });
      } catch (err) {
        if (err instanceof ProvisioningError) {
          throw new AppError(502, MESSAGES.provisioningFailed, {
            data: { reason: err.reason ?? "unknown" },
          });
        }
        throw err;
      }
      await repo.addMember(caller.orgId, id, {
        userId: user.user_id,
        name: user.name,
        email: user.email,
        addedBy: caller.userId,
      });
      return user;
    },

    async removeMember(caller: Caller, id: string, userId: string): Promise<null> {
      await mustFind(caller, id);
      if (!(await repo.removeMember(caller.orgId, id, userId))) {
        throw new AppError(404, MESSAGES.notFound);
      }
      return null;
    },

    async create(caller: Caller, body: CreateBody): Promise<Project> {
      if (body.kind === "internal" && hasClientFields(body)) {
        throw new AppError(422, KIND_MESSAGES.clientOnly);
      }
      if (body.lead_id) {
        if (body.kind === "internal") throw new AppError(422, KIND_MESSAGES.leadIsClient);
        if (!caller.canManageIntakes) throw new AppError(403, MESSAGES.leadForbidden);
        await leads?.assertLinkable(caller.orgId, body.lead_id);
      }
      try {
        const template = body.template_id ? findTemplate(body.template_id) : undefined;
        const row = await repo.insert(
          {
            ...values(body),
            name: body.name,
            orgId: caller.orgId,
            createdBy: caller.userId,
            completedAt: body.status === "completed" ? new Date() : null,
          },
          template?.milestones
        );
        if (body.lead_id) await leads?.link(caller, body.lead_id, row.id);
        await onCreated?.(caller, row.id);
        return await detail(caller, row);
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError(409, MESSAGES.codeConflict);
        throw err;
      }
    },

    async update(caller: Caller, id: string, body: UpdateBody): Promise<Project> {
      const current = await mustFind(caller, id);
      const start = body.start_date === undefined ? current.startDate : body.start_date;
      const target = body.target_date === undefined ? current.targetDate : body.target_date;
      if (start && target && target < start) throw new AppError(422, MESSAGES.dateOrder);

      // Checked against the kind the project will have after this update.
      const nextKind = body.kind ?? current.kind;
      if (nextKind === "internal" && hasClientFields(body)) {
        throw new AppError(422, KIND_MESSAGES.clientOnly);
      }
      const becomesInternal = current.kind === "client" && nextKind === "internal";
      if (becomesInternal && (await repo.switchBlockers(caller.orgId, id))) {
        throw new AppError(422, KIND_MESSAGES.switchBlocked);
      }
      const clearClientFields = becomesInternal
        ? { pmEmail: null, pmPhone: null, stagingUrl: null, stagingVersion: null }
        : {};

      const completedAt =
        body.status === undefined
          ? {}
          : {
              completedAt: body.status !== "completed" ? null : (current.completedAt ?? new Date()),
            };
      const row = await repo.update(caller.orgId, id, {
        ...values(body),
        ...completedAt,
        ...clearClientFields,
      });
      if (!row) throw new AppError(404, MESSAGES.notFound);
      const changes = [
        ["project_status_changed", current.status, row.status],
        ["project_health_changed", current.health, row.health],
        ["target_date_changed", current.targetDate, row.targetDate],
      ] as const;
      for (const [type, from, to] of changes) {
        if (from !== to)
          await activity.record(caller, { projectId: id, type, payload: { from, to } });
      }
      if (onStatusChange && current.status !== row.status) {
        await onStatusChange(caller.orgId, id, current.status, row.status);
      }
      return await detail(caller, row);
    },

    async archive(caller: Caller, id: string): Promise<null> {
      if (!(await repo.archive(caller.orgId, id))) throw new AppError(404, MESSAGES.notFound);
      return null;
    },
  };
}

export type ProjectsService = ReturnType<typeof createProjectsService>;
