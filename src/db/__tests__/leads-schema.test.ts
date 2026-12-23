import { createTestDb } from "../../__tests__/db.js";
import { ORG_A } from "../../__tests__/helpers.js";
import type { Db } from "../client.js";
import { leadActivities, leads } from "../schema/index.js";

let db: Db;
let close: () => Promise<void>;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(() => close());

const lead = (over: Record<string, unknown> = {}) =>
  ({ orgId: ORG_A, name: "Budi", createdBy: "u", ...over }) as any;

describe("leads schema", () => {
  it("defaults to stage new and source lainnya", async () => {
    const [row] = await db.insert(leads).values(lead()).returning();
    expect(row).toMatchObject({ stage: "new", source: "lainnya", services: [], platform: null });
  });

  it("rejects an unknown stage, source or platform", async () => {
    await expect(db.insert(leads).values(lead({ stage: "bogus" }))).rejects.toThrow();
    await expect(db.insert(leads).values(lead({ source: "bogus" }))).rejects.toThrow();
    await expect(db.insert(leads).values(lead({ platform: "woo" }))).rejects.toThrow();
  });

  it("rejects an unknown activity kind and cascades activities on lead delete", async () => {
    const [row] = await db.insert(leads).values(lead()).returning();
    const act = { orgId: ORG_A, leadId: row!.id, body: "x", createdBy: "u", createdByName: "U" };
    await expect(
      db.insert(leadActivities).values({ ...act, kind: "bogus" } as any)
    ).rejects.toThrow();
    await db.insert(leadActivities).values({ ...act, kind: "note" });
    await db.delete(leads);
    expect(await db.select().from(leadActivities)).toHaveLength(0);
  });
});
