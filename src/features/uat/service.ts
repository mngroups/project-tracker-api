import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { UatScenarioRow, UatSessionRow } from "../../db/schema/index.js";
import type { ActivityRecorder } from "../activities/recorder.js";
import type { MilestonesRepository } from "../milestones/repository.js";
import type { MilestonesService } from "../milestones/service.js";
import { assertClientProject } from "../projects/kind.js";
import type { ProjectsRepository } from "../projects/repository.js";
import { isUniqueViolation } from "../projects/repository.js";
import { MESSAGES as PROJECT_MESSAGES } from "../projects/service.js";
import { buildIcs } from "./ics.js";
import type { UatRepository } from "./repository.js";
import type {
  CreateUatBody,
  ScenarioResultBody,
  UatSession,
  UatUpcoming,
  UatView,
  UpdateUatBody,
} from "./schema.js";

export const MESSAGES = {
  notFound: PROJECT_MESSAGES.notFound,
  openExists: "Masih ada sesi UAT yang berjalan untuk milestone ini",
  closed: "Sesi UAT sudah selesai",
  noteRequired: "Catatan wajib diisi untuk skenario yang gagal",
  badScenario: "Skenario tidak valid",
} as const;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const iso = (d: Date) => d.toISOString();

export const toScenario = (s: UatScenarioRow) => ({
  id: s.id,
  task_id: s.taskId,
  title: s.title,
  steps: s.steps,
  position: s.position,
  result: s.result,
  client_note: s.clientNote,
  tested_by_name: s.testedByName,
  tested_at: s.testedAt ? iso(s.testedAt) : null,
  followup_task_id: s.followupTaskId,
});

export const toSession = (s: UatSessionRow, scenarios: UatScenarioRow[]): UatSession => ({
  id: s.id,
  milestone_id: s.milestoneId,
  round: s.round,
  status: s.status,
  starts_at: iso(s.startsAt),
  ends_at: iso(new Date(s.startsAt.getTime() + s.durationMinutes * MINUTE_MS)),
  duration_minutes: s.durationMinutes,
  meeting_url: s.meetingUrl,
  staging_url: s.stagingUrl,
  build_version: s.buildVersion,
  review_until: s.reviewUntil,
  notes: s.notes,
  created_by: s.createdBy,
  created_at: iso(s.createdAt),
  updated_at: iso(s.updatedAt),
  scenarios: scenarios.map(toScenario),
});

const isOpen = (s: UatSessionRow) => s.status === "scheduled" || s.status === "in_review";

