// Creates "Calon client" leads from intakes that have none: `pnpm db:backfill-leads`.
// Idempotent: intakes it handled carry a lead_id, so a second run finds nothing. Prints counts only.
import { fileURLToPath } from "node:url";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../src/db/client.js";
import { intakes, leadActivities, leads } from "../src/db/schema/index.js";
import { type BackfillIntake, groupIntakes, planLead } from "../src/features/leads/backfill.js";

export type BackfillResult = { orgs: number; leads: number; intakes: number };

export async function backfillLeads(db: Db): Promise<BackfillResult> {
  const rows = await db
    .select()
    .from(intakes)
    .where(
      and(isNull(intakes.leadId), inArray(intakes.status, ["submitted", "approved", "rejected"]))
    );
  const items: BackfillIntake[] = rows.map((r) => ({
    id: r.id,
    orgId: r.orgId,
    status: r.status as BackfillIntake["status"],
    formVersion: r.formVersion,
    contactName: r.contactName,
    companyName: r.companyName,
    contactEmail: r.contactEmail,
    contactPhone: r.contactPhone,
    services: r.services,
    projectId: r.projectId,
    platform: typeof r.answers.platform === "string" ? r.answers.platform : null,
    createdAt: r.createdAt,
  }));
  const byOrg = new Map<string, BackfillIntake[]>();
  for (const it of items) byOrg.set(it.orgId, [...(byOrg.get(it.orgId) ?? []), it]);

  const result: BackfillResult = { orgs: 0, leads: 0, intakes: 0 };
  for (const [orgId, list] of byOrg) {
    const groups = groupIntakes(list);
    await db.transaction(async (tx) => {
      for (const group of groups) {
        const plan = planLead(group);
        const [lead] = await tx
          .insert(leads)
          .values({ orgId, ...plan, createdBy: "system" })
          .returning({ id: leads.id });
        const leadId = (lead as { id: string }).id;
        await tx.insert(leadActivities).values({
          orgId,
          leadId,
          kind: "system",
          body: "Dibuat dari data lama",
          createdBy: "system",
          createdByName: "Sistem",
        });
        await tx
          .update(intakes)
          .set({ leadId })
          .where(
            and(
              eq(intakes.orgId, orgId),
              isNull(intakes.leadId),
              inArray(
                intakes.id,
                group.map((g) => g.id)
              )
            )
          );
        result.leads += 1;
        result.intakes += group.length;
      }
    });
    result.orgs += 1;
  }
  return result;
}

/* v8 ignore next 12 -- @preserve CLI entry */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const { createDb } = await import("../src/db/client.js");
  const handle = createDb(url, 1);
  try {
    const r = await backfillLeads(handle.db);
    console.log(`backfill: ${r.leads} leads from ${r.intakes} intakes in ${r.orgs} orgs`);
  } finally {
    await handle.close();
  }
}
