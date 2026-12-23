import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { Db } from "../../db/client.js";
import type { LeadRow } from "../../db/schema/index.js";
import { createLeadsRepository, type LeadsRepository } from "./repository.js";

export const STAGE_LABELS = {
  new: "Baru",
  contacted: "Dihubungi",
  discovery_scheduled: "Discovery dijadwalkan",
  discovery_done: "Discovery selesai",
  proposal: "Penawaran",
  won: "Jadi project",
  lost: "Batal",
} as const;

export type Author = { createdBy: string; createdByName: string };

/**
 * A project now exists for this lead: the lead is won and points at it. Writes the
 * "Jadi project <CODE>" activity and, when the stage moved, the stage change.
 */
export async function markWon(
  repo: LeadsRepository,
  lead: Pick<LeadRow, "id" | "orgId" | "stage">,
  project: { id: string; code: string | null },
  by: Author
): Promise<void> {
  const { orgId } = lead;
  await repo.updateLead(orgId, lead.id, { stage: "won", projectId: project.id, lostReason: null });
  await repo.insertActivity({
    orgId,
    leadId: lead.id,
    kind: "system",
    stage: "won",
    body: `Jadi project ${project.code ?? ""}`.trim(),
    ...by,
  });
  if (lead.stage !== "won") {
    await repo.insertActivity({
      orgId,
      leadId: lead.id,
      kind: "stage_change",
      stage: "won",
      body: `Tahap: ${STAGE_LABELS[lead.stage]} → ${STAGE_LABELS.won}`,
      ...by,
    });
  }
}

export const MESSAGES_LINK = {
  notFound: "Calon client tidak ditemukan",
  taken: "Calon client ini sudah punya project",
} as const;

/** What the projects service needs from leads: check a lead may get a project, then link it. */
export type LeadLinker = {
  /** Throws 404 when the lead is not in the org, 409 when it already has a project. */
  assertLinkable(orgId: string, leadId: string): Promise<void>;
  /** Never throws: the project exists by now, so a failure is only logged. */
  link(caller: Caller, leadId: string, projectId: string): Promise<void>;
};

/** The one logger method the linker needs (Fastify's `app.log` fits). */
export type LinkLog = { error(info: Record<string, unknown>, msg: string): void };

export function createLeadLinker(db: Db, log?: LinkLog): LeadLinker {
  const repo = createLeadsRepository(db);
  return {
    async assertLinkable(orgId, leadId) {
      const lead = await repo.find(orgId, leadId);
      if (!lead) throw new AppError(404, MESSAGES_LINK.notFound);
      if (lead.projectId) throw new AppError(409, MESSAGES_LINK.taken);
    },
    // The project is already saved: a failure here must not answer 500, or a retry makes a duplicate.
    async link(caller, leadId, projectId) {
      try {
        const lead = await repo.find(caller.orgId, leadId);
        if (!lead) throw new Error("lead vanished before link");
        const code = await repo.projectCode(caller.orgId, projectId);
        await markWon(
          repo,
          lead,
          { id: projectId, code },
          { createdBy: caller.userId, createdByName: caller.userName }
        );
      } catch (err) {
        log?.error({ orgId: caller.orgId, leadId, projectId, err }, "lead link failed");
      }
    },
  };
}
