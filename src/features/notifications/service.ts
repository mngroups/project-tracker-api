import type { Caller } from "../../auth-context.js";
import type { ActivitiesRepository } from "../activities/repository.js";
import type { HomeRepository } from "../home/repository.js";
import type { PendingIntake } from "../intakes/schema.js";
import type { UatUpcoming } from "../uat/schema.js";
import type { Notifications } from "./schema.js";

/** Business logic: no Fastify, no SQL. */
const approvalHref = (projectId: string, milestoneId: string) =>
  `/projects/${projectId}?tab=milestone&modal=approval&target=${milestoneId}`;

/** Business logic: no Fastify, no SQL. `canApprove` adds the caller's pending decisions. */
export function createNotificationsService(
  repo: ActivitiesRepository,
  home: HomeRepository,
  pendingIntakes: (caller: Caller) => Promise<PendingIntake[]>,
  uatUpcoming: (caller: Caller) => Promise<UatUpcoming[]> = async () => []
) {
  return {
    async list(
      caller: Caller,
      limit: number,
      canApprove: boolean,
      canManageIntakes = false
    ): Promise<Notifications> {
      const [{ rows, total }, awaiting, intakes, uat] = await Promise.all([
        repo.unseenItems(caller, caller.canSeeInternal, limit),
        canApprove ? home.awaiting(caller) : Promise.resolve([]),
        canManageIntakes ? pendingIntakes(caller) : Promise.resolve([]),
        uatUpcoming(caller),
      ]);
      return {
        awaiting: awaiting.map((a) => ({
          project_id: a.milestone.projectId,
          project_name: a.projectName,
          milestone_id: a.milestone.id,
          milestone_title: a.milestone.title,
          due_date: a.milestone.dueDate,
          href: approvalHref(a.milestone.projectId, a.milestone.id),
        })),
        intakes_pending: intakes,
        uat_upcoming: uat,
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
              ? approvalHref(r.projectId, r.milestoneId)
              : `/projects/${r.projectId}?tab=aktivitas`,
        })),
        unseen_count: total,
      };
    },
  };
}

export type NotificationsService = ReturnType<typeof createNotificationsService>;
