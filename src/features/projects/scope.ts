import { type AnyColumn, and, eq, inArray, type SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import type { Caller } from "../../auth-context.js";
import { projectMembers } from "../../db/schema/index.js";

export type ScopeCaller = Pick<Caller, "orgId" | "userId" | "scope">;

const qb = new QueryBuilder();

/**
 * THE project-visibility predicate. Pass the column that holds a project id (`projects.id`,
 * `tasks.projectId`, ...). `undefined` for org scope (and: no condition); for member scope the
 * project must have a `project_members` row for the caller in the caller's org.
 * Use in every project-scoped read; a non-member must see the project as missing.
 */
export function visibleProjects(caller: ScopeCaller, projectIdColumn: AnyColumn): SQL | undefined {
  if (caller.scope === "org") return undefined;
  return inArray(
    projectIdColumn,
    qb
      .select({ id: projectMembers.projectId })
      .from(projectMembers)
      .where(and(eq(projectMembers.userId, caller.userId), eq(projectMembers.orgId, caller.orgId)))
  );
}
