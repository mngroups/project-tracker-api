import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { ORG_A } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { activities, projects, weeklyUpdates } from "../../../db/schema/index.js";
import { generateWeeklyUpdates, previousMonday } from "../generator.js";

const WEEK = "2026-11-16"; // Monday
const inWeek = new Date("2026-11-18T04:00:00Z");

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(() => close());

async function project(code: string, status: "in_progress" | "completed" = "in_progress") {
  const [row] = await db
    .insert(projects)
    .values({ orgId: ORG_A, code, name: code, status, createdBy: "u" })
    .returning();
  return (row as NonNullable<typeof row>).id;
}

const act = (
  projectId: string,
  type: (typeof activities.$inferInsert)["type"],
  extra: Partial<typeof activities.$inferInsert> = {}
) =>
  db.insert(activities).values({
    orgId: ORG_A,
    projectId,
    type,
    actorId: "u",
    actorName: "U",
    createdAt: inWeek,
    ...extra,
  });

const rows = () => db.select().from(weeklyUpdates);

describe("generateWeeklyUpdates", () => {
  it("generator skips internal projects", async () => {
    const client = await project("P-1");
    const internal = await project("P-2");
    await db.update(projects).set({ kind: "internal" }).where(eq(projects.id, internal));
    await act(client, "file_uploaded");
    await act(internal, "file_uploaded");
    expect(await generateWeeklyUpdates(db, WEEK)).toBe(1);
    expect((await rows()).map((r) => r.projectId)).toEqual([client]);
  });

  it("marks a week without activity as empty and skips finished projects", async () => {
    await project("P-1");
    await project("P-2", "completed");
    expect(await generateWeeklyUpdates(db, WEEK)).toBe(1);
    const [row] = await rows();
    expect(row?.summaryClient).toMatchObject({ empty: true, tasks_done: 0, milestones: [] });
    expect(row?.summaryInternal).toMatchObject({ empty: true });
  });

  it("keeps internal activity out of the client summary", async () => {
    const p = await project("P-1");
    await act(p, "task_completed", { isInternal: true });
    await act(p, "task_completed", { isInternal: true });
    await act(p, "task_reopened", { isInternal: true });
    await act(p, "milestone_submitted", { payload: { title: "Desain" } });
    await act(p, "file_uploaded");
    await act(p, "task_completed", { createdAt: new Date("2026-11-30T00:00:00Z") });
    await generateWeeklyUpdates(db, WEEK);
    const [row] = await rows();
    expect(row?.summaryClient).toMatchObject({
      tasks_done: 0,
      files_added: 1,
      milestones: [{ title: "Desain", type: "milestone_submitted" }],
      empty: false,
    });
    expect(row?.summaryInternal).toMatchObject({ tasks_done: 1, files_added: 1 });
  });

  it("is idempotent: a second run keeps one row", async () => {
    const p = await project("P-1");
    await generateWeeklyUpdates(db, WEEK);
    await act(p, "file_uploaded");
    await generateWeeklyUpdates(db, WEEK);
    const all = await db.select().from(weeklyUpdates).where(eq(weeklyUpdates.projectId, p));
    expect(all).toHaveLength(1);
    expect(all[0]?.summaryClient).toMatchObject({ files_added: 1 });
  });

  it("previousMonday gives the Monday of the week before", () => {
    expect(previousMonday("2026-11-23")).toBe("2026-11-16");
    expect(previousMonday("2026-11-29")).toBe("2026-11-16");
  });
});
