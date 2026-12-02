import type { Caller } from "../../auth-context.js";
import type { ActivitiesRepository } from "../activities/repository.js";
import { addDays, forecast } from "../insights/forecast.js";
import { witaToday } from "../insights/snapshots.js";
import { toNoteItem } from "../notes/item.js";
import { progressOf } from "../projects/progress.js";
import type { UpdatesService } from "../updates/service.js";
import type { HomeRepository } from "./repository.js";
import type { Home } from "./schema.js";

const WEEK_MS = 7 * 86_400_000;
const CLOSED = new Set(["completed", "cancelled"]);

/** Business logic: no Fastify, no SQL. `canApprove` gates the `awaiting` list. */
export function createHomeService(
  repo: HomeRepository,
  activities: ActivitiesRepository,
  updates: UpdatesService,
  now: () => Date = () => new Date()
) {
  return {
    async home(caller: Caller, canApprove: boolean): Promise<Home> {
      const internal = caller.canSeeInternal;
      const at = now();
      const today = witaToday(at);
      const weekAgo = addDays(today, -7);

      const [list, counts, snaps, notes, nexts, unseen, awaiting, acts] = await Promise.all([
        repo.projects(caller.orgId),
        // Progress is the client's number for everyone (internal tasks never count).
        repo.taskCounts(caller.orgId, false),
        repo.snapshotsSince(caller.orgId, addDays(today, -14), false),
        repo.latestNotes(caller.orgId),
        repo.nextMilestones(caller.orgId),
        activities.unseenCounts(caller.orgId, caller.userId, internal),
        canApprove ? repo.awaiting(caller.orgId) : Promise.resolve([]),
        repo.activityCounts(caller.orgId, new Date(at.getTime() - WEEK_MS), internal),
      ]);
      const unseenBy = new Map(unseen.map((u) => [u.projectId, u.count]));
      const latestUpdates = await updates.latestMap(
        caller,
        list.map((p) => p.id)
      );

      let onTarget = 0;
      let late = 0;
      let active = 0;
      let forecastable = 0;
      const items = list.map((p) => {
        const c = counts.get(p.id);
        const progress = progressOf(c?.done ?? 0, c?.total ?? 0);
        const points = snaps.filter((s) => s.projectId === p.id);
        const before = points.find((s) => s.day === weekAgo);
        if (!CLOSED.has(p.status)) {
          active += 1;
          const f = forecast(points, p.targetDate, p.status);
          if (f?.kind === "on_target") onTarget += 1;
          if (f?.kind === "late") late += 1;
          if (f && f.kind !== "insufficient") forecastable += 1;
        }
        const note = notes.get(p.id);
        const next = nexts.get(p.id);
        return {
          id: p.id,
          code: p.code,
          name: p.name,
          status: p.status,
          health: p.health,
          pm_name: p.pmName,
          progress,
          progress_delta: before ? progress - before.progress : null,
          unseen_count: unseenBy.get(p.id) ?? 0,
          next_milestone: next ? { title: next.title, due_date: next.dueDate } : null,
          latest_note: note ? toNoteItem(caller, note) : null,
          latest_update: latestUpdates.get(p.id) ?? null,
        };
      });

      const get = (type: string) => acts.get(type as never) ?? 0;
      return {
        awaiting: awaiting.map((a) => ({
          project_id: a.milestone.projectId,
          project_name: a.projectName,
          milestone_id: a.milestone.id,
          milestone_title: a.milestone.title,
          due_date: a.milestone.dueDate,
          submitted_at: a.submittedAt.toISOString(),
          submitted_by_name: a.submittedBy,
        })),
        projects: items,
        insights: {
          tasks_done_week: Math.max(0, get("task_completed") - get("task_reopened")),
          files_added_week: get("file_uploaded"),
          on_target: onTarget,
          late,
          active,
          forecastable,
        },
      };
    },
  };
}

export type HomeService = ReturnType<typeof createHomeService>;
