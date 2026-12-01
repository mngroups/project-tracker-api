import type { Caller } from "../../auth-context.js";
import type { ActivitiesRepository } from "../activities/repository.js";
import type { Notifications } from "./schema.js";

/** Business logic: no Fastify, no SQL. */
export function createNotificationsService(repo: ActivitiesRepository) {
  return {
    async list(caller: Caller, limit: number): Promise<Notifications> {
      const { rows, total } = await repo.unseenItems(
        caller.orgId,
        caller.userId,
        caller.canSeeInternal,
        limit
      );
      return {
        items: rows.map((r) => ({
          id: r.id,
          type: r.type,
          actor_name: r.actorName,
          actor_role: r.actorRole,
          created_at: r.createdAt.toISOString(),
          project_id: r.projectId,
          project_name: r.projectName,
          milestone_id: r.milestoneId,
          payload: (r.payload ?? {}) as Record<string, unknown>,
          href:
            r.type === "milestone_submitted" && r.milestoneId
              ? `/projects/${r.projectId}?tab=milestone&modal=approval&target=${r.milestoneId}`
              : `/projects/${r.projectId}?tab=aktivitas`,
        })),
        unseen_count: total,
      };
    },
  };
}

export type NotificationsService = ReturnType<typeof createNotificationsService>;
