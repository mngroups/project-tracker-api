import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type ProjectNoteRow,
  projectNotes,
  type WeeklyUpdateRow,
  weeklyUpdates,
} from "../../db/schema/index.js";

export function createUpdatesRepository(db: Db) {
  return {
    /** The newest weekly update of each given project (at most one per project). */
    async latestFor(orgId: string, projectIds: string[]): Promise<Map<string, WeeklyUpdateRow>> {
      if (projectIds.length === 0) return new Map();
      const rows = await db
        .selectDistinctOn([weeklyUpdates.projectId])
        .from(weeklyUpdates)
        .where(and(eq(weeklyUpdates.orgId, orgId), inArray(weeklyUpdates.projectId, projectIds)))
        .orderBy(weeklyUpdates.projectId, desc(weeklyUpdates.weekStart));
      return new Map(rows.map((r) => [r.projectId, r]));
    },

    /** Notes of the given projects created in `[from, to)`, newest first. */
    async notesBetween(
      orgId: string,
      projectIds: string[],
      from: Date,
      to: Date
    ): Promise<ProjectNoteRow[]> {
      if (projectIds.length === 0) return [];
      return db
        .select()
        .from(projectNotes)
        .where(
          and(
            eq(projectNotes.orgId, orgId),
            inArray(projectNotes.projectId, projectIds),
            gte(projectNotes.createdAt, from),
            lt(projectNotes.createdAt, to)
          )
        )
        .orderBy(desc(projectNotes.createdAt), desc(projectNotes.id));
    },
  };
}

export type UpdatesRepository = ReturnType<typeof createUpdatesRepository>;
