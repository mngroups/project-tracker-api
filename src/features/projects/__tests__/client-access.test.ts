import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { activities, projectViews } from "../../../db/schema/index.js";
import { createProjectsRepository } from "../repository.js";

const presigner = {
  stat: async () => ({ size: 10, contentType: "application/pdf" }),
  presignDownload: async (p: { key: string }) => ({
    url: `https://s3.test/${p.key}`,
    expires_in: 300,
  }),
} as unknown as Presigner;

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let close: () => Promise<void>;
let pm: string;
let client: string;
let marketing: string;
let otherOrgClient: string;

type Ids = { p: string; m: string; t: string; internalT: string; n: string; a: string };
let A: Ids;
let B: Ids;

const CLIENT_PERMS = [
  "project:view",
  "project.milestone:approve",
  "project.task:update",
  "project.attachment:upload",
];

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  client = await tokenFor(issuer, CLIENT_PERMS, { sub: "c-1", name: "Klien" });
  marketing = await tokenFor(issuer, ["project:view", "project.intake:manage"], {
    sub: "mk-1",
    name: "Mira",
  });
  otherOrgClient = await tokenFor(issuer, CLIENT_PERMS, { sub: "c-1", orgId: ORG_B });
});
afterAll(() => issuer.app.close());

const call = (
  token: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: object
) => app.inject({ method, url, headers: bearer(token), payload });

async function build(code: string): Promise<Ids> {
  const p = (await call(pm, "POST", "/v1/projects", { code, name: `Proyek ${code}` })).json().data
    .id;
  const m = (await call(pm, "POST", `/v1/projects/${p}/milestones`, { title: "M" })).json().data.id;
  const task = (body: object) =>
    call(pm, "POST", `/v1/projects/${p}/milestones/${m}/tasks`, body).then((r) => r.json().data.id);
  const t = await task({ title: "T" });
  const internalT = await task({ title: "Internal", is_internal: true });
  const n = (await call(pm, "POST", `/v1/projects/${p}/notes`, { body: "catatan" })).json().data.id;
  await call(pm, "POST", `/v1/projects/${p}/milestones/${m}/submit`, {});
  const a = (
    await call(pm, "POST", `/v1/projects/${p}/attachments`, {
      upload_uuid: "u1",
      s3_key: `uploads/u1/${code}.pdf`,
      file_name: "a.pdf",
    })
  ).json().data.id;
  return { p, m, t, internalT, n, a };
}

beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  close = test.close;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: close, presigner });
  A = await build("A");
  B = await build("B");
  await addMember(db, A.p, "c-1");
});
afterEach(() => app.close());

const ids = (res: { json(): { data: { items: { id: string }[] } } }) =>
  res.json().data.items.map((i) => i.id);

