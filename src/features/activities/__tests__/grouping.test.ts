import type { ActivityRow } from "../../../db/schema/index.js";
import { groupActivities } from "../grouping.js";

const T0 = Date.parse("2026-11-20T10:00:00Z");
let n = 0;
function row(minutesAgo: number, over: Partial<ActivityRow> = {}): ActivityRow {
  n += 1;
  return {
    id: `a-${n}`,
    orgId: "o",
    projectId: "p",
    milestoneId: "m1",
    type: "task_completed",
    actorId: "u1",
    actorName: "Rina",
    actorRole: "Project Manager",
    isInternal: false,
    payload: { n },
    createdAt: new Date(T0 - minutesAgo * 60_000),
    ...over,
  };
}

describe("groupActivities", () => {
  it("merges 4 completions by one actor in one milestone within 60 minutes", () => {
    const rows = [row(0), row(5), row(20), row(50)];
    const items = groupActivities(rows);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: rows[0]?.id,
      count: 4,
      created_at: rows[0]?.createdAt.toISOString(),
      actor_id: "u1",
      actor_role: "Project Manager",
    });
    expect(items[0]?.children.map((c) => c.id)).toEqual(rows.map((r) => r.id));
  });

  it("breaks the group when a different actor is in between", () => {
    const items = groupActivities([row(0), row(5, { actorId: "u2" }), row(10)]);
    expect(items.map((i) => i.count)).toEqual([1, 1, 1]);
  });

  it("splits when more than 60 minutes from the group's newest row", () => {
    expect(groupActivities([row(0), row(61)]).map((i) => i.count)).toEqual([1, 1]);
    expect(groupActivities([row(0), row(60)]).map((i) => i.count)).toEqual([2]);
  });

  it("does not merge across milestones", () => {
    expect(groupActivities([row(0), row(1, { milestoneId: "m2" })])).toHaveLength(2);
  });

  it("never groups other types", () => {
    const items = groupActivities([
      row(0, { type: "file_uploaded" }),
      row(1, { type: "file_uploaded" }),
    ]);
    expect(items.map((i) => i.count)).toEqual([1, 1]);
    expect(items[0]?.children).toEqual([]);
  });
});
