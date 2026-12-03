import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { MilestoneRow, UatSessionRow } from "../../db/schema/index.js";
import type { ActivityRecorder } from "../activities/recorder.js";
import type { UatDecisionHooks } from "../milestones/service.js";
import type { ProjectsRepository } from "../projects/repository.js";
import type { TasksRepository } from "../tasks/repository.js";
import type { UatRepository } from "./repository.js";

export const UAT_MESSAGES = {
  untested: "Masih ada skenario yang belum diuji",
} as const;

/**
 * What the milestone decision does when the milestone has an open UAT session. Runs inside the
 * decision's transaction, so a refusal or a failure leaves everything as it was.
 */
export function createUatHooks(
  repo: UatRepository,
  projects: ProjectsRepository,
  tasks: TasksRepository,
  activity: ActivityRecorder
): UatDecisionHooks {
  /** The next milestone by position that is not approved, or the same one when there is none. */
  async function followupMilestone(orgId: string, current: MilestoneRow): Promise<string> {
    const all = await projects.milestonesOf(orgId, current.projectId);
    return (
      all.find((m) => m.position > current.position && m.status !== "approved")?.id ?? current.id
    );
  }

  async function complete(
    caller: Caller,
    session: UatSessionRow,
    milestone: MilestoneRow,
    to: "passed" | "failed"
  ): Promise<void> {
    const moved = await repo.moveSession(caller.orgId, session.id, ["scheduled", "in_review"], to);
    if (!moved) throw new AppError(409, "Sesi UAT sudah selesai");
    const tally = (await repo.tallies(caller.orgId, [session.id])).get(session.id);
    await activity.record(caller, {
      projectId: milestone.projectId,
      milestoneId: milestone.id,
      type: "uat_completed",
      payload: {
        session_id: session.id,
        round: session.round,
        title: milestone.title,
        result: to,
        scenario_count: tally?.total ?? 0,
        passed_count: tally?.passed ?? 0,
        failed_count: tally?.failed ?? 0,
      },
    });
  }

  return {
    async beforeDecision(caller, milestone, action) {
      const open = await repo.openOf(caller.orgId, milestone.id);
      // Lock before counting, so a result written meanwhile is seen (or refused after we commit).
      const session = open ? await repo.lockOpen(caller.orgId, open.id) : null;
      if (open && !session) throw new AppError(409, "Sesi UAT sudah selesai");
      if (session && action === "approve" && (await repo.untestedCount(caller.orgId, session.id))) {
        throw new AppError(409, UAT_MESSAGES.untested);
      }
      return session;
    },

    async afterDecision(caller, session, milestone, action) {
      if (action === "approve") return complete(caller, session, milestone, "passed");

      const target = await followupMilestone(caller.orgId, milestone);
      for (const sc of await repo.scenariosOf(caller.orgId, session.id)) {
        if (sc.result !== "failed" || sc.followupTaskId) continue;
        const task = await tasks.insert(caller.orgId, milestone.projectId, target, {
          title: `Temuan UAT: ${sc.title}`.slice(0, 200),
          source: "uat",
          uatScenarioId: sc.id,
          isInternal: false,
        });
        await repo.updateScenario(caller.orgId, session.id, sc.id, { followupTaskId: task.id });
      }
      await complete(caller, session, milestone, "failed");
    },
  };
}