describe("member scope: a client sees only projects they belong to", () => {
  it("lists, summarises and shows home for A only", async () => {
    expect(ids(await call(client, "GET", "/v1/projects"))).toEqual([A.p]);
    expect((await call(client, "GET", "/v1/projects?search=B")).json().data.total).toBe(0);
    const summary = (await call(client, "GET", "/v1/projects/summary")).json().data;
    expect(summary).toMatchObject({ total: 1, awaiting_approval: 1 });
    const home = (await call(client, "GET", "/v1/home")).json().data;
    expect(home.projects.map((p: { id: string }) => p.id)).toEqual([A.p]);
    expect(home.awaiting.map((a: { project_id: string }) => a.project_id)).toEqual([A.p]);
    expect(home.insights.active).toBe(1);
    expect(ids(await call(pm, "GET", "/v1/projects")).sort()).toEqual([A.p, B.p].sort());
  });

  it("excludes B from notifications, unseen counts and the home aggregates", async () => {
    for (const p of [A.p, B.p]) await call(client, "POST", `/v1/projects/${p}/seen`, {});
    await db.update(projectViews).set({ lastSeenAt: new Date(Date.now() - 3_600_000) });
    const notifications = (await call(client, "GET", "/v1/notifications")).json().data;
    expect(notifications.awaiting.map((a: { project_id: string }) => a.project_id)).toEqual([A.p]);
    expect(notifications.items.length).toBeGreaterThan(0);
    for (const i of notifications.items) expect(i.project_id).toBe(A.p);
    const unseen = (await call(client, "GET", "/v1/activities/unseen")).json().data.items;
    expect(unseen.every((u: { project_id: string }) => u.project_id === A.p)).toBe(true);
    const counts = await db.select().from(activities);
    expect(counts.some((c) => c.projectId === B.p)).toBe(true);
    const home = (await call(client, "GET", "/v1/home")).json().data;
    expect(home.insights.files_added_week).toBe(1);
  });

  it("answers 404 for B's detail, feed, insights, updates, notes and seen", async () => {
    const base = `/v1/projects/${B.p}`;
    for (const url of [
      base,
      `${base}/activities`,
      `${base}/insights`,
      `${base}/updates/latest`,
      `${base}/notes`,
      `${base}/attachments`,
    ]) {
      expect((await call(client, "GET", url)).statusCode, url).toBe(404);
    }
    expect((await call(client, "POST", `${base}/seen`, {})).statusCode).toBe(404);
    // Note writes need project:manage (org scope), so a client is refused before any lookup.
    expect((await call(client, "POST", `${base}/notes`, { body: "x" })).statusCode).toBe(403);
    // A stays reachable.
    expect((await call(client, "GET", `/v1/projects/${A.p}`)).statusCode).toBe(200);
    expect((await call(client, "GET", `/v1/projects/${A.p}/insights`)).statusCode).toBe(200);
  });

  it("answers 404 for B's milestone decisions, task status and attachments", async () => {
    const base = `/v1/projects/${B.p}`;
    for (const action of ["approve", "request-changes"]) {
      const res = await call(client, "POST", `${base}/milestones/${B.m}/${action}`, { note: "x" });
      expect(res.statusCode, action).toBe(404);
    }
    expect(
      (await call(client, "PATCH", `${base}/tasks/${B.t}/status`, { status: "done" })).statusCode
    ).toBe(404);
    expect((await call(client, "GET", `${base}/attachments/${B.a}/download`)).statusCode).toBe(404);
    const commit = await call(client, "POST", `${base}/attachments`, {
      upload_uuid: "u9",
      s3_key: "uploads/u9/z.pdf",
      file_name: "z.pdf",
    });
    expect(commit.statusCode).toBe(404);
    expect((await call(client, "DELETE", `${base}/attachments/${B.a}`)).statusCode).toBe(404);
    // B's milestone stayed untouched.
    const detail = (await call(pm, "GET", base)).json().data;
    expect(detail.milestones[0].status).toBe("awaiting_approval");
    expect(detail.milestones[0].tasks.find((t: { id: string }) => t.id === B.t).status).toBe(
      "todo"
    );
  });

  it("lets the client decide on A", async () => {
    const res = await call(client, "POST", `/v1/projects/${A.p}/milestones/${A.m}/approve`, {});
    expect(res.statusCode).toBe(200);
    expect(
      (await call(client, "GET", `/v1/projects/${A.p}/attachments/${A.a}/download`)).statusCode
    ).toBe(200);
  });

  it("seen-all marks only the member's projects", async () => {
    expect((await call(client, "POST", "/v1/activities/seen", {})).statusCode).toBe(200);
    const views = await db.select().from(projectViews);
    expect(views.map((v) => v.projectId)).toEqual([A.p]);
  });

  it("does not hide internal tasks any less than before", async () => {
    const detail = (await call(client, "GET", `/v1/projects/${A.p}`)).json().data;
    const taskIds = detail.milestones[0].tasks.map((t: { id: string }) => t.id);
    expect(taskIds).toEqual([A.t]);
  });

  it("sees nothing after removal, and a member of another org's project gets nothing", async () => {
    const repo = createProjectsRepository(db);
    expect(await repo.removeMember(ORG_A, A.p, "c-1")).toBe(true);
    expect(ids(await call(client, "GET", "/v1/projects"))).toEqual([]);
    expect((await call(client, "GET", `/v1/projects/${A.p}`)).statusCode).toBe(404);
    // Same user id, other org: a membership row in org A grants nothing in org B.
    await addMember(db, A.p, "c-1");
    expect(ids(await call(otherOrgClient, "GET", "/v1/projects"))).toEqual([]);
    expect((await call(otherOrgClient, "GET", `/v1/projects/${A.p}`)).statusCode).toBe(404);
  });

  it("ignores a membership row whose org does not match the caller's", async () => {
    await addMember(db, B.p, "c-1", ORG_B);
    expect((await call(client, "GET", `/v1/projects/${B.p}`)).statusCode).toBe(404);
    expect(ids(await call(client, "GET", "/v1/projects"))).toEqual([A.p]);
  });
});

