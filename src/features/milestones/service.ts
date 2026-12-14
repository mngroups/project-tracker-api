import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { MilestoneRow, ProjectRow, UatSessionRow } from "../../db/schema/index.js";
import type { ActivityRecorder } from "../activities/recorder.js";
import type { BillingDecisionHook } from "../billing/triggers.js";
import type { EmailNotifier } from "../email/notifier.js";
import { assertClientProject, assertInternalProject } from "../projects/kind.js";
import type { ProjectsRepository } from "../projects/repository.js";
import type { MilestoneItem } from "../projects/schema.js";
import { MESSAGES as PROJECT_MESSAGES, toMilestone } from "../projects/service.js";
import { type ApprovalAction, nextStatus } from "./approval.js";
import type { MilestonesRepository } from "./repository.js";
import type { CreateMilestoneBody, DecisionBody, UpdateMilestoneBody } from "./schema.js";

export const MESSAGES = {
  notFound: PROJECT_MESSAGES.notFound,
  badOrder: "Urutan milestone tidak valid",
  badStatus: "Status milestone tidak memungkinkan aksi ini",
  noteRequired: "Catatan revisi wajib diisi",
  approvedDelete: "Milestone yang sudah disetujui tidak dapat dihapus",
} as const;

const DECISION_TYPES = {
  submit: "milestone_submitted",
  approve: "milestone_approved",
  request_changes: "milestone_changes_requested",
} as const;

/**
 * What a decision does when the milestone has an open UAT session (see `features/uat/hooks.ts`).
 * `beforeDecision` may refuse; both run in the decision's transaction.
 */
export type UatDecisionHooks = {
  beforeDecision(
    caller: Caller,
    milestone: MilestoneRow,
    action: "approve" | "request_changes"
  ): Promise<UatSessionRow | null>;
  afterDecision(
    caller: Caller,
    session: UatSessionRow,
    milestone: MilestoneRow,
    action: "approve" | "request_changes"
  ): Promise<void>;
};

