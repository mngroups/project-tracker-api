import { and, asc, count, desc, eq, ilike, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  invoices,
  type MilestoneRow,
  milestones,
  type ProjectMemberRow,
  type ProjectRow,
  paymentTerms,
  projectMembers,
  projects,
  type TaskRow,
  tasks,
  uatSessions,
} from "../../db/schema/index.js";
import { type ScopeCaller, visibleProjects } from "./scope.js";
import type { TemplateMilestone } from "./templates.js";

/** Escapes LIKE wildcards so user input matches literally (Postgres' default escape is `\`). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/** Postgres unique_violation, however the driver wraps it. */
export function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; ) {
    if (e.code === "23505") return true;
    e = e.cause as typeof e;
  }
  return false;
}

export type Scope = ScopeCaller;
export type ProjectWithCounts = ProjectRow & {
  taskTotal: number;
  taskDone: number;
  milestoneCount: number;
  milestoneDone: number;
  awaitingCount: number;
};

/** Project codes read `PRJ-<year>-<number>`, numbered per org and per year. */
const CODE_PREFIX = "PRJ";
/** The year of a new code follows the business's clock, not the server's (UTC). */
const CODE_TIME_ZONE = "Asia/Jakarta";
/** Concurrent creates can pick the same number; the loser retries with the next one. */
const CODE_ATTEMPTS = 5;

export type NewProject = Omit<typeof projects.$inferInsert, "code">;

/** The year a project created at `now` is numbered in, e.g. "2026". */
export function projectCodeYear(now: Date): string {
  return new Intl.DateTimeFormat("en", { timeZone: CODE_TIME_ZONE, year: "numeric" }).format(now);
}

/** `PRJ-2026-001`; past 999 the number simply grows (`PRJ-2026-1000`). */
export function formatProjectCode(year: string, n: number): string {
  return `${CODE_PREFIX}-${year}-${String(n).padStart(3, "0")}`;
}

/** The org's next free code for `year`. Codes in any other shape are ignored. */
async function nextProjectCode(tx: Db, orgId: string, year: string): Promise<string> {
  const prefix = `${CODE_PREFIX}-${year}-`;
  const [row] = await tx
    .select({
      max: sql<
        string | null
      >`max(cast(substring(${projects.code}, ${prefix.length + 1}::int) as integer))`,
    })
    .from(projects)
    .where(and(eq(projects.orgId, orgId), sql`${projects.code} ~ ${`^${prefix}[0-9]{1,9}$`}`));
  return formatProjectCode(year, Number(row?.max ?? 0) + 1);
}

async function insertTree(
  tx: Db,
  values: typeof projects.$inferInsert,
  plan: readonly TemplateMilestone[]
): Promise<ProjectRow> {
  const [row] = await tx.insert(projects).values(values).returning();
  const project = row as ProjectRow;
  for (const [position, m] of plan.entries()) {
    const [milestone] = await tx
      .insert(milestones)
      .values({
        orgId: project.orgId,
        projectId: project.id,
        title: m.title,
        description: m.description,
        position,
      })
      .returning({ id: milestones.id });
    if (m.tasks.length === 0) continue;
    await tx.insert(tasks).values(
      m.tasks.map((t, i) => ({
        orgId: project.orgId,
        projectId: project.id,
        milestoneId: (milestone as { id: string }).id,
        title: t.title,
        position: i,
        isInternal: t.internal ?? false,
      }))
    );
  }
  return project;
}

/**
 * Inserts a project under the org's next code (see `formatProjectCode`) with its template
 * milestones and tasks, using the given executor so a caller can include it in a larger
 * transaction (a bare `db` is not atomic: pass a transaction). Each attempt runs in a savepoint,
 * so a code taken by a concurrent create is retried without aborting the caller's transaction.
 */
export async function insertProjectTree(
  tx: Db,
  values: NewProject,
  plan: readonly TemplateMilestone[] = [],
  now: Date = new Date()
): Promise<ProjectRow> {
  const year = projectCodeYear(now);
  for (let attempt = 1; ; attempt++) {
    try {
      return await tx.transaction(async (sp) =>
        insertTree(sp, { ...values, code: await nextProjectCode(sp, values.orgId, year) }, plan)
      );
    } catch (err) {
      if (attempt >= CODE_ATTEMPTS || !isUniqueViolation(err)) throw err;
    }
  }
}

const num = (e: SQL) => e.mapWith(Number);

