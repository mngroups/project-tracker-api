import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../src/__tests__/db.js";
import type { Db } from "../../src/db/client.js";
import {
  activities,
  attachments,
  intakeLinks,
  intakes,
  invoices,
  milestones,
  orgBillingProfiles,
  paymentTerms,
  progressSnapshots,
  projectMembers,
  projectNotes,
  projects,
  projectViews,
  tasks,
  uatScenarios,
  uatSessions,
  weeklyUpdates,
} from "../../src/db/schema/index.js";
import { buildSubmitSchema } from "../../src/features/intakes/forms/answers.js";
import { DISCOVERY_V1 } from "../../src/features/intakes/forms/discovery-v1.js";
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
      .where(and(eq(projects.orgId, ORG), eq(projects.code, "DEMO-01")));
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
        ["Pengembangan", "awaiting_approval"],
        ["Uji & Peluncuran", "pending"],
      ].sort()
    );
    const [mobile] = await db.select().from(projects).where(eq(projects.code, "DEMO-02"));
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

    expect(portal).toMatchObject({
      stagingUrl: "https://staging.contoh.id",
      stagingVersion: "v0.4.0",
    });
    const sessions = await db.select().from(uatSessions);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ status: "scheduled", round: 1 });
    expect(sessions[0]?.startsAt.getTime() - NOW.getTime()).toBe(30 * 60_000);
    expect(sessions[0]?.meetingUrl).toMatch(/^https:\/\//);
    const scenarios = await db.select().from(uatScenarios);
    expect(scenarios.map((x) => x.title)).toEqual([
      "Login SSO",
      "Dashboard ringkasan",
      "Halaman milestone",
    ]);
  });
});

describe("seedDemo membership", () => {
  const CLIENT = "996b2e27-5973-4fc5-a504-487d98786600";
  const ORG_M = "00000000-0000-4000-8000-0000000000c3";

  it("adds no members without a client user id", async () => {
    await seedDemo(db, ORG_M, NOW);
    expect(await db.select().from(projectMembers).where(eq(projectMembers.orgId, ORG_M))).toEqual(
      []
    );
  });

  it("makes the client a member of DEMO-01 and DEMO-02, idempotently", async () => {
    await seedDemo(db, ORG_M, NOW, CLIENT);
    await seedDemo(db, ORG_M, NOW, CLIENT);
    const rows = await db.select().from(projectMembers).where(eq(projectMembers.orgId, ORG_M));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.userId)).toEqual([CLIENT, CLIENT]);
    expect(rows[0]).toMatchObject({
      userName: "Budi Santoso",
      userEmail: "budi.demo@example.test",
    });
  });

  it("runSeed reads SEED_CLIENT_USER_ID", async () => {
    const org = "00000000-0000-4000-8000-0000000000c4";
    await runSeed(
      { NODE_ENV: "development", SEED_ORG_ID: org, SEED_CLIENT_USER_ID: ` ${CLIENT} ` },
      db,
      NOW
    );
    const rows = await db.select().from(projectMembers).where(eq(projectMembers.orgId, org));
    expect(rows.map((r) => r.userId)).toEqual([CLIENT, CLIENT]);
  });
});

