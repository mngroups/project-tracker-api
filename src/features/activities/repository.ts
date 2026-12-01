import { and, count, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { type ActivityRow, activities, projects, projectViews } from "../../db/schema/index.js";

const noteActivity = (orgId: string, projectId: string, noteId: string) =>
  and(
    eq(activities.orgId, orgId),
    eq(activities.projectId, projectId),
    eq(activities.type, "note_posted"),
    sql`${activities.payload}->>'note_id' = ${noteId}`
  );

export function createActivitiesRepository(db: Db) {
  return {
    async insert(values: typeof activities.$inferInsert): Promise<void> {
      await db.insert(activities).values(values);
    },

    /** Keeps a note's activity excerpt in step with the edited note. */
    async updateNoteExcerpt(
      orgId: string,
      projectId: string,
      noteId: string,
      excerpt: string
    ): Promise<void> {
      await db
        .update(activities)
        .set({
          payload: sql`jsonb_set(${activities.payload}, '{excerpt}', ${JSON.stringify(excerpt)}::jsonb)`,
        })
        .where(noteActivity(orgId, projectId, noteId));
    },

    /** Removes the activity of a deleted note. */
    async deleteForNote(orgId: string, projectId: string, noteId: string): Promise<void> {
      await db.delete(activities).where(noteActivity(orgId, projectId, noteId));
    },

    /** Newest first. Internal rows are excluded unless `includeInternal`. */
    async listForProject(
      orgId: string,
      projectId: string,
      includeInternal: boolean,
      limit: number,
      offset: number
    ): Promise<{ rows: ActivityRow[]; total: number }> {
      const where = and(
        eq(activities.orgId, orgId),
        eq(activities.projectId, projectId),
        includeInternal ? undefined : eq(activities.isInternal, false)
      );
      const rows = await db
        .select()
        .from(activities)
        .where(where)
        .orderBy(desc(activities.createdAt), desc(activities.id))
        .limit(limit)
        .offset(offset);
      const [t] = await db.select({ n: count() }).from(activities).where(where);
      return { rows, total: t?.n ?? 0 };
    },

    async lastSeen(orgId: string, userId: string, projectId: string): Promise<Date | null> {
      const [row] = await db
        .select({ at: projectViews.lastSeenAt })
        .from(projectViews)
        .where(
          and(
            eq(projectViews.orgId, orgId),
            eq(projectViews.userId, userId),
            eq(projectViews.projectId, projectId)
          )
        );
      return row?.at ?? null;
    },

    async markSeen(orgId: string, userId: string, projectId: string): Promise<void> {
      await db
        .insert(projectViews)
        .values({ orgId, userId, projectId, lastSeenAt: new Date() })
        .onConflictDoUpdate({
          target: [projectViews.userId, projectViews.projectId],
          set: { lastSeenAt: new Date() },
        });
    },

    async markAllSeen(orgId: string, userId: string): Promise<void> {
      const rows = await db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.orgId, orgId), isNull(projects.archivedAt)));
      if (rows.length === 0) return;
      const now = new Date();
      await db
        .insert(projectViews)
        .values(rows.map((p) => ({ orgId, userId, projectId: p.id, lastSeenAt: now })))
        .onConflictDoUpdate({
          target: [projectViews.userId, projectViews.projectId],
          set: { lastSeenAt: sql`excluded.last_seen_at` },
        });
    },

    /**
     * THE unseen predicate (shared with notifications): a project the viewer has visited
     * (a `project_views` row exists), activity newer than that, not by the viewer, and
     * internal rows only when the viewer may see them. No row means a first visit: 0.
     */
    async unseenCounts(
      orgId: string,
      userId: string,
      includeInternal: boolean
    ): Promise<{ projectId: string; count: number }[]> {
      const rows = await db
        .select({ projectId: activities.projectId, n: count() })
        .from(activities)
        .innerJoin(
          projectViews,
          and(
            eq(projectViews.projectId, activities.projectId),
            eq(projectViews.userId, userId),
            eq(projectViews.orgId, orgId)
          )
        )
        .innerJoin(projects, eq(projects.id, activities.projectId))
        .where(
          and(
            eq(activities.orgId, orgId),
            isNull(projects.archivedAt),
            gt(activities.createdAt, projectViews.lastSeenAt),
            ne(activities.actorId, userId),
            includeInternal ? undefined : eq(activities.isInternal, false)
          )
        )
        .groupBy(activities.projectId);
      return rows.map((r) => ({ projectId: r.projectId, count: r.n }));
    },
  };
}

export type ActivitiesRepository = ReturnType<typeof createActivitiesRepository>;
