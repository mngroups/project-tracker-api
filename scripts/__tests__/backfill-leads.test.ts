import { eq } from "drizzle-orm";
import { createTestDb } from "../../src/__tests__/db.js";
import type { Db } from "../../src/db/client.js";
import { intakeLinks, intakes, leadActivities, leads } from "../../src/db/schema/index.js";
import { backfillLeads } from "../backfill-leads.js";

const ORG_A = "00000000-0000-4000-8000-0000000000a1";
const ORG_B = "00000000-0000-4000-8000-0000000000b1";

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  const t = await createTestDb();
  db = t.db;
  close = t.close;
});
afterEach(() => close());

async function add(orgId: string, over: Partial<typeof intakes.$inferInsert> = {}) {
  const [link] = await db
    .insert(intakeLinks)
    .values({ orgId, kind: "invite", tokenHash: crypto.randomUUID(), createdBy: "x" })
    .returning();
  const [row] = await db
    .insert(intakes)
    .values({
      orgId,
      linkId: (link as { id: string }).id,
      status: "submitted",
      formVersion: "discovery-v2",
      contactName: "Budi",
      ...over,
    })
    .returning();
  return row as typeof intakes.$inferSelect;
}

describe("backfillLeads", () => {
  it("creates one lead per group, links the intakes, and a second run does nothing", async () => {
    const a = await add(ORG_A, { contactEmail: "a@x.id" });
    const b = await add(ORG_A, { contactEmail: "a@x.id", contactPhone: "0812345" });
    const c = await add(ORG_A, { contactPhone: "62812345", status: "rejected" });
    const d = await add(ORG_A, { contactEmail: "z@x.id" });
    const e = await add(ORG_B, { contactEmail: "a@x.id" });
    const draft = await add(ORG_A, { status: "draft", contactEmail: "a@x.id" });

    expect(await backfillLeads(db)).toEqual({ orgs: 2, leads: 3, intakes: 5 });

    const rows = await db.select().from(intakes);
    const leadOf = (id: string) => rows.find((r) => r.id === id)?.leadId;
    expect(leadOf(a.id)).toBeTruthy();
    expect(leadOf(a.id)).toBe(leadOf(b.id));
    expect(leadOf(a.id)).toBe(leadOf(c.id));
    expect(leadOf(d.id)).not.toBe(leadOf(a.id));
    expect(leadOf(e.id)).not.toBe(leadOf(a.id));
    expect(leadOf(draft.id)).toBeNull();

    const all = await db.select().from(leads);
    expect(all).toHaveLength(3);
    expect(all.find((l) => l.id === leadOf(e.id))?.orgId).toBe(ORG_B);
    const acts = await db
      .select()
      .from(leadActivities)
      .where(eq(leadActivities.leadId, leadOf(a.id) as string));
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({
      kind: "system",
      body: "Dibuat dari data lama",
      createdBy: "system",
      createdByName: "Sistem",
    });

    expect(await backfillLeads(db)).toEqual({ orgs: 0, leads: 0, intakes: 0 });
    expect(await db.select().from(leads)).toHaveLength(3);
  });
});
