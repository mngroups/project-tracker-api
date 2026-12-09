import type { Caller } from "../../auth-context.js";
import type { ACTIVITY_TYPES } from "../../db/schema/index.js";
import type { ActivitiesRepository } from "./repository.js";

export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export type ActivityInput = {
  projectId: string;
  milestoneId?: string | null;
  type: ActivityType;
  isInternal?: boolean;
  payload?: Record<string, unknown>;
};

/** Writes one activity row for something the caller just did. */
export function createActivityRecorder(repo: ActivitiesRepository) {
  return {
    async record(caller: Caller, a: ActivityInput): Promise<string> {
      const { id } = await repo.insert({
        orgId: caller.orgId,
        projectId: a.projectId,
        milestoneId: a.milestoneId ?? null,
        type: a.type,
        actorId: caller.userId,
        actorName: caller.userName,
        actorRole: caller.roleLabel,
        isInternal: a.isInternal ?? false,
        payload: a.payload ?? {},
      });
      return id;
    },
  };
}

export type ActivityRecorder = ReturnType<typeof createActivityRecorder>;