/** Business logic: no Fastify, no SQL. */
export function createUatService(
  repo: UatRepository,
  milestones: MilestonesService,
  milestonesRepo: MilestonesRepository,
  projects: ProjectsRepository,
  activity: ActivityRecorder,
  opts: { appUrl?: string; now?: () => Date } = {}
) {
  const now = opts.now ?? (() => new Date());

  async function mustFindProject(caller: Caller, projectId: string) {
    const row = await projects.findProject(caller, projectId);
    if (!row) throw new AppError(404, MESSAGES.notFound);
    return row;
  }

  async function mustFindSession(caller: Caller, projectId: string, sid: string) {
    const project = await mustFindProject(caller, projectId);
    const session = await repo.findSession(caller.orgId, projectId, sid);
    if (!session) throw new AppError(404, MESSAGES.notFound);
    return { project, session };
  }

  /** Locks the session (see `lockOpen`) and refuses a finished one: the guard of every write. */
  async function lockOpen(caller: Caller, s: UatSessionRow): Promise<UatSessionRow> {
    const locked = isOpen(s) ? await repo.lockOpen(caller.orgId, s.id) : null;
    if (!locked) throw new AppError(409, MESSAGES.closed);
    return locked;
  }

  async function sessionView(caller: Caller, s: UatSessionRow): Promise<UatSession> {
    return toSession(s, await repo.scenariosOf(caller.orgId, s.id));
  }

  /** Only tasks of this milestone that clients may see can back a scenario. */
  async function validTaskIds(caller: Caller, milestoneId: string): Promise<Set<string>> {
    const tasks = await milestonesRepo.tasksOf(caller.orgId, milestoneId, false);
    return new Set(tasks.map((t) => t.id));
  }

  return {
    async create(
      caller: Caller,
      projectId: string,
      milestoneId: string,
      body: CreateUatBody
    ): Promise<UatSession> {
      assertClientProject(await mustFindProject(caller, projectId));
      const milestone = await milestones.mustFind(caller, projectId, milestoneId);
      if (await repo.openOf(caller.orgId, milestoneId)) {
        throw new AppError(409, MESSAGES.openExists);
      }
      const tasks = await milestonesRepo.tasksOf(caller.orgId, milestoneId, false);
      const taskIds = new Set(tasks.map((t) => t.id));
      const scenarios =
        body.scenarios?.map((s) => ({
          title: s.title,
          steps: s.steps ?? "",
          taskId: s.task_id ?? null,
        })) ?? tasks.map((t) => ({ title: t.title, steps: "", taskId: t.id }));
      if (scenarios.some((s) => s.taskId && !taskIds.has(s.taskId))) {
        throw new AppError(422, MESSAGES.badScenario);
      }

      let session: UatSessionRow;
      try {
        session = await repo.insertSession({
          orgId: caller.orgId,
          projectId,
          milestoneId,
          startsAt: new Date(body.starts_at),
          durationMinutes: body.duration_minutes ?? 60,
          meetingUrl: body.meeting_url ?? null,
          stagingUrl: body.staging_url ?? null,
          buildVersion: body.build_version ?? null,
          reviewUntil: body.review_until ?? null,
          notes: body.notes ?? "",
          createdBy: caller.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError(409, MESSAGES.openExists);
        throw err;
      }
      await repo.insertScenarios(
        caller.orgId,
        session.id,
        scenarios.map((s, position) => ({ ...s, position }))
      );
      // The existing submit: status change, "milestone_submitted" and touching the project.
      // Already submitted before UAT existed: keep that submission.
      if (milestone.status !== "awaiting_approval") {
        await milestones.submit(caller, projectId, milestoneId, {});
      }
      await activity.record(caller, {
        projectId,
        milestoneId,
        type: "uat_scheduled",
        payload: {
          session_id: session.id,
          round: session.round,
          title: milestone.title,
          starts_at: iso(session.startsAt),
          meeting_url: session.meetingUrl,
        },
      });
      return sessionView(caller, session);
    },

    async get(caller: Caller, projectId: string, milestoneId: string): Promise<UatView> {
      const project = await mustFindProject(caller, projectId);
      if (!(await milestonesRepo.findInProject(caller.orgId, projectId, milestoneId))) {
        throw new AppError(404, MESSAGES.notFound);
      }
      const all = await repo.sessionsOf(caller.orgId, milestoneId);
      const current = all.find(isOpen) ?? all[0] ?? null;
      const earlier = all.filter((s) => s !== current);
      const tallies = await repo.tallies(
        caller.orgId,
        earlier.map((s) => s.id)
      );
      return {
        session: current ? await sessionView(caller, current) : null,
        earlier_rounds: earlier.map((s) => ({
          id: s.id,
          round: s.round,
          status: s.status,
          starts_at: iso(s.startsAt),
          scenario_count: tallies.get(s.id)?.total ?? 0,
          passed_count: tallies.get(s.id)?.passed ?? 0,
          failed_count: tallies.get(s.id)?.failed ?? 0,
        })),
        effective_staging_url: current?.stagingUrl ?? project.stagingUrl,
        effective_build_version: current?.buildVersion ?? project.stagingVersion,
      };
    },

    async update(
      caller: Caller,
      projectId: string,
      sid: string,
      body: UpdateUatBody
    ): Promise<UatSession> {
      const found = await mustFindSession(caller, projectId, sid);
      const session = await lockOpen(caller, found.session);

      if (body.scenarios) {
        const existing = await repo.scenariosOf(caller.orgId, sid);
        const known = new Set(existing.map((s) => s.id));
        const kept = body.scenarios.flatMap((s) => (s.id ? [s.id] : []));
        const taskIds = await validTaskIds(caller, session.milestoneId);
        const bad =
          new Set(kept).size !== kept.length ||
          kept.some((id) => !known.has(id)) ||
          body.scenarios.some((s) => s.task_id && !taskIds.has(s.task_id));
        if (bad) throw new AppError(422, MESSAGES.badScenario);

        await repo.deleteScenarios(
          caller.orgId,
          sid,
          existing.filter((s) => !kept.includes(s.id)).map((s) => s.id)
        );
        const added: { title: string; steps: string; taskId: string | null; position: number }[] =
          [];
        for (const [position, s] of body.scenarios.entries()) {
          if (s.id) {
            await repo.updateScenario(caller.orgId, sid, s.id, {
              title: s.title,
              position,
              ...(s.steps !== undefined && { steps: s.steps }),
              ...(s.task_id !== undefined && { taskId: s.task_id }),
            });
          } else {
            added.push({
              title: s.title,
              steps: s.steps ?? "",
              taskId: s.task_id ?? null,
              position,
            });
          }
        }
        await repo.insertScenarios(caller.orgId, sid, added);
      }

      const row = await repo.updateSession(caller.orgId, sid, {
        updatedAt: now(),
        ...(body.starts_at !== undefined && { startsAt: new Date(body.starts_at) }),
        ...(body.duration_minutes !== undefined && { durationMinutes: body.duration_minutes }),
        ...(body.meeting_url !== undefined && { meetingUrl: body.meeting_url }),
        ...(body.staging_url !== undefined && { stagingUrl: body.staging_url }),
        ...(body.build_version !== undefined && { buildVersion: body.build_version }),
        ...(body.review_until !== undefined && { reviewUntil: body.review_until }),
        ...(body.notes !== undefined && { notes: body.notes }),
      });
      return sessionView(caller, row as UatSessionRow);
    },

    async setResult(
      caller: Caller,
      projectId: string,
      sid: string,
      scid: string,
      body: ScenarioResultBody
    ): Promise<UatSession> {
      const found = await mustFindSession(caller, projectId, sid);
      const session = await lockOpen(caller, found.session);
      const scenario = await repo.findScenario(caller.orgId, sid, scid);
      if (!scenario) throw new AppError(404, MESSAGES.notFound);
      const note = body.note?.trim() || null;
      if (body.result === "failed" && !note) throw new AppError(422, MESSAGES.noteRequired);

      await repo.updateScenario(caller.orgId, sid, scid, {
        result: body.result,
        clientNote: note,
        testedByName: caller.userName,
        testedAt: now(),
      });
      const moved =
        session.status === "scheduled"
          ? ((await repo.moveSession(caller.orgId, sid, ["scheduled"], "in_review")) ?? session)
          : session;
      if (body.result === "failed") {
        const milestone = await milestonesRepo.findInProject(
          caller.orgId,
          projectId,
          session.milestoneId
        );
        await activity.record(caller, {
          projectId,
          milestoneId: session.milestoneId,
          type: "uat_scenario_failed",
          payload: {
            session_id: sid,
            scenario_id: scid,
            title: scenario.title,
            milestone_title: milestone?.title ?? null,
            note,
          },
        });
      }
      return sessionView(caller, moved);
    },

    /** The `.ics` for a session: any viewer of the project may download it. */
    async calendar(
      caller: Caller,
      projectId: string,
      sid: string
    ): Promise<{ filename: string; body: string }> {
      const { project, session } = await mustFindSession(caller, projectId, sid);
      const milestone = await milestonesRepo.findInProject(
        caller.orgId,
        projectId,
        session.milestoneId
      );
      const staging = session.stagingUrl ?? project.stagingUrl;
      const description = [
        staging && `Lingkungan uji: ${staging}`,
        session.notes && `Catatan: ${session.notes}`,
        opts.appUrl && `Project: ${opts.appUrl.replace(/\/$/, "")}/projects/${project.id}`,
      ]
        .filter(Boolean)
        .join("\n");
      return {
        filename: `uat-${project.code}-ronde-${session.round}.ics`.replace(/[^\w.-]/g, "_"),
        body: buildIcs({
          uid: `uat-${session.id}@project-tracker`,
          startsAt: session.startsAt,
          durationMinutes: session.durationMinutes,
          summary: `UAT ${milestone?.title ?? ""} – ${project.name}`,
          location: session.meetingUrl,
          description,
          stamp: session.updatedAt,
        }),
      };
    },

    /**
     * Reminders computed on read: open sessions starting within 24 hours, for project members
     * and managers. Other org-wide roles (team, marketing) get none.
     */
    async upcoming(caller: Caller): Promise<UatUpcoming[]> {
      if (!caller.canManage && caller.scope !== "member") return [];
      const at = now();
      const rows = await repo.upcoming(caller, at, new Date(at.getTime() + DAY_MS));
      return rows.map(({ session: s, projectName, projectStagingUrl, milestoneTitle }) => {
        const minutes = Math.max(0, Math.ceil((s.startsAt.getTime() - at.getTime()) / MINUTE_MS));
        const soon = minutes * MINUTE_MS <= HOUR_MS;
        return {
          session_id: s.id,
          project_id: s.projectId,
          project_name: projectName,
          milestone_id: s.milestoneId,
          milestone_title: milestoneTitle,
          round: s.round,
          starts_at: iso(s.startsAt),
          meeting_url: s.meetingUrl,
          staging_url: s.stagingUrl ?? projectStagingUrl,
          starts_in_minutes: minutes,
          soon,
          label: soon ? "Mulai 1 jam lagi" : "Mulai dalam 24 jam",
          href: `/projects/${s.projectId}?tab=milestone&modal=approval&target=${s.milestoneId}`,
        };
      });
    },
  };
}

export type UatService = ReturnType<typeof createUatService>;
