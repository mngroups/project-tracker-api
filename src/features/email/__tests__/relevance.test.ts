import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { ORG_A } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { emailOutbox, projects } from "../../../db/schema/index.js";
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