/** Business logic: no Fastify, no SQL. */
export function createMilestonesService(
  repo: MilestonesRepository,
  projects: ProjectsRepository,
  activity: ActivityRecorder,
  uat?: UatDecisionHooks,
  billing?: BillingDecisionHook,
  email?: EmailNotifier
) {
  async function mustFindProject(caller: Caller, projectId: string): Promise<ProjectRow> {
    const project = await projects.findProject(caller, projectId);
    if (!project) throw new AppError(404, MESSAGES.notFound);
    return project;
  }

  async function mustFind(caller: Caller, projectId: string, id: string): Promise<MilestoneRow> {
    await mustFindProject(caller, projectId);
    const row = await repo.findInProject(caller.orgId, projectId, id);
    if (!row) throw new AppError(404, MESSAGES.notFound);
    return row;
  }

  async function present(caller: Caller, row: MilestoneRow): Promise<MilestoneItem> {
    return toMilestone(row, await repo.tasksOf(caller.orgId, row.id, caller.canSeeInternal));
  }

  async function decide(
    caller: Caller,
    projectId: string,
    id: string,
    action: ApprovalAction,
    note: string | undefined
  ): Promise<MilestoneItem> {
    assertClientProject(await mustFindProject(caller, projectId));
    const current = await mustFind(caller, projectId, id);
    const text = note?.trim() || null;
    if (action === "request_changes" && !text) throw new AppError(422, MESSAGES.noteRequired);
    const to = nextStatus(action, current.status);
    if (!to) throw new AppError(422, MESSAGES.badStatus);
    const decided = action !== "submit";
    const session = uat && decided ? await uat.beforeDecision(caller, current, action) : null;
    // Zero rows: the status changed since the read (e.g. a concurrent approve).
    const row = await repo.setStatus(caller.orgId, projectId, id, current.status, {
      status: to,
      decidedBy: decided ? caller.userId : null,
      decidedByName: decided ? caller.userName : null,
      decidedAt: decided ? new Date() : null,
      decisionNote: decided ? text : null,
    });
    if (!row) throw new AppError(422, MESSAGES.badStatus);
    await projects.touch(caller.orgId, projectId);
    if (uat && session && decided) await uat.afterDecision(caller, session, row, action);
    if (billing && action === "approve") await billing.afterApprove(caller.orgId, id);
    const activityId = await activity.record(caller, {
      projectId,
      milestoneId: id,
      type: DECISION_TYPES[action],
      payload: { title: row.title, ...(action === "request_changes" && { note: text }) },
    });
    if (email && action === "submit") {
      await email.milestoneSubmitted(caller, {
        projectId,
        milestoneId: id,
        title: row.title,
        activityId,
      });
    }
    return present(caller, row);
  }

  /**
   * Internal projects only: a milestone finishes (stored as `approved`, so progress counts it)
   * or is reopened by the team, with no client, billing, email or UAT side effects.
   */
  async function setInternalStatus(
    caller: Caller,
    projectId: string,
    id: string,
    action: "complete" | "reopen"
  ): Promise<MilestoneItem> {
    assertInternalProject(await mustFindProject(caller, projectId));
    const current = await mustFind(caller, projectId, id);
    const complete = action === "complete";
    const allowed = complete
      ? current.status === "pending" || current.status === "in_progress"
      : current.status === "approved";
    if (!allowed) throw new AppError(422, MESSAGES.badStatus);
    const row = await repo.setStatus(caller.orgId, projectId, id, current.status, {
      status: complete ? "approved" : "in_progress",
      decidedBy: complete ? caller.userId : null,
      decidedByName: complete ? caller.userName : null,
      decidedAt: complete ? new Date() : null,
      decisionNote: null,
    });
    if (!row) throw new AppError(422, MESSAGES.badStatus);
    await projects.touch(caller.orgId, projectId);
    await activity.record(caller, {
      projectId,
      milestoneId: id,
      type: complete ? "milestone_completed" : "milestone_reopened",
      payload: { title: row.title },
    });
    return present(caller, row);
  }

  return {
    mustFind,
    complete: (caller: Caller, projectId: string, id: string) =>
      setInternalStatus(caller, projectId, id, "complete"),
    reopen: (caller: Caller, projectId: string, id: string) =>
      setInternalStatus(caller, projectId, id, "reopen"),
    present,

    submit: (caller: Caller, projectId: string, id: string, body: DecisionBody) =>
      decide(caller, projectId, id, "submit", body.note),
    approve: (caller: Caller, projectId: string, id: string, body: DecisionBody) =>
      decide(caller, projectId, id, "approve", body.note),
    requestChanges: (caller: Caller, projectId: string, id: string, body: DecisionBody) =>
      decide(caller, projectId, id, "request_changes", body.note),

    async create(caller: Caller, projectId: string, body: CreateMilestoneBody) {
      await mustFindProject(caller, projectId);
      const row = await repo.insert(caller.orgId, projectId, {
        title: body.title,
        ...(body.description !== undefined && { description: body.description }),
        ...(body.due_date !== undefined && { dueDate: body.due_date }),
      });
      await projects.touch(caller.orgId, projectId);
      return present(caller, row);
    },

    async update(caller: Caller, projectId: string, id: string, body: UpdateMilestoneBody) {
      const current = await mustFind(caller, projectId, id);
      if (current.status === "awaiting_approval" || current.status === "approved") {
        throw new AppError(422, MESSAGES.badStatus);
      }
      const row = await repo.update(caller.orgId, projectId, id, {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.description !== undefined && { description: body.description }),
        ...(body.due_date !== undefined && { dueDate: body.due_date }),
        ...(body.status !== undefined && { status: body.status }),
      });
      if (!row) throw new AppError(404, MESSAGES.notFound);
      await projects.touch(caller.orgId, projectId);
      if (current.status !== "in_progress" && row.status === "in_progress") {
        await activity.record(caller, {
          projectId,
          milestoneId: id,
          type: "milestone_started",
          payload: { title: row.title },
        });
      }
      return present(caller, row);
    },

    async remove(caller: Caller, projectId: string, id: string): Promise<null> {
      const current = await mustFind(caller, projectId, id);
      if (current.status === "approved") throw new AppError(422, MESSAGES.approvedDelete);
      if (!(await repo.delete(caller.orgId, projectId, id))) {
        throw new AppError(404, MESSAGES.notFound);
      }
      await projects.touch(caller.orgId, projectId);
      return null;
    },

    async reorder(caller: Caller, projectId: string, ids: string[]): Promise<null> {
      await mustFindProject(caller, projectId);
      const existing = await repo.idsOf(caller.orgId, projectId);
      const valid =
        ids.length === existing.length &&
        new Set(ids).size === ids.length &&
        existing.every((id) => ids.includes(id));
      if (!valid) throw new AppError(422, MESSAGES.badOrder);
      await repo.reorder(caller.orgId, projectId, ids);
      await projects.touch(caller.orgId, projectId);
      return null;
    },
  };
}

export type MilestonesService = ReturnType<typeof createMilestonesService>;