describe("seedDemo safety", () => {
  it("aborts without touching a real project that has a seed code", async () => {
    const REAL_ORG = "00000000-0000-4000-8000-0000000000c2";
    const [real] = await db
      .insert(projects)
      .values({
        orgId: REAL_ORG,
        code: "DEMO-01",
        name: "Real Project",
        pmName: "Someone",
        status: "in_progress",
        health: "on_track",
        startDate: "2026-01-01",
        targetDate: "2026-12-01",
        createdBy: "user-real",
      })
      .returning();
    const realId = (real as { id: string }).id;
    await db.insert(milestones).values({
      orgId: REAL_ORG,
      projectId: realId,
      title: "Real MS",
      position: 1,
      dueDate: "2026-06-01",
      status: "pending",
    });
    await expect(seedDemo(db, REAL_ORG, NOW)).rejects.toThrow(/DEMO-01/);
    const [after] = await db.select().from(projects).where(eq(projects.id, realId));
    expect(after).toMatchObject({ name: "Real Project", createdBy: "user-real" });
    const ms = await db.select().from(milestones).where(eq(milestones.projectId, realId));
    expect(ms.map((m) => m.title)).toEqual(["Real MS"]);
    const inOrg = await db.select().from(projects).where(eq(projects.orgId, REAL_ORG));
    expect(inOrg).toHaveLength(1);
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

describe("seedDemo intakes", () => {
  const ORG_I = "00000000-0000-4000-8000-0000000000c9";

  it("seeds a public link, an invite draft and two submitted intakes, idempotently", async () => {
    const first = await seedDemo(db, ORG_I, NOW);
    expect(first.publicToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.inviteToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await db.select().from(intakes).where(eq(intakes.orgId, ORG_I));
    expect(rows.map((r) => r.status).sort()).toEqual(["draft", "submitted", "submitted"]);
    // The submitted demo answers are valid Discovery answers, and the promoted columns follow them.
    const submitted = rows.filter((r) => r.status === "submitted");
    for (const r of submitted) {
      expect(buildSubmitSchema(DISCOVERY_V1).safeParse(r.answers).success).toBe(true);
      expect(r.companyName).toBe(r.answers.business_name);
      expect(r.projectTitle).toContain(r.companyName);
    }
    expect(submitted.some((r) => r.services.includes("website"))).toBe(true);
    const draft = rows.find((r) => r.status === "draft");
    expect(draft?.companyName).toBe("PT Rudi Jaya");
    expect(draft?.projectTitle).toBe("Website – PT Rudi Jaya");
    const links = await db.select().from(intakeLinks).where(eq(intakeLinks.orgId, ORG_I));
    expect(links.map((l) => l.kind).sort()).toEqual(["invite", "public"]);

    const second = await seedDemo(db, ORG_I, NOW);
    expect(second.publicToken).not.toBe(first.publicToken);
    expect(await db.select().from(intakes).where(eq(intakes.orgId, ORG_I))).toHaveLength(3);
    expect(await db.select().from(intakeLinks).where(eq(intakeLinks.orgId, ORG_I))).toHaveLength(2);
  });

  it("leaves a real public link alone and creates no second one", async () => {
    const ORG_R = "00000000-0000-4000-8000-0000000000ca";
    await db
      .insert(intakeLinks)
      .values({ orgId: ORG_R, kind: "public", tokenHash: "real", createdBy: "real-user" });
    const out = await seedDemo(db, ORG_R, NOW);
    expect(out.publicToken).toBeNull();
    const links = await db.select().from(intakeLinks).where(eq(intakeLinks.orgId, ORG_R));
    expect(links.filter((l) => l.kind === "public")).toHaveLength(1);
    expect(links.find((l) => l.tokenHash === "real")).toBeTruthy();
    await seedDemo(db, ORG_R, NOW);
    expect(await db.select().from(intakeLinks).where(eq(intakeLinks.orgId, ORG_R))).toHaveLength(2);
  });
});

describe("seedDemo billing", () => {
  it("gives DEMO-01 a DP 30/40/30 schedule with a paid DP and an issued second term, once", async () => {
    await seedDemo(db, ORG, NOW);
    await seedDemo(db, ORG, NOW);
    const [demo] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, ORG), eq(projects.code, "DEMO-01")));
    expect(demo).toMatchObject({ paymentScheme: "dp_terms", ppnEnabled: true });
    const terms = await db.select().from(paymentTerms).where(eq(paymentTerms.projectId, demo!.id));
    expect(terms.map((t) => t.status).sort()).toEqual(["invoiced", "paid", "scheduled"]);
    const inv = await db.select().from(invoices).where(eq(invoices.projectId, demo!.id));
    expect(inv.map((i) => i.status).sort()).toEqual(["issued", "paid"]);
    expect(
      await db.select().from(orgBillingProfiles).where(eq(orgBillingProfiles.orgId, ORG))
    ).toHaveLength(1);
  });
});
