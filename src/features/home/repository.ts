import { and, asc, count, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  activities,
  type MilestoneRow,
  milestones,
  type ProjectNoteRow,
  type ProjectRow,
  progressSnapshots,
  projectNotes,
  projects,
  tasks,
  type UatSessionRow,
  uatSessions,
} from "../../db/schema/index.js";
import { type ScopeCaller, visibleProjects } from "../projects/scope.js";

export type AwaitingRow = {
  milestone: MilestoneRow;
  projectName: string;
  submittedAt: Date;
  submittedBy: string;
  /** The open UAT session of the milestone, if it has one. */
  uat: UatSessionRow | null;
};

/** Queries for the home page; every one filters by `org_id`. */
export function createHomeRepository(db: Db) {
  return {
    /** Non-archived projects: active statuses first, then most recently updated. */
    async projects(caller: ScopeCaller): Promise<ProjectRow[]> {
      return db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.orgId, caller.orgId),
            isNull(projects.archivedAt),
            visibleProjects(caller, projects.id)
          )
        )
        .orderBy(
          sql`case when ${projects.status} in ('in_progress', 'planning', 'on_hold') then 0 else 1 end`,
          desc(projects.updatedAt),
          desc(projects.id)
        );
    },

    async taskCounts(caller: ScopeCaller, includeInternal: boolean) {
      const rows = await db
        .select({
          projectId: tasks.projectId,
          total: count(),
          done: sql<number>`count(*) filter (where ${tasks.status} = 'done')`.mapWith(Number),
        })
        .from(tasks)
        .where(
          and(
            eq(tasks.orgId, caller.orgId),
            visibleProjects(caller, tasks.projectId),
            includeInternal ? undefined : eq(tasks.isInternal, false)
          )
        )
        .groupBy(tasks.projectId);
      return new Map(rows.map((r) => [r.projectId, r]));
    },

    async snapshotsSince(caller: ScopeCaller, since: string, includeInternal: boolean) {
      const rows = await db
        .select({
          projectId: progressSnapshots.projectId,
          day: progressSnapshots.day,
          client: progressSnapshots.progressClient,
          internal: progressSnapshots.progressInternal,
        })
        .from(progressSnapshots)
        .where(
          and(
            eq(progressSnapshots.orgId, caller.orgId),
            visibleProjects(caller, progressSnapshots.projectId),
            gte(progressSnapshots.day, since)
          )
        )
        .orderBy(progressSnapshots.day);
      return rows.map((r) => ({
        projectId: r.projectId,
        day: r.day,
        progress: includeInternal ? r.internal : r.client,
      }));
    },

    async latestNotes(caller: ScopeCaller): Promise<Map<string, ProjectNoteRow>> {
      const rows = await db
        .selectDistinctOn([projectNotes.projectId])
        .from(projectNotes)
        .where(
          and(eq(projectNotes.orgId, caller.orgId), visibleProjects(caller, projectNotes.projectId))
        )
        .orderBy(projectNotes.projectId, desc(projectNotes.createdAt), desc(projectNotes.id));
      return new Map(rows.map((r) => [r.projectId, r]));
    },

    /** First milestone by position that is not approved, per project. */
    async nextMilestones(caller: ScopeCaller): Promise<Map<string, MilestoneRow>> {
      const rows = await db
        .selectDistinctOn([milestones.projectId])
        .from(milestones)
        .where(
          and(
            eq(milestones.orgId, caller.orgId),
            visibleProjects(caller, milestones.projectId),
            ne(milestones.status, "approved")
          )
        )
        .orderBy(milestones.projectId, asc(milestones.position));
      return new Map(rows.map((r) => [r.projectId, r]));
    },

    /** Milestones awaiting approval with their latest submission, oldest submission first. */
    async awaiting(caller: ScopeCaller): Promise<AwaitingRow[]> {
      const rows = await db
        .select({ milestone: milestones, projectName: projects.name })
        .from(milestones)
        .innerJoin(projects, eq(projects.id, milestones.projectId))
        .where(
          and(
            eq(milestones.orgId, caller.orgId),
            eq(milestones.status, "awaiting_approval"),
            isNull(projects.archivedAt),
            visibleProjects(caller, milestones.projectId)
          )
        );
      if (rows.length === 0) return [];
      const subs = await db
        .selectDistinctOn([activities.milestoneId], {
          milestoneId: activities.milestoneId,
          at: activities.createdAt,
          by: activities.actorName,
        })
        .from(activities)
        .where(
          and(
            eq(activities.orgId, caller.orgId),
            eq(activities.type, "milestone_submitted"),
            inArray(
              activities.milestoneId,
              rows.map((r) => r.milestone.id)
            )
          )
        )
        .orderBy(activities.milestoneId, desc(activities.createdAt));
      const byMilestone = new Map(subs.map((s) => [s.milestoneId, s]));
      const sessions = await db
        .select()
        .from(uatSessions)
        .where(
          and(
            eq(uatSessions.orgId, caller.orgId),
            inArray(
              uatSessions.milestoneId,
              rows.map((r) => r.milestone.id)
            ),
            inArray(uatSessions.status, ["scheduled", "in_review"])
          )
        );
      const uatBy = new Map(sessions.map((s) => [s.milestoneId, s]));
      return rows
        .map((r) => {
          const sub = byMilestone.get(r.milestone.id);
          return {
            milestone: r.milestone,
            projectName: r.projectName,
            submittedAt: sub?.at ?? r.milestone.updatedAt,
            submittedBy: sub?.by ?? "",
            uat: uatBy.get(r.milestone.id) ?? null,
          };
        })
        .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime());
    },

    /** Caller-visible activity counts per type since `since`, across the org. */
    async activityCounts(caller: ScopeCaller, since: Date, includeInternal: boolean) {
      const rows = await db
        .select({ type: activities.type, n: count() })
        .from(activities)
        .innerJoin(projects, eq(projects.id, activities.projectId))
        .where(
          and(
            eq(activities.orgId, caller.orgId),
            isNull(projects.archivedAt),
            visibleProjects(caller, activities.projectId),
            gte(activities.createdAt, since),
            includeInternal ? undefined : eq(activities.isInternal, false)
          )
        )
        .groupBy(activities.type);
      return new Map(rows.map((r) => [r.type, r.n]));
    },
  };
}

export type HomeRepository = ReturnType<typeof createHomeRepository>;
