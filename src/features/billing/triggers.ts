import type { ProjectRow } from "../../db/schema/index.js";
import type { InvoicesService } from "./invoices.js";
import type { BillingRepository } from "./repository.js";

/** What a milestone approval calls, inside the approval's transaction. */
export type BillingDecisionHook = {
  afterApprove(orgId: string, milestoneId: string): Promise<void>;
};

type Status = ProjectRow["status"];

/** Turns due payment terms into draft invoices. Every path is idempotent. */
export function createBillingTriggers(
  repo: BillingRepository,
  invoices: Pick<InvoicesService, "draftFromTerm" | "draftForRetainer">
) {
  async function draftAll(orgId: string, termIds: string[]): Promise<number> {
    let made = 0;
    for (const id of termIds) {
      if (await invoices.draftFromTerm(orgId, id, null)) made++;
    }
    return made;
  }

  return {
    async afterApprove(orgId: string, milestoneId: string): Promise<void> {
      const terms = await repo.scheduledTerms(orgId, { milestoneId });
      await draftAll(
        orgId,
        terms.map((t) => t.id)
      );
    },

    async onStatusChange(
      orgId: string,
      projectId: string,
      from: Status,
      to: Status
    ): Promise<void> {
      if (from === to) return;
      const trigger =
        to === "in_progress" ? "project_start" : to === "completed" ? "project_completed" : null;
      if (!trigger) return;
      const terms = await repo.scheduledTerms(orgId, { projectId, trigger });
      await draftAll(
        orgId,
        terms.map((t) => t.id)
      );
    },

    /** Date terms that fell due and this month's retainers; returns the drafts made. */
    async runDaily(today: string): Promise<number> {
      let made = 0;
      for (const t of await repo.dueDateTerms(today)) {
        if (await invoices.draftFromTerm(t.orgId, t.id, null)) made++;
      }
      const period = today.slice(0, 7);
      for (const p of await repo.retainerProjectsDue(Number(today.slice(8, 10)))) {
        if (await invoices.draftForRetainer(p.orgId, p.id, period)) made++;
      }
      return made;
    },
  };
}

export type BillingTriggers = ReturnType<typeof createBillingTriggers>;
