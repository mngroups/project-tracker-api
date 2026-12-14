import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import { progressOf } from "../projects/progress.js";
import type { ProjectsRepository } from "../projects/repository.js";
import { MESSAGES } from "../projects/service.js";
import { addDays, forecast } from "./forecast.js";
import type { InsightsRepository } from "./repository.js";
import type { Insights } from "./schema.js";
import { utcToday } from "./snapshots.js";

const WEEK_MS = 7 * 86_400_000;
const MILESTONE_TYPES = [
  "milestone_started",
  "milestone_submitted",
  "milestone_approved",
  "milestone_changes_requested",
  "milestone_completed",
  "milestone_reopened",
];

/** Weekday of a `YYYY-MM-DD` (0 = Sunday). */
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Business logic: no Fastify, no SQL. `now` is injectable for tests. */
export function createInsightsService(
  repo: InsightsRepository,
  projects: ProjectsRepository,
  now: () => Date = () => new Date()
) {
  return {
    async insights(caller: Caller, projectId: string): Promise<Insights> {
      const project = await projects.findProject(caller, projectId);
      if (!project) throw new AppError(404, MESSAGES.notFound);
      const internal = caller.canSeeInternal;
      const at = now();
      const today = utcToday(at);

      // Progress is the client's number for everyone (internal tasks never count).
      const counts = await repo.taskCounts(caller.orgId, projectId, false);
      const progress = progressOf(counts.done, counts.total);

      const weekAgo = addDays(today, -7);
      const lastMonday = addDays(today, -((weekday(today) + 6) % 7));
      const mondays = Array.from({ length: 8 }, (_, i) => addDays(lastMonday, -7 * (7 - i)));
      const [recent, mondayPoints, acts] = await Promise.all([
        repo.snapshotsSince(caller.orgId, projectId, addDays(today, -14), false),
        repo.snapshotsOn(caller.orgId, projectId, mondays, false),
        repo.activityCounts(caller.orgId, projectId, new Date(at.getTime() - WEEK_MS), internal),
      ]);

      const before = recent.find((p) => p.day === weekAgo);
      const get = (type: string) => acts.get(type) ?? 0;
      return {
        progress,
        progress_delta: before ? progress - before.progress : null,
        weekly_progress: mondayPoints.map((p) => p.progress),
        week: {
          tasks_done: Math.max(0, get("task_completed") - get("task_reopened")),
          files_added: get("file_uploaded"),
          milestones_moved: MILESTONE_TYPES.reduce((sum, t) => sum + get(t), 0),
        },
        forecast: forecast(recent, project.targetDate, project.status),
      };
    },
  };
}

export type InsightsService = ReturnType<typeof createInsightsService>;
