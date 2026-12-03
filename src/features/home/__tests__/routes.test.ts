import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { activities, projectNotes, projects, weeklyUpdates } from "../../../db/schema/index.js";
import { generateWeeklyUpdates } from "../../updates/generator.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let viewer: string;
let other: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
    sub: "c-1",
    name: "Klien",
  });
  viewer = await tokenFor(issuer, ["project:view"], { sub: "v-1", name: "Viewer" });
  other = await tokenFor(issuer, ["project:view"], { orgId: ORG_B, sub: "o-1" });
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
const home = async (token: string) => (await call(token, "GET", "/v1/home")).json().data;

async function makeProject(code: string) {
  const p = (
    await call(pm, "POST", "/v1/projects", { code, name: `Proyek ${code}`, pm_name: "Rina" })
  ).json().data.id as string;
  await addMember(db, p, "c-1");
  await addMember(db, p, "v-1");
  const mk = async (title: string) =>
    (await call(pm, "POST", `/v1/projects/${p}/milestones`, { title })).json().data.id as string;
  return { p, mk };
}

async function submit(p: string, m: string) {
  const res = await call(pm, "POST", `/v1/projects/${p}/milestones/${m}/submit`, {});
  expect(res.statusCode).toBe(200);
}

describe("GET /v1/home", () => {
  it("fills awaiting only for approvers, oldest submission first, with the submitter", async () => {
    const { p, mk } = await makeProject("P-1");
    const m1 = await mk("Desain");
    const m2 = await mk("Build");
    await submit(p, m2);
    await submit(p, m1);
    await db.update(activities).set({ createdAt: new Date("2026-01-01T00:00:00Z") });
    const second = await db.query.activities.findMany({
      where: (a, { eq, and }) => and(eq(a.type, "milestone_submitted"), eq(a.milestoneId, m1)),
    });
    await db
      .update(activities)
      .set({ createdAt: new Date("2026-02-01T00:00:00Z") })
      .where(eq(activities.id, second[0]?.id as string));

    expect((await home(viewer)).awaiting).toEqual([]);
    const { awaiting } = await home(client);
    expect(awaiting.map((a: { milestone_title: string }) => a.milestone_title)).toEqual([
      "Build",
      "Desain",
    ]);
    expect(awaiting[0]).toMatchObject({
      project_id: p,
      project_name: "Proyek P-1",
      submitted_by_name: "Rina PM",
      due_date: null,
    });
    expect((await home(pm)).awaiting).toHaveLength(2);
  });

  it("excludes internal work from client counts and lists projects with mockup fields", async () => {
    const { p, mk } = await makeProject("P-1");
    const m = await mk("Desain");
    const add = async (extra: object) =>
      (
        await call(pm, "POST", `/v1/projects/${p}/milestones/${m}/tasks`, { title: "T", ...extra })
      ).json().data.id as string;
    const done = (t: string) =>
      call(pm, "PATCH", `/v1/projects/${p}/tasks/${t}/status`, { status: "done" });
    await done(await add({ is_internal: true }));
    await add({});
    await call(pm, "POST", `/v1/projects/${p}/notes`, { body: "Halo klien" });

    const c = await home(client);
    expect(c.insights).toMatchObject({
      tasks_done_week: 0,
      files_added_week: 0,
      active: 1,
      // No snapshot history yet: nothing to forecast, so nothing counts against the ratio.
      on_target: 0,
      forecastable: 0,
    });
    expect(c.projects[0]).toMatchObject({
      id: p,
      pm_name: "Rina",
      progress: 0,
      next_milestone: { title: "Desain", due_date: null },
      latest_note: { body: "Halo klien", can_edit: false },
      latest_update: null,
    });
    const t = await home(pm);
    expect(t.insights.tasks_done_week).toBe(1);
    // Progress is the client's number for staff too.
    expect(t.projects[0].progress).toBe(0);
  });

  it("orders open projects first and hides other orgs", async () => {
    const a = await makeProject("P-1");
    const b = await makeProject("P-2");
    await call(pm, "PATCH", `/v1/projects/${a.p}`, { status: "completed" });
    const [x] = await db
      .insert(projects)
      .values({ orgId: ORG_B, code: "X", name: "X", createdBy: "u" })
      .returning();
    await addMember(db, (x as { id: string }).id, "o-1", ORG_B);
    const ids = (await home(viewer)).projects.map((x: { id: string }) => x.id);
    expect(ids).toEqual([b.p, a.p]);
    expect((await home(other)).projects.map((x: { name: string }) => x.name)).toEqual(["X"]);
  });

  it("matches the unseen count of the activity feed", async () => {
    const { p } = await makeProject("P-1");
    expect((await call(viewer, "POST", `/v1/projects/${p}/seen`, {})).statusCode).toBe(200);
    await call(pm, "POST", `/v1/projects/${p}/notes`, { body: "Baru" });
    expect((await home(viewer)).projects[0].unseen_count).toBe(1);
    expect((await home(pm)).projects[0].unseen_count).toBe(0);
  });

  it("serves the latest weekly update with that week's notes and 404s foreign projects", async () => {
    const { p } = await makeProject("P-1");
    await call(pm, "POST", `/v1/projects/${p}/notes`, { body: "Minggu ini" });
    expect((await call(viewer, "GET", `/v1/projects/${p}/updates/latest`)).json().data).toBeNull();
    const week = "2026-11-16";
    const orgId = (await db.query.projects.findFirst())?.orgId as string;
    await db.insert(weeklyUpdates).values({
      orgId,
      projectId: p,
      weekStart: week,
      summaryClient: {
        empty: true,
        tasks_done: 0,
        files_added: 0,
        milestones: [],
        progress: 0,
        progress_delta: null,
        forecast: null,
      },
      summaryInternal: {
        empty: false,
        tasks_done: 3,
        files_added: 0,
        milestones: [],
        progress: 0,
        progress_delta: null,
        forecast: null,
      },
    });
    await db.update(projectNotes).set({ createdAt: new Date("2026-11-18T04:00:00Z") });
    const asViewer = (await call(viewer, "GET", `/v1/projects/${p}/updates/latest`)).json().data;
    expect(asViewer.summary.empty).toBe(true);
    expect(asViewer.notes).toHaveLength(1);
    const asPm = (await call(pm, "GET", `/v1/projects/${p}/updates/latest`)).json().data;
    expect(asPm.summary.tasks_done).toBe(3);
    expect((await home(viewer)).projects[0].latest_update.week_start).toBe(week);
    expect((await call(other, "GET", `/v1/projects/${p}/updates/latest`)).statusCode).toBe(404);
    expect(await generateWeeklyUpdates(db, week)).toBe(1);
  });
});
