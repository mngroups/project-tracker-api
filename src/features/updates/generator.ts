import { and, eq, gte, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  activities,
  progressSnapshots,
  projects,
  tasks,
  weeklyUpdates,
} from "../../db/schema/index.js";
import type { ActivityType } from "../activities/recorder.js";
import { addDays, type Forecast, forecast } from "../insights/forecast.js";
import { progressOf } from "../projects/progress.js";

export type WeeklySummary = {
  tasks_done: number;
  files_added: number;
  milestones: { title: string; type: ActivityType }[];
  progress: number;
  progress_delta: number | null;
  forecast: Forecast | null;
  empty: boolean;
};

const MILESTONE_TYPES: ActivityType[] = [
  "milestone_started",
  "milestone_submitted",
  "milestone_approved",
  "milestone_changes_requested",
];

/** Start instant of a UTC day. */
export const dayStart = (day: string) => new Date(`${day}T00:00:00Z`);

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Monday of the week before the one containing `today` (what the weekly cron covers). */
export function previousMonday(today: string): string {
  return addDays(today, -((weekday(today) + 6) % 7) - 7);
}

/**
 * Upserts one `weekly_updates` row per open, non-archived project for the Monday
 * `weekStart`, covering `weekStart`..`weekStart + 6` (UTC). Idempotent per (project, week).
 */
export async function generateWeeklyUpdates(db: Db, weekStart: string): Promise<number> {
  const weekEnd = addDays(weekStart, 6);
  const from = dayStart(weekStart);
  const to = dayStart(addDays(weekStart, 7));

  const open = await db
    .select()
    .from(projects)
    .where(
      and(
        isNull(projects.archivedAt),
        eq(projects.kind, "client"),
        notInArray(projects.status, ["completed", "cancelled"])
      )
    );
  if (open.length === 0) return 0;
  const ids = open.map((p) => p.id);

  const [acts, snaps, taskRows] = await Promise.all([
    db
      .select()
      .from(activities)
      .where(
        and(
          inArray(activities.projectId, ids),
          gte(activities.createdAt, from),
          lt(activities.createdAt, to)
        )
      )
      .orderBy(activities.createdAt, activities.id),
    db
      .select()
      .from(progressSnapshots)
      .where(
        and(
          inArray(progressSnapshots.projectId, ids),
          gte(progressSnapshots.day, addDays(weekEnd, -14)),
          lt(progressSnapshots.day, addDays(weekEnd, 1))
        )
      ),
    db
      .select({ projectId: tasks.projectId, status: tasks.status, isInternal: tasks.isInternal })
      .from(tasks)
      .where(inArray(tasks.projectId, ids)),
  ]);

  const rows = open.map((p) => {
    const mine = acts.filter((a) => a.projectId === p.id);
    const points = snaps.filter((s) => s.projectId === p.id);
    const live = taskRows.filter((t) => t.projectId === p.id);

    const build = (internal: boolean): WeeklySummary => {
      const visible = mine.filter((a) => internal || !a.isInternal);
      const count = (type: ActivityType) => visible.filter((a) => a.type === type).length;
      const milestones = visible
        .filter((a) => MILESTONE_TYPES.includes(a.type))
        .map((a) => ({
          title: String((a.payload as { title?: unknown }).title ?? ""),
          type: a.type,
        }));
      const series = points
        .map((s) => ({
          day: s.day,
          // Progress is the client's number in both summaries.
          progress: s.progressClient,
        }))
        .sort((a, b) => a.day.localeCompare(b.day));
      const last = series.at(-1);
      const counted = live.filter((t) => !t.isInternal);
      const progress =
        last?.progress ??
        progressOf(counted.filter((t) => t.status === "done").length, counted.length);
      const before = series.find((s) => s.day === addDays(weekEnd, -7));
      const tasksDone = Math.max(0, count("task_completed") - count("task_reopened"));
      const filesAdded = count("file_uploaded");
      return {
        tasks_done: tasksDone,
        files_added: filesAdded,
        milestones,
        progress,
        progress_delta: before ? progress - before.progress : null,
        forecast: forecast(series, p.targetDate, p.status),
        empty: tasksDone === 0 && filesAdded === 0 && milestones.length === 0,
      };
    };

    return {
      orgId: p.orgId,
      projectId: p.id,
      weekStart,
      summaryClient: build(false),
      summaryInternal: build(true),
    };
  });

  await db
    .insert(weeklyUpdates)
    .values(rows)
    .onConflictDoUpdate({
      target: [weeklyUpdates.projectId, weeklyUpdates.weekStart],
      set: {
        summaryClient: sql`excluded.summary_client`,
        summaryInternal: sql`excluded.summary_internal`,
      },
    });
  return rows.length;
}