/** Queries only: no business rules, no HTTP. Every query filters by `org_id`. */
export function createProjectsRepository(db: Db) {
  return {
    /**
     * Archived projects, and projects a member-scope caller does not belong to, count as
     * missing. Every nested feature resolves its project through this, so it inherits the scope.
     */
    async findProject(caller: Scope, id: string): Promise<ProjectRow | null> {
      const [row] = await db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.orgId, caller.orgId),
            eq(projects.id, id),
            isNull(projects.archivedAt),
            visibleProjects(caller, projects.id)
          )
        )
        .limit(1);
      return row ?? null;
    },

    /** One aggregate query: tasks and milestones are summarised per project, then joined. */
    async list(
      scope: Scope,
      p: {
        offset: number;
        limit: number;
        search?: string;
        status?: string;
        health?: string;
        kind?: string;
      }
    ): Promise<{ rows: ProjectWithCounts[]; total: number }> {
      const where = and(
        eq(projects.orgId, scope.orgId),
        isNull(projects.archivedAt),
        visibleProjects(scope, projects.id),
        p.status ? sql`${projects.status} = ${p.status}` : undefined,
        p.health ? sql`${projects.health} = ${p.health}` : undefined,
        p.kind ? sql`${projects.kind} = ${p.kind}` : undefined,
        p.search
          ? or(
              ilike(projects.name, `%${escapeLike(p.search)}%`),
              ilike(projects.code, `%${escapeLike(p.search)}%`)
            )
          : undefined
      );
      const tc = db
        .select({
          projectId: tasks.projectId,
          total: num(sql`count(*)`).as("task_total"),
          done: num(sql`count(*) filter (where ${tasks.status} = 'done')`).as("task_done"),
        })
        .from(tasks)
        // Progress is the client's number for everyone: internal tasks never count.
        .where(and(eq(tasks.orgId, scope.orgId), eq(tasks.isInternal, false)))
        .groupBy(tasks.projectId)
        .as("tc");
      const mc = db
        .select({
          projectId: milestones.projectId,
          total: num(sql`count(*)`).as("ms_total"),
          done: num(sql`count(*) filter (where ${milestones.status} = 'approved')`).as("ms_done"),
          awaiting: num(sql`count(*) filter (where ${milestones.status} = 'awaiting_approval')`).as(
            "ms_awaiting"
          ),
        })
        .from(milestones)
        .where(eq(milestones.orgId, scope.orgId))
        .groupBy(milestones.projectId)
        .as("mc");

      const [rows, totals] = await Promise.all([
        db
          .select({
            project: projects,
            taskTotal: sql<number>`coalesce(${tc.total}, 0)`.mapWith(Number),
            taskDone: sql<number>`coalesce(${tc.done}, 0)`.mapWith(Number),
            milestoneCount: sql<number>`coalesce(${mc.total}, 0)`.mapWith(Number),
            milestoneDone: sql<number>`coalesce(${mc.done}, 0)`.mapWith(Number),
            awaitingCount: sql<number>`coalesce(${mc.awaiting}, 0)`.mapWith(Number),
          })
          .from(projects)
          .leftJoin(tc, eq(tc.projectId, projects.id))
          .leftJoin(mc, eq(mc.projectId, projects.id))
          .where(where)
          .orderBy(desc(projects.updatedAt), desc(projects.id))
          .limit(p.limit)
          .offset(p.offset),
        db.select({ total: count() }).from(projects).where(where),
      ]);
      return {
        rows: rows.map(({ project, ...counts }) => ({ ...project, ...counts })),
        // count() always yields exactly one row.
        total: (totals[0] as { total: number }).total,
      };
    },

    async summary(caller: Scope) {
      const open = sql`${projects.status} not in ('completed', 'cancelled')`;
      const [row] = await db
        .select({
          total: num(sql`count(*)`),
          onTrack: num(sql`count(*) filter (where ${open} and ${projects.health} = 'on_track')`),
          atRisk: num(sql`count(*) filter (where ${open} and ${projects.health} = 'at_risk')`),
          offTrack: num(sql`count(*) filter (where ${open} and ${projects.health} = 'off_track')`),
          completed: num(sql`count(*) filter (where ${projects.status} = 'completed')`),
          // Raw names: a single-table select renders columns unqualified, which would
          // make the correlated `projects.id` ambiguous.
          awaiting: num(
            sql`count(*) filter (where exists (select 1 from milestones m where m.project_id = projects.id and m.status = 'awaiting_approval'))`
          ),
        })
        .from(projects)
        .where(
          and(
            eq(projects.orgId, caller.orgId),
            isNull(projects.archivedAt),
            visibleProjects(caller, projects.id)
          )
        );
      return row as NonNullable<typeof row>;
    },

    milestonesOf(orgId: string, projectId: string): Promise<MilestoneRow[]> {
      return db
        .select()
        .from(milestones)
        .where(and(eq(milestones.orgId, orgId), eq(milestones.projectId, projectId)))
        .orderBy(asc(milestones.position), asc(milestones.id));
    },

    tasksOf(orgId: string, projectId: string, canSeeInternal: boolean): Promise<TaskRow[]> {
      return db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.orgId, orgId),
            eq(tasks.projectId, projectId),
            canSeeInternal ? undefined : eq(tasks.isInternal, false)
          )
        )
        .orderBy(asc(tasks.position), asc(tasks.id));
    },

    async listMembers(orgId: string, projectId: string): Promise<ProjectMemberRow[]> {
      return db
        .select()
        .from(projectMembers)
        .where(and(eq(projectMembers.orgId, orgId), eq(projectMembers.projectId, projectId)))
        .orderBy(asc(projectMembers.createdAt), asc(projectMembers.id));
    },

    /** Idempotent: adding an existing member changes nothing. */
    async addMember(
      orgId: string,
      projectId: string,
      m: { userId: string; name: string; email: string; addedBy: string }
    ): Promise<void> {
      await db
        .insert(projectMembers)
        .values({
          orgId,
          projectId,
          userId: m.userId,
          userName: m.name,
          userEmail: m.email,
          addedBy: m.addedBy,
        })
        .onConflictDoNothing({ target: [projectMembers.projectId, projectMembers.userId] });
    },

    async removeMember(orgId: string, projectId: string, userId: string): Promise<boolean> {
      const rows = await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.orgId, orgId),
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, userId)
          )
        )
        .returning({ id: projectMembers.id });
      return rows.length > 0;
    },

    /** The project plus its template milestones and tasks, all or nothing. */
    async insert(values: NewProject, plan: readonly TemplateMilestone[] = []): Promise<ProjectRow> {
      return db.transaction((tx) => insertProjectTree(tx, values, plan));
    },

    async update(
      orgId: string,
      id: string,
      values: Partial<typeof projects.$inferInsert>
    ): Promise<ProjectRow | null> {
      const [row] = await db
        .update(projects)
        .set(values)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, id), isNull(projects.archivedAt)))
        .returning();
      return row ?? null;
    },

    /**
     * True when the project still uses a client feature, so it may not become internal: a client
     * member, billing (contract, scheme, terms or invoices), a UAT session, an intake, or a
     * milestone waiting on (or sent back by) the client.
     */
    async switchBlockers(orgId: string, projectId: string): Promise<boolean> {
      const exists = (
        table: typeof projectMembers | typeof paymentTerms | typeof invoices | typeof uatSessions
      ) =>
        sql`exists (select 1 from ${table} where ${table.orgId} = ${orgId} and ${table.projectId} = ${projectId})`;
      const [row] = await db
        .select({
          blocked: sql<boolean>`(
            ${projects.contractValue} is not null
            or ${projects.paymentScheme} is not null
            or ${projects.intakeId} is not null
            or ${exists(projectMembers)}
            or ${exists(paymentTerms)}
            or ${exists(invoices)}
            or ${exists(uatSessions)}
            or exists (select 1 from ${milestones} where ${milestones.orgId} = ${orgId}
              and ${milestones.projectId} = ${projectId}
              and ${milestones.status} in ('awaiting_approval', 'changes_requested'))
          )`,
        })
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)));
      return row?.blocked === true;
    },

    async archive(orgId: string, id: string): Promise<boolean> {
      const rows = await db
        .update(projects)
        .set({ archivedAt: new Date() })
        .where(and(eq(projects.orgId, orgId), eq(projects.id, id), isNull(projects.archivedAt)))
        .returning({ id: projects.id });
      return rows.length > 0;
    },

    /** Bumps `updated_at`; call after any child (milestone, task, file) change. */
    async touch(orgId: string, id: string): Promise<void> {
      await db
        .update(projects)
        .set({ updatedAt: new Date() })
        .where(and(eq(projects.orgId, orgId), eq(projects.id, id)));
    },
  };
}

export type ProjectsRepository = ReturnType<typeof createProjectsRepository>;
