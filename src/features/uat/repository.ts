import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  milestones,
  projects,
  UAT_OPEN_STATUSES,
  type UatScenarioRow,
  type UatSessionRow,
  type UatStatus,
  uatScenarios,
  uatSessions,
} from "../../db/schema/index.js";
import { type ScopeCaller, visibleProjects } from "../projects/scope.js";

export type ScenarioInsert = {
  title: string;
  steps: string;
  taskId: string | null;
};

export type UpcomingRow = {
  session: UatSessionRow;
  projectName: string;
  projectStagingUrl: string | null;
  milestoneTitle: string;
};

const open = inArray(uatSessions.status, [...UAT_OPEN_STATUSES]);

/** Queries only. Every query filters by `org_id`; project scoping happens in the service. */
export function createUatRepository(db: Db) {
  const inSession = (orgId: string, sessionId: string) =>
    and(eq(uatScenarios.orgId, orgId), eq(uatScenarios.sessionId, sessionId));

  return {
    async findSession(orgId: string, projectId: string, id: string): Promise<UatSessionRow | null> {
      const [row] = await db
        .select()
        .from(uatSessions)
        .where(
          and(
            eq(uatSessions.orgId, orgId),
            eq(uatSessions.projectId, projectId),
            eq(uatSessions.id, id)
          )
        )
        .limit(1);
      return row ?? null;
    },

    async openOf(orgId: string, milestoneId: string): Promise<UatSessionRow | null> {
      const [row] = await db
        .select()
        .from(uatSessions)
        .where(and(eq(uatSessions.orgId, orgId), eq(uatSessions.milestoneId, milestoneId), open))
        .limit(1);
      return row ?? null;
    },

    /**
     * Locks the session row for the rest of the transaction, and only while it is still open:
     * `null` when it was decided or cancelled meanwhile. Call before reading or writing its scenarios.
     */
    async lockOpen(orgId: string, id: string): Promise<UatSessionRow | null> {
      const [row] = await db
        .update(uatSessions)
        .set({ updatedAt: new Date() })
        .where(and(eq(uatSessions.orgId, orgId), eq(uatSessions.id, id), open))
        .returning();
      return row ?? null;
    },

    /** Newest round first. */
    sessionsOf(orgId: string, milestoneId: string): Promise<UatSessionRow[]> {
      return db
        .select()
        .from(uatSessions)
        .where(and(eq(uatSessions.orgId, orgId), eq(uatSessions.milestoneId, milestoneId)))
        .orderBy(desc(uatSessions.round));
    },

    /** `round = max + 1` within the milestone. */
    async insertSession(
      values: Omit<typeof uatSessions.$inferInsert, "round" | "status">
    ): Promise<UatSessionRow> {
      const [row] = await db
        .insert(uatSessions)
        .values({
          ...values,
          round: sql`(select coalesce(max(round), 0) + 1 from uat_sessions where milestone_id = ${values.milestoneId})`,
        })
        .returning();
      return row as UatSessionRow;
    },

    async updateSession(
      orgId: string,
      id: string,
      values: Partial<typeof uatSessions.$inferInsert>
    ): Promise<UatSessionRow | null> {
      const [row] = await db
        .update(uatSessions)
        .set(values)
        .where(and(eq(uatSessions.orgId, orgId), eq(uatSessions.id, id)))
        .returning();
      return row ?? null;
    },

    /** Compare-and-set on the status. */
    async moveSession(
      orgId: string,
      id: string,
      from: readonly UatStatus[],
      to: UatStatus
    ): Promise<UatSessionRow | null> {
      const [row] = await db
        .update(uatSessions)
        .set({ status: to })
        .where(
          and(
            eq(uatSessions.orgId, orgId),
            eq(uatSessions.id, id),
            inArray(uatSessions.status, [...from])
          )
        )
        .returning();
      return row ?? null;
    },

    scenariosOf(orgId: string, sessionId: string): Promise<UatScenarioRow[]> {
      return db
        .select()
        .from(uatScenarios)
        .where(inSession(orgId, sessionId))
        .orderBy(asc(uatScenarios.position), asc(uatScenarios.id));
    },

    async findScenario(
      orgId: string,
      sessionId: string,
      id: string
    ): Promise<UatScenarioRow | null> {
      const [row] = await db
        .select()
        .from(uatScenarios)
        .where(and(inSession(orgId, sessionId), eq(uatScenarios.id, id)))
        .limit(1);
      return row ?? null;
    },

    /** Scenario tallies for several sessions at once. */
    async tallies(orgId: string, sessionIds: string[]) {
      if (sessionIds.length === 0)
        return new Map<string, { total: number; passed: number; failed: number }>();
      const rows = await db
        .select({
          sessionId: uatScenarios.sessionId,
          total: sql<number>`count(*)`.mapWith(Number),
          passed: sql<number>`count(*) filter (where ${uatScenarios.result} = 'passed')`.mapWith(
            Number
          ),
          failed: sql<number>`count(*) filter (where ${uatScenarios.result} = 'failed')`.mapWith(
            Number
          ),
        })
        .from(uatScenarios)
        .where(and(eq(uatScenarios.orgId, orgId), inArray(uatScenarios.sessionId, sessionIds)))
        .groupBy(uatScenarios.sessionId);
      return new Map(rows.map((r) => [r.sessionId, r]));
    },

    async untestedCount(orgId: string, sessionId: string): Promise<number> {
      const [row] = await db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(uatScenarios)
        .where(and(inSession(orgId, sessionId), eq(uatScenarios.result, "untested")));
      return row?.n ?? 0;
    },

    async insertScenarios(
      orgId: string,
      sessionId: string,
      items: (ScenarioInsert & { position: number })[]
    ): Promise<void> {
      if (items.length === 0) return;
      await db.insert(uatScenarios).values(items.map((i) => ({ ...i, orgId, sessionId })));
    },

    async updateScenario(
      orgId: string,
      sessionId: string,
      id: string,
      values: Partial<typeof uatScenarios.$inferInsert>
    ): Promise<UatScenarioRow | null> {
      const [row] = await db
        .update(uatScenarios)
        .set(values)
        .where(and(inSession(orgId, sessionId), eq(uatScenarios.id, id)))
        .returning();
      return row ?? null;
    },

    async deleteScenarios(orgId: string, sessionId: string, ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      await db
        .delete(uatScenarios)
        .where(and(inSession(orgId, sessionId), inArray(uatScenarios.id, ids)));
    },

    /** Open sessions starting in `[from, to]`, in projects the caller can see. */
    async upcoming(caller: ScopeCaller, from: Date, to: Date): Promise<UpcomingRow[]> {
      const rows = await db
        .select({
          session: uatSessions,
          projectName: projects.name,
          projectStagingUrl: projects.stagingUrl,
          milestoneTitle: milestones.title,
        })
        .from(uatSessions)
        .innerJoin(projects, eq(projects.id, uatSessions.projectId))
        .innerJoin(milestones, eq(milestones.id, uatSessions.milestoneId))
        .where(
          and(
            eq(uatSessions.orgId, caller.orgId),
            open,
            isNull(projects.archivedAt),
            gte(uatSessions.startsAt, from),
            lte(uatSessions.startsAt, to),
            visibleProjects(caller, uatSessions.projectId)
          )
        )
        .orderBy(asc(uatSessions.startsAt));
      return rows;
    },
  };
}

export type UatRepository = ReturnType<typeof createUatRepository>;
