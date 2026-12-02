import type { DevIssuer } from "@mono/server-kit/dev";
import { asc } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { activities } from "../../../db/schema/index.js";

const presigner = {
  stat: async () => ({ size: 10, contentType: "application/pdf" }),
  presignDownload: async () => ({ url: "https://s3.test/x", expires_in: 300 }),
} as unknown as Presigner;

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], {
    sub: "pm-1",
    name: "Rina PM",
  });
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
    sub: "c-1",
    name: "Klien Satu",
  });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer()),
    db,
    closeDb: test.close,
    presigner,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const call = (
  token: string,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  payload?: Record<string, unknown>
) => app.inject({ method, url, headers: bearer(token), payload });

const rows = () => db.select().from(activities).orderBy(asc(activities.createdAt));

async function setup(taskExtra: Record<string, unknown> = {}) {
  const p = (await call(pm, "POST", "/v1/projects", { code: "P-1", name: "P" })).json().data.id;
  const m = (await call(pm, "POST", `/v1/projects/${p}/milestones`, { title: "M" })).json().data.id;
  const t = (
    await call(pm, "POST", `/v1/projects/${p}/milestones/${m}/tasks`, {
      title: "T",
      ...taskExtra,
    })
  ).json().data.id;
  await addMember(db, p, "c-1");
  return { p, m, t };
}

describe("activity recording", () => {
  it("completing a task records task_completed once", async () => {
    const { p, m, t } = await setup();
    const url = `/v1/projects/${p}/tasks/${t}/status`;
    await call(pm, "PATCH", url, { status: "done" });
    await call(pm, "PATCH", url, { status: "done" });
    await call(pm, "PATCH", `/v1/projects/${p}/tasks/${t}`, { status: "done" });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      type: "task_completed",
      actorId: "pm-1",
      actorName: "Rina PM",
      actorRole: "Project Manager",
      projectId: p,
      milestoneId: m,
      isInternal: false,
      payload: { task_id: t, title: "T", milestone_title: "M" },
    });
  });

  it("reopening records task_reopened", async () => {
    const { p, t } = await setup();
    await call(pm, "PATCH", `/v1/projects/${p}/tasks/${t}`, { status: "done" });
    await call(pm, "PATCH", `/v1/projects/${p}/tasks/${t}`, { status: "todo" });
    const all = await rows();
    expect(all.map((r) => r.type)).toEqual(["task_completed", "task_reopened"]);
    expect(all[1]?.payload).toMatchObject({ milestone_title: "M" });
  });

  it("internal task completion is recorded as internal", async () => {
    const { p, t } = await setup({ is_internal: true });
    await call(pm, "PATCH", `/v1/projects/${p}/tasks/${t}/status`, {
      status: "done",
    });
    expect((await rows())[0]).toMatchObject({
      type: "task_completed",
      isInternal: true,
    });
  });

  it("submit/approve/request_changes record their types", async () => {
    const { p, m } = await setup();
    const base = `/v1/projects/${p}/milestones/${m}`;
    await call(pm, "PATCH", base, { status: "in_progress" });
    await call(pm, "POST", `${base}/submit`, {});
    await call(client, "POST", `${base}/request-changes`, { note: "Perbaiki" });
    await call(pm, "POST", `${base}/submit`, {});
    await call(client, "POST", `${base}/approve`, {});
    const all = await rows();
    expect(all.map((r) => r.type)).toEqual([
      "milestone_started",
      "milestone_submitted",
      "milestone_changes_requested",
      "milestone_submitted",
      "milestone_approved",
    ]);
    expect(all[2]).toMatchObject({
      milestoneId: m,
      actorName: "Klien Satu",
      actorRole: "Klien",
      payload: { title: "M", note: "Perbaiki" },
    });
  });

  it("commit records file_uploaded with the file's internal flag", async () => {
    const { p } = await setup();
    const res = await call(pm, "POST", `/v1/projects/${p}/attachments`, {
      upload_uuid: "u1",
      s3_key: "uploads/u1/a.pdf",
      file_name: "a.pdf",
      is_internal: true,
    });
    expect(res.statusCode).toBe(201);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      type: "file_uploaded",
      isInternal: true,
      payload: { attachment_id: res.json().data.id, file_name: "a.pdf" },
    });
  });

  it("project update records one row per changed field", async () => {
    const { p } = await setup();
    await call(pm, "PATCH", `/v1/projects/${p}`, {
      status: "in_progress",
      health: "at_risk",
      target_date: "2026-12-31",
      name: "Baru",
    });
    const first = await rows();
    expect(first.map((r) => r.type).sort()).toEqual(
      ["project_health_changed", "project_status_changed", "target_date_changed"].sort()
    );
    expect(first.find((r) => r.type === "target_date_changed")?.payload).toEqual({
      from: null,
      to: "2026-12-31",
    });
    await call(pm, "PATCH", `/v1/projects/${p}`, {
      health: "at_risk",
      name: "Lagi",
    });
    expect(await rows()).toHaveLength(3);
  });

  it("create, delete and reorder record nothing", async () => {
    const { p, m, t } = await setup();
    const m2 = (await call(pm, "POST", `/v1/projects/${p}/milestones`, { title: "M2" })).json().data
      .id;
    await call(pm, "PUT", `/v1/projects/${p}/milestones/order`, {
      ids: [m2, m],
    });
    await call(pm, "DELETE", `/v1/projects/${p}/tasks/${t}`);
    await call(pm, "DELETE", `/v1/projects/${p}/milestones/${m2}`);
    expect(await rows()).toHaveLength(0);
  });
});
