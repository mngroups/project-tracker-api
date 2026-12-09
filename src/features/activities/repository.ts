import { and, count, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";
import type { Db } from "../../db/client.js";
import { type ActivityRow, activities, projects, projectViews } from "../../db/schema/index.js";
import { type ScopeCaller, visibleProjects } from "../projects/scope.js";

const noteActivity = (orgId: string, projectId: string, noteId: string) =>
  and(
    eq(activities.orgId, orgId),
    eq(activities.projectId, projectId),
    eq(activities.type, "note_posted"),
    sql`${activities.payload}->>'note_id' = ${noteId}`
  );

/**
 * THE unseen predicate (shared by counts and notifications): a project the viewer has visited
 * (a `project_views` row exists), activity newer than that, not by the viewer, in a live project,
 * and internal rows only when the viewer may see them. No row means a first visit: 0.
 */
function unseenBase<T extends PgSelect>(q: T, caller: ScopeCaller, includeInternal: boolean) {
  const { orgId, userId } = caller;
  return q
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
        visibleProjects(caller, activities.projectId),
        gt(activities.createdAt, projectViews.lastSeenAt),
        ne(activities.actorId, userId),
        includeInternal ? undefined : eq(activities.isInternal, false)
      )
    );
}

export type UnseenRow = {
  id: string;
  type: ActivityRow["type"];
  actorName: string;
  actorRole: string;
  createdAt: Date;
  projectId: string;
  projectName: string;
  milestoneId: string | null;
  payload: ActivityRow["payload"];
};

export function createActivitiesRepository(db: Db) {
  return {
    async insert(values: typeof activities.$inferInsert): Promise<{ id: string }> {
      const [row] = await db.insert(activities).values(values).returning({ id: activities.id });
      if (!row) throw new Error("activity insert returned no row");
      return row;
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

    async markAllSeen(caller: ScopeCaller): Promise<void> {
      const { orgId, userId } = caller;
      const rows = await db
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.orgId, orgId),
            isNull(projects.archivedAt),
            visibleProjects(caller, projects.id)
          )
        );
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

    /** Unseen rows (newest first, capped) plus the full count from the same predicate. */
    async unseenItems(
      caller: ScopeCaller,
      includeInternal: boolean,
      limit: number
    ): Promise<{ rows: UnseenRow[]; total: number }> {
      const rows = await unseenBase(
        db
          .select({
            id: activities.id,
            type: activities.type,
            actorName: activities.actorName,
            actorRole: activities.actorRole,
            createdAt: activities.createdAt,
            projectId: activities.projectId,
            projectName: projects.name,
            milestoneId: activities.milestoneId,
            payload: activities.payload,
          })
          .from(activities)
          .$dynamic(),
        caller,
        includeInternal
      )
        .orderBy(desc(activities.createdAt), desc(activities.id))
        .limit(limit);
      const counts = await this.unseenCounts(caller, includeInternal);
      return { rows, total: counts.reduce((n, c) => n + c.count, 0) };
    },

    /** Per-project counts of the unseen predicate (see `unseenBase`). */
    async unseenCounts(
      caller: ScopeCaller,
      includeInternal: boolean
    ): Promise<{ projectId: string; count: number }[]> {
      const rows = await unseenBase(
        db.select({ projectId: activities.projectId, n: count() }).from(activities).$dynamic(),
        caller,
        includeInternal
      ).groupBy(activities.projectId);
      return rows.map((r) => ({ projectId: r.projectId, count: r.n }));
    },
  };
}

export type ActivitiesRepository = ReturnType<typeof createActivitiesRepository>;
