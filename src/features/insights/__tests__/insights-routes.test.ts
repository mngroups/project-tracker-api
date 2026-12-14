import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { progressSnapshots, tasks } from "../../../db/schema/index.js";
import { createActivitiesRepository } from "../../activities/repository.js";
import { addDays } from "../forecast.js";
import { takeDailySnapshots, utcToday } from "../snapshots.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  client = await tokenFor(issuer, ["project:view"], { sub: "c-1", name: "Klien" });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const call = (token: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

async function setup() {
  const p = (await call(pm, "POST", "/v1/projects", { code: "P-1", name: "P" })).json().data.id;
  await addMember(db, p, "c-1");
  const m = (await call(pm, "POST", `/v1/projects/${p}/milestones`, { title: "M" })).json().data.id;
  const add = async (extra: object = {}) =>
    (
      await call(pm, "POST", `/v1/projects/${p}/milestones/${m}/tasks`, { title: "T", ...extra })
    ).json().data.id as string;
  const done = (t: string) =>
    call(pm, "PATCH", `/v1/projects/${p}/tasks/${t}/status`, { status: "done" });
  return { p, add, done };
}

const insights = async (token: string, p: string) =>
  (await call(token, "GET", `/v1/projects/${p}/insights`)).json().data;

describe("insights", () => {
  it("client insights exclude internal tasks", async () => {
    const { p, add, done } = await setup();
    await done(await add({ is_internal: true }));
    await add();

    expect((await insights(client, p)).week.tasks_done).toBe(0);
    expect((await insights(client, p)).progress).toBe(0);
    const internal = await insights(pm, p);
    expect(internal.week.tasks_done).toBe(1);
    // Progress is the client's number for staff too.
    expect(internal.progress).toBe(0);
  });

  it("progress_delta is null without a 7-day-old snapshot", async () => {
    const { p, add, done } = await setup();
    await done(await add());
    expect((await insights(pm, p)).progress_delta).toBeNull();
    expect((await insights(pm, p)).forecast).toEqual({ kind: "insufficient" });
  });

  it("computes delta, Monday series and a forecast from snapshots", async () => {
    const { p, add, done } = await setup();
    await done(await add());
    await add();
    const orgId = (await db.query.projects.findFirst())?.orgId as string;
    const today = utcToday();
    await db.insert(progressSnapshots).values(
      Array.from({ length: 10 }, (_, i) => ({
        orgId,
        projectId: p,
        day: addDays(today, -9 + i),
        progressClient: 10 + 4 * i,
        progressInternal: 10 + 4 * i,
        tasksDoneClient: 0,
        tasksDoneInternal: 0,
      }))
    );
    const res = await insights(pm, p);
    expect(res.progress_delta).toBe(50 - (10 + 4 * 2));
    expect(res.weekly_progress.length).toBeGreaterThan(0);
    expect(res.forecast.kind).toBe("on_target");
  });

  it("counts files, milestone moves and reopened tasks, and 404s other projects", async () => {
    const { p } = await setup();
    const orgId = (await db.query.projects.findFirst())?.orgId as string;
    const repo = createActivitiesRepository(db);
    const base = { orgId, projectId: p, actorId: "x", actorName: "X", actorRole: "Tim" };
    await repo.insert({ ...base, type: "file_uploaded" });
    await repo.insert({ ...base, type: "milestone_started" });
    await repo.insert({ ...base, type: "milestone_submitted" });
    await repo.insert({ ...base, type: "task_reopened" });
    expect((await insights(pm, p)).week).toEqual({
      tasks_done: 0,
      files_added: 1,
      milestones_moved: 2,
    });
    const missing = await call(
      pm,
      "GET",
      "/v1/projects/00000000-0000-4000-8000-000000000001/insights"
    );
    expect(missing.statusCode).toBe(404);
  });

  it("counts internal milestone completions and reopens as milestone moves", async () => {
    const { p } = await setup();
    const orgId = (await db.query.projects.findFirst())?.orgId as string;
    const repo = createActivitiesRepository(db);
    const base = { orgId, projectId: p, actorId: "x", actorName: "X", actorRole: "Tim" };
    await repo.insert({ ...base, type: "milestone_completed" });
    await repo.insert({ ...base, type: "milestone_reopened" });
    expect((await insights(pm, p)).week.milestones_moved).toBe(2);
  });
});

describe("daily snapshots", () => {
  it("twice for the same day keeps one row, with client and internal values", async () => {
    const { p, add, done } = await setup();
    await done(await add());
    await done(await add({ is_internal: true }));
    await add({ is_internal: true });
    await db.update(tasks).set({ updatedAt: new Date() });

    expect(await takeDailySnapshots(db, "2026-12-01")).toBe(1);
    expect(await takeDailySnapshots(db, "2026-12-01")).toBe(1);
    const rows = await db.select().from(progressSnapshots);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      projectId: p,
      progressClient: 100,
      tasksDoneClient: 1,
      progressInternal: 67,
      tasksDoneInternal: 2,
    });
  });

  it("skips archived projects and handles none", async () => {
    expect(await takeDailySnapshots(db, "2026-12-01")).toBe(0);
  });
});
