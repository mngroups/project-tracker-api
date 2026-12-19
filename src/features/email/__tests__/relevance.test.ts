import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { ORG_A } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { emailOutbox, intakeLinks, intakes, projects } from "../../../db/schema/index.js";
import { createRelevance } from "../relevance.js";
import { createEmailRepository } from "../repository.js";

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(() => close());

async function queuedWeeklySummary() {
  const [p] = await db
    .insert(projects)
    .values({ orgId: ORG_A, code: "P-1", name: "Website", createdBy: "u" })
    .returning();
  const projectId = (p as NonNullable<typeof p>).id;
  await createEmailRepository(db).enqueue([
    {
      orgId: ORG_A,
      projectId,
      kind: "weekly_summary",
      dedupeKey: "weekly:x",
      recipients: ["a@b.c"],
      data: { kind: "weekly_summary", fromName: "F", replyTo: null } as never,
    },
  ]);
  const [row] = await db.select().from(emailOutbox);
  return { projectId, row: row as NonNullable<typeof row> };
}

describe("email relevance and project kind", () => {
  it("relevance drops rows of an internal project", async () => {
    const { projectId, row } = await queuedWeeklySummary();
    await db.update(projects).set({ kind: "internal" }).where(eq(projects.id, projectId));
    expect(await createRelevance(db)(row)).toEqual({ send: false });
  });

  it("still sends a client project's weekly summary", async () => {
    const { row } = await queuedWeeklySummary();
    expect(await createRelevance(db)(row)).toEqual({ send: true });
  });
});

describe("staff email relevance", () => {
  const queue = async (row: Record<string, unknown>) => {
    await createEmailRepository(db).enqueue([
      {
        orgId: ORG_A,
        projectId: null,
        recipients: ["a@b.c"],
        data: { fromName: "F", replyTo: null } as never,
        ...row,
      } as never,
    ]);
    const [out] = await db.select().from(emailOutbox);
    return out as NonNullable<typeof out>;
  };

  it("announces a calon project only while it waits for a decision", async () => {
    const [link] = await db
      .insert(intakeLinks)
      .values({ orgId: ORG_A, kind: "public", tokenHash: "h", createdBy: "u" })
      .returning();
    const [intake] = await db
      .insert(intakes)
      .values({ orgId: ORG_A, linkId: link?.id, status: "submitted" })
      .returning();
    const id = intake?.id as string;
    const row = await queue({ kind: "intake_submitted", intakeId: id, dedupeKey: "i" });
    expect(await createRelevance(db)(row)).toEqual({ send: true });
    await db.update(intakes).set({ status: "rejected" }).where(eq(intakes.id, id));
    expect(await createRelevance(db)(row)).toEqual({ send: false });
    expect(await createRelevance(db)({ ...row, intakeId: null })).toEqual({ send: false });
  });

  it("announces a project unless it was archived; drops a row with no project", async () => {
    const [p] = await db
      .insert(projects)
      .values({ orgId: ORG_A, code: "P-2", name: "Web", createdBy: "u" })
      .returning();
    const projectId = p?.id as string;
    const row = await queue({ kind: "project_created", projectId, dedupeKey: "p" });
    expect(await createRelevance(db)(row)).toEqual({ send: true });
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, projectId));
    expect(await createRelevance(db)(row)).toEqual({ send: false });
    expect(await createRelevance(db)({ ...row, projectId: null })).toEqual({ send: false });
  });
});
