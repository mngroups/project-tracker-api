import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { activities, progressSnapshots, tasks } from "../../db/schema/index.js";

export type SnapshotPoint = { day: string; progress: number };

export function createInsightsRepository(db: Db) {
  return {
    /** Live done/total tasks; internal tasks only when `includeInternal`. */
    async taskCounts(orgId: string, projectId: string, includeInternal: boolean) {
      const [row] = await db
        .select({
          total: count(),
          done: sql<number>`count(*) filter (where ${tasks.status} = 'done')`.mapWith(Number),
        })
        .from(tasks)
        .where(
          and(
            eq(tasks.orgId, orgId),
            eq(tasks.projectId, projectId),
            includeInternal ? undefined : eq(tasks.isInternal, false)
          )
        );
      return row as NonNullable<typeof row>;
    },

    /** Snapshots from `since` (inclusive), oldest first, as the caller's progress. */
    async snapshotsSince(
      orgId: string,
      projectId: string,
      since: string,
      includeInternal: boolean
    ): Promise<SnapshotPoint[]> {
      const rows = await db
        .select({
          day: progressSnapshots.day,
          client: progressSnapshots.progressClient,
          internal: progressSnapshots.progressInternal,
        })
        .from(progressSnapshots)
        .where(
          and(
            eq(progressSnapshots.orgId, orgId),
            eq(progressSnapshots.projectId, projectId),
            gte(progressSnapshots.day, since)
          )
        )
        .orderBy(progressSnapshots.day);
      return rows.map((r) => ({ day: r.day, progress: includeInternal ? r.internal : r.client }));
    },

    /** Snapshot progress on exactly the given days (any order). */
    async snapshotsOn(
      orgId: string,
      projectId: string,
      days: string[],
      includeInternal: boolean
    ): Promise<SnapshotPoint[]> {
      const rows = await db
        .select({
          day: progressSnapshots.day,
          client: progressSnapshots.progressClient,
          internal: progressSnapshots.progressInternal,
        })
        .from(progressSnapshots)
        .where(
          and(
            eq(progressSnapshots.orgId, orgId),
            eq(progressSnapshots.projectId, projectId),
            inArray(progressSnapshots.day, days)
          )
        )
        .orderBy(progressSnapshots.day);
      return rows.map((r) => ({ day: r.day, progress: includeInternal ? r.internal : r.client }));
    },

    /** Caller-visible activity counts per type since `since`. */
    async activityCounts(
      orgId: string,
      projectId: string,
      since: Date,
      includeInternal: boolean
    ): Promise<Map<string, number>> {
      const rows = await db
        .select({ type: activities.type, n: count() })
        .from(activities)
        .where(
          and(
            eq(activities.orgId, orgId),
            eq(activities.projectId, projectId),
            gte(activities.createdAt, since),
            includeInternal ? undefined : eq(activities.isInternal, false)
          )
        )
        .groupBy(activities.type);
      return new Map(rows.map((r) => [r.type, r.n]));
    },
  };
}

export type InsightsRepository = ReturnType<typeof createInsightsRepository>;
