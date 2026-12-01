import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { ProjectsRepository } from "../projects/repository.js";
import { MESSAGES } from "../projects/service.js";
import { groupActivities } from "./grouping.js";
import type { ActivitiesRepository } from "./repository.js";
import type { Feed } from "./schema.js";

/** Business logic: no Fastify, no SQL. */
export function createActivitiesService(repo: ActivitiesRepository, projects: ProjectsRepository) {
  async function mustFindProject(caller: Caller, projectId: string): Promise<void> {
    if (!(await projects.findProject(caller.orgId, projectId))) {
      throw new AppError(404, MESSAGES.notFound);
    }
  }

  return {
    async feed(caller: Caller, projectId: string, page: number, pageSize: number): Promise<Feed> {
      await mustFindProject(caller, projectId);
      const [{ rows, total }, lastSeen] = await Promise.all([
        repo.listForProject(
          caller.orgId,
          projectId,
          caller.canSeeInternal,
          pageSize,
          (page - 1) * pageSize
        ),
        repo.lastSeen(caller.orgId, caller.userId, projectId),
      ]);
      const authors = new Map(rows.map((r) => [r.id, r.actorId]));
      const items = groupActivities(rows).map((g) => ({
        ...g,
        is_new:
          lastSeen !== null &&
          new Date(g.created_at) > lastSeen &&
          authors.get(g.id) !== caller.userId,
      }));
      return { items, total, last_seen_at: lastSeen?.toISOString() ?? null };
    },

    async markSeen(caller: Caller, projectId: string): Promise<null> {
      await mustFindProject(caller, projectId);
      await repo.markSeen(caller.orgId, caller.userId, projectId);
      return null;
    },

    async markAllSeen(caller: Caller): Promise<null> {
      await repo.markAllSeen(caller.orgId, caller.userId);
      return null;
    },

    async unseen(caller: Caller): Promise<{ items: { project_id: string; count: number }[] }> {
      const rows = await repo.unseenCounts(caller.orgId, caller.userId, caller.canSeeInternal);
      return {
        items: rows
          .filter((r) => r.count > 0)
          .map((r) => ({ project_id: r.projectId, count: r.count })),
      };
    },
  };
}

export type ActivitiesService = ReturnType<typeof createActivitiesService>;