describe("org scope", () => {
  it("lets Marketing see every project but no internal tasks", async () => {
    expect(ids(await call(marketing, "GET", "/v1/projects")).sort()).toEqual([A.p, B.p].sort());
    const detail = (await call(marketing, "GET", `/v1/projects/${B.p}`)).json().data;
    expect(detail.milestones[0].tasks.map((t: { id: string }) => t.id)).toEqual([B.t]);
    expect((await call(marketing, "GET", "/v1/home")).json().data.projects).toHaveLength(2);
    expect((await call(marketing, "GET", `/v1/projects/${B.p}/insights`)).statusCode).toBe(200);
  });

  it("keeps the PM seeing everything, internal tasks included", async () => {
    const detail = (await call(pm, "GET", `/v1/projects/${B.p}`)).json().data;
    expect(detail.milestones[0].tasks).toHaveLength(2);
  });

  it("does not leak another org's projects to a PM or to a member", async () => {
    const otherPm = await tokenFor(issuer, ["project:all"], { orgId: ORG_B });
    expect(ids(await call(otherPm, "GET", "/v1/projects"))).toEqual([]);
    expect((await call(otherPm, "GET", `/v1/projects/${A.p}`)).statusCode).toBe(404);
  });
});

describe("members routes", () => {
  it("lists and removes members, manage only", async () => {
    await addMember(db, A.p, "c-2");
    await addMember(db, A.p, "c-2"); // idempotent
    const list = await call(pm, "GET", `/v1/projects/${A.p}/members`);
    expect(list.statusCode).toBe(200);
    expect(
      list
        .json()
        .data.map((m: { user_id: string }) => m.user_id)
        .sort()
    ).toEqual(["c-1", "c-2"]);
    expect(list.json().data[0]).toEqual({
      user_id: "c-1",
      name: "c-1",
      email: "c-1@example.test",
      added_at: expect.any(String),
    });
    expect((await call(client, "GET", `/v1/projects/${A.p}/members`)).statusCode).toBe(403);
    expect((await call(marketing, "GET", `/v1/projects/${A.p}/members`)).statusCode).toBe(403);
    expect((await call(client, "DELETE", `/v1/projects/${A.p}/members/c-2`)).statusCode).toBe(403);

    expect((await call(pm, "DELETE", `/v1/projects/${A.p}/members/c-2`)).statusCode).toBe(200);
    expect((await call(pm, "DELETE", `/v1/projects/${A.p}/members/c-2`)).statusCode).toBe(404);
    expect((await call(pm, "GET", `/v1/projects/${B.p}/members`)).json().data).toEqual([]);
    const otherPm = await tokenFor(issuer, ["project:all"], { orgId: ORG_B });
    expect((await call(otherPm, "GET", `/v1/projects/${A.p}/members`)).statusCode).toBe(404);
    expect((await call(otherPm, "DELETE", `/v1/projects/${A.p}/members/c-1`)).statusCode).toBe(404);
  });
});
