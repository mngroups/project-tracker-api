import { eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { progressSnapshots, projects, tasks } from "../../db/schema/index.js";
import { progressOf } from "../projects/progress.js";

/** Today's `YYYY-MM-DD` in WITA (Asia/Makassar, UTC+8, no DST). */
export function witaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Makassar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

const num = (e: ReturnType<typeof sql>) => e.mapWith(Number);

/**
 * Upserts one snapshot per non-archived project for `day`: client values count only
 * non-internal tasks, internal values all tasks. Idempotent per (project, day), so a
 * cron retry rewrites the same rows.
 */
export async function takeDailySnapshots(db: Db, day: string): Promise<number> {
  const rows = await db
    .select({
      orgId: projects.orgId,
      projectId: projects.id,
      totalAll: num(sql`count(${tasks.id})`),
      doneAll: num(sql`count(${tasks.id}) filter (where ${tasks.status} = 'done')`),
      totalClient: num(sql`count(${tasks.id}) filter (where not ${tasks.isInternal})`),
      doneClient: num(
        sql`count(${tasks.id}) filter (where not ${tasks.isInternal} and ${tasks.status} = 'done')`
      ),
    })
    .from(projects)
    .leftJoin(tasks, eq(tasks.projectId, projects.id))
    .where(isNull(projects.archivedAt))
    .groupBy(projects.id, projects.orgId);
  if (rows.length === 0) return 0;

  await db
    .insert(progressSnapshots)
    .values(
      rows.map((r) => ({
        orgId: r.orgId,
        projectId: r.projectId,
        day,
        progressClient: progressOf(r.doneClient, r.totalClient),
        progressInternal: progressOf(r.doneAll, r.totalAll),
        tasksDoneClient: r.doneClient,
        tasksDoneInternal: r.doneAll,
      }))
    )
    .onConflictDoUpdate({
      target: [progressSnapshots.projectId, progressSnapshots.day],
      set: {
        progressClient: sql`excluded.progress_client`,
        progressInternal: sql`excluded.progress_internal`,
        tasksDoneClient: sql`excluded.tasks_done_client`,
        tasksDoneInternal: sql`excluded.tasks_done_internal`,
      },
    });
  return rows.length;
}
