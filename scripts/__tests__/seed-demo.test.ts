import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../src/__tests__/db.js";
import type { Db } from "../../src/db/client.js";
import {
  activities,
  attachments,
  milestones,
  progressSnapshots,
  projectNotes,
  projects,
  projectViews,
  tasks,
  weeklyUpdates,
} from "../../src/db/schema/index.js";
import { runSeed, seedDemo } from "../seed-demo.js";

const ORG = "00000000-0000-4000-8000-0000000000c1";
const NOW = new Date("2026-11-21T10:00:00+08:00");

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());

async function counts() {
  const n = async (t: Parameters<Db["select"]>[0] extends never ? never : any) =>
    (await db.select().from(t)).length;
  return [
    await n(projects),
    await n(milestones),
    await n(tasks),
    await n(attachments),
    await n(activities),
    await n(projectNotes),
    await n(progressSnapshots),
    await n(weeklyUpdates),
  ];
}

describe("seedDemo", () => {
  it("creates the mockup data and is idempotent", async () => {
    await seedDemo(db, ORG, NOW);
    const first = await counts();
    await seedDemo(db, ORG, NOW);
    expect(await counts()).toEqual(first);

    const [portal] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, ORG), eq(projects.code, "PRO-01")));
    expect(portal).toMatchObject({
      name: "Portal Klien",
      pmName: "Rina Novita",
      health: "on_track",
    });
    const ms = await db.select().from(milestones).where(eq(milestones.projectId, portal.id));
    expect(ms.map((m) => [m.title, m.status]).sort()).toEqual(
      [
        ["Discovery", "approved"],
        ["Desain UI & Prototipe", "awaiting_approval"],
        ["Pengembangan", "in_progress"],
        ["Uji & Peluncuran", "pending"],
      ].sort()
    );
    const [mobile] = await db.select().from(projects).where(eq(projects.code, "PRO-02"));
    expect(mobile).toMatchObject({
      name: "Aplikasi Mobile Field Ops",
      health: "at_risk",
    });

    const acts = await db.select().from(activities).where(eq(activities.projectId, portal.id));
    expect(
      acts.filter((a) => NOW.getTime() - a.createdAt.getTime() < 6 * 3600_000).length
    ).toBeGreaterThanOrEqual(4);
    expect(acts.some((a) => a.isInternal)).toBe(true);
    const completions = acts.filter((a) => a.type === "task_completed");
    expect(completions.length).toBeGreaterThan(0);
    for (const c of completions) {
      expect(ms.map((m) => m.title)).toContain(
        (c.payload as { milestone_title?: string }).milestone_title
      );
    }
    expect((await db.select().from(tasks)).some((t) => t.isInternal)).toBe(true);
    expect((await db.select().from(projectViews)).length).toBe(0);
    const notes = await db.select().from(projectNotes);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.body).toContain("Login SSO sudah selesai");
    const snaps = await db
      .select()
      .from(progressSnapshots)
      .where(eq(progressSnapshots.projectId, portal.id));
    expect(snaps.length).toBeGreaterThanOrEqual(14);
    const files = await db.select().from(attachments);
    expect(files.some((f) => f.fileName === "wireframe-v2.pdf")).toBe(true);
  });
});

describe("runSeed", () => {
  it("refuses in production", async () => {
    await expect(runSeed({ NODE_ENV: "production", SEED_ORG_ID: ORG }, db)).rejects.toThrow(
      /production/
    );
  });
  it("refuses without SEED_ORG_ID", async () => {
    await expect(runSeed({ NODE_ENV: "development" }, db)).rejects.toThrow(/SEED_ORG_ID/);
  });
  it("seeds when allowed", async () => {
    await runSeed({ NODE_ENV: "development", SEED_ORG_ID: ORG }, db, NOW);
  });
});
