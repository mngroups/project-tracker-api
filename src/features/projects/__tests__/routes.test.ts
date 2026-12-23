import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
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
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { milestones, tasks } from "../../../db/schema/index.js";
import { projectCodeYear } from "../repository.js";
import { PLAYBOOK_TEMPLATES } from "../templates.generated.js";

// Copies of the FE contract (spec "API" section; Task 8 defines the same shapes).
const feTask = z.object({
  id: z.string(),
  milestone_id: z.string(),
  title: z.string(),
  status: z.enum(["todo", "in_progress", "done"]),
  assignee_name: z.string().nullable(),
  due_date: z.string().nullable(),
  position: z.number(),
  is_internal: z.boolean(),
});
const feMilestone = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  position: z.number(),
  due_date: z.string().nullable(),
  status: z.enum(["pending", "in_progress", "awaiting_approval", "approved", "changes_requested"]),
  progress: z.number(),
  decided_by_name: z.string().nullable(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  tasks: z.array(feTask),
});
const feListItem = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  status: z.enum(["planning", "in_progress", "on_hold", "completed", "cancelled"]),
  health: z.enum(["on_track", "at_risk", "off_track"]),
  start_date: z.string().nullable(),
  target_date: z.string().nullable(),
  progress: z.number(),
  is_overdue: z.boolean(),
  milestone_count: z.number(),
  milestone_done_count: z.number(),
  awaiting_approval_count: z.number(),
  pm_name: z.string().nullable(),
  pm_email: z.string().nullable(),
  pm_phone: z.string().nullable(),
  updated_at: z.string(),
});
const feProject = feListItem.extend({
  description: z.string(),
  completed_at: z.string().nullable(),
  milestones: z.array(feMilestone),
});
const feList = z.object({ items: z.array(feListItem), total: z.number() });
const feSummary = z.object({
  total: z.number(),
  on_track: z.number(),
  at_risk: z.number(),
  off_track: z.number(),
  completed: z.number(),
  awaiting_approval: z.number(),
});

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let otherOrgPm: string;
let noOrg: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"]);
  otherOrgPm = await tokenFor(issuer, ["project:all"], { orgId: ORG_B });
  noOrg = await tokenFor(issuer, ["project:all"], { orgId: null });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const create = (token: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/v1/projects", headers: bearer(token), payload });
const get = (token: string, url: string) => app.inject({ url, headers: bearer(token) });
const patch = (token: string, id: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: `/v1/projects/${id}`, headers: bearer(token), payload });

async function makeProject(payload: Record<string, unknown> = {}): Promise<string> {
  const res = await create(pm, { name: "Website", ...payload });
  await addMember(db, res.json().data.id, "user-1");
  return res.json().data.id;
}

describe("projects routes", () => {
  it("creates a project with defaults in the FE's shape", async () => {
    const res = await create(pm, { name: "Website" });
    expect(res.statusCode).toBe(201);
    const data = feProject.parse(res.json().data);
    expect(data).toMatchObject({
      status: "planning",
      health: "on_track",
      progress: 0,
      milestones: [],
      is_overdue: false,
      completed_at: null,
    });
  });

  it("stores the PM name: returned in detail and list, patched, blanked to null, max 100", async () => {
    const id = await makeProject({ pm_name: "  Rina Novita  " });
    expect((await get(pm, `/v1/projects/${id}`)).json().data.pm_name).toBe("Rina Novita");
    expect(feList.parse((await get(pm, "/v1/projects")).json().data).items[0]?.pm_name).toBe(
      "Rina Novita"
    );
    expect((await patch(pm, id, { pm_name: "Budi" })).json().data.pm_name).toBe("Budi");
    expect((await patch(pm, id, { pm_name: "" })).json().data.pm_name).toBeNull();
    await patch(pm, id, { pm_name: "Budi" });
    expect((await patch(pm, id, { pm_name: null })).json().data.pm_name).toBeNull();
    expect((await patch(pm, id, { pm_name: "x".repeat(101) })).statusCode).toBe(422);
    expect((await create(pm, { name: "n", pm_name: "" })).json().data.pm_name).toBeNull();
    expect((await create(pm, { name: "n" })).json().data.pm_name).toBeNull();
  });

  it("stores the PM contact: phone normalised to international digits, blanks to null", async () => {
    const id = await makeProject({ pm_email: "rina@flowkind.id", pm_phone: "0812-3456-7890" });
    const data = (await get(pm, `/v1/projects/${id}`)).json().data;
    expect(data).toMatchObject({ pm_email: "rina@flowkind.id", pm_phone: "6281234567890" });
    expect((await patch(pm, id, { pm_phone: "+62 811 222 333" })).json().data.pm_phone).toBe(
      "62811222333"
    );
    expect((await patch(pm, id, { pm_email: "", pm_phone: "" })).json().data).toMatchObject({
      pm_email: null,
      pm_phone: null,
    });
    expect((await patch(pm, id, { pm_email: "bukan-email" })).statusCode).toBe(422);
    expect((await patch(pm, id, { pm_phone: "12" })).statusCode).toBe(422);
  });

  it("numbers codes per org and year and ignores a code sent by the caller", async () => {
    const year = projectCodeYear(new Date());
    const first = (await create(pm, { name: "Satu", code: "MANUAL" })).json().data;
    expect(first.code).toBe(`PRJ-${year}-001`);
    expect((await create(pm, { name: "Dua" })).json().data.code).toBe(`PRJ-${year}-002`);
    expect((await create(otherOrgPm, { name: "Lain" })).json().data.code).toBe(`PRJ-${year}-001`);
    // A code is fixed once given: an update ignores it.
    const res = await patch(pm, first.id, { code: "X", name: "Satu lagi" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ code: `PRJ-${year}-001`, name: "Satu lagi" });
  });

  it("rejects a target before the start with 422", async () => {
    const bad = await create(pm, {
      name: "x",
      start_date: "2026-05-02",
      target_date: "2026-05-01",
    });
    expect(bad.statusCode).toBe(422);
    const id = await makeProject({ start_date: "2026-05-02" });
    expect((await patch(pm, id, { target_date: "2026-05-01" })).statusCode).toBe(422);
  });

  it("lists the built-in templates to managers only", async () => {
    const res = await get(pm, "/v1/project-templates");
    expect(res.statusCode).toBe(200);
    const app_ = res.json().data.find((t: { id: string }) => t.id === "pengembangan-aplikasi");
    expect(app_.milestones.map((m: { title: string }) => m.title)).toEqual([
      "Discovery",
      "Desain UI & Prototipe",
      "Pengembangan",
      "Uji & Peluncuran",
    ]);
    expect(app_.milestones[0].task_count).toBe(4);
    expect((await get(client, "/v1/project-templates")).statusCode).toBe(403);
  });

  it("copies a template's milestones and tasks into a new project", async () => {
    const res = await create(pm, { name: "Portal", template_id: "website" });
    expect(res.statusCode).toBe(201);
    const data = feProject.parse(res.json().data);
    expect(data.milestones.map((m) => [m.title, m.position, m.status, m.due_date])).toEqual([
      ["Perencanaan", 0, "pending", null],
      ["Desain", 1, "pending", null],
      ["Pengembangan & Konten", 2, "pending", null],
      ["Peluncuran", 3, "pending", null],
    ]);
    const dev = data.milestones[2];
    expect(dev?.description).toBe("Membangun halaman dan mengisi konten.");
    expect(dev?.tasks.map((t) => [t.title, t.position, t.status, t.is_internal])).toEqual([
      ["Pengembangan halaman", 0, "todo", false],
      ["Input konten", 1, "todo", false],
      ["Optimasi SEO dasar", 2, "todo", false],
      ["Uji kecepatan dan tampilan mobile", 3, "todo", true],
    ]);
    // Template rows are scoped like any other: the client never sees the internal ones.
    await addMember(db, data.id, "user-1");
    const seen = (await get(client, `/v1/projects/${data.id}`)).json().data;
    expect(seen.milestones[2].tasks).toHaveLength(3);
  });

  it("creates an Omza setup project with every playbook task internal", async () => {
    const res = await create(pm, { name: "Toko Kopi", template_id: "omza-mulai" });
    expect(res.statusCode).toBe(201);
    const data = feProject.parse(res.json().data);
    const template = PLAYBOOK_TEMPLATES.find((t) => t.id === "omza-mulai");
    expect(data.milestones.map((m) => m.title)).toEqual(template?.milestones.map((m) => m.title));
    const all = data.milestones.flatMap((m) => m.tasks);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((t) => t.is_internal)).toBe(true);
  });

  it("rejects an unknown template and leaves nothing behind", async () => {
    expect((await create(pm, { name: "x", template_id: "nope" })).statusCode).toBe(422);
    expect(await db.select().from(milestones)).toHaveLength(0);
    expect(await db.select().from(tasks)).toHaveLength(0);
  });

  it("forbids clients from managing and users without an org from anything", async () => {
    expect((await create(client, { name: "x" })).statusCode).toBe(403);
    expect((await get(noOrg, "/v1/projects")).statusCode).toBe(403);
    expect((await app.inject({ url: "/v1/projects" })).statusCode).toBe(401);
  });

  it("isolates organisations: another org gets 404 and an empty list", async () => {
    const id = await makeProject();
    expect((await get(otherOrgPm, `/v1/projects/${id}`)).statusCode).toBe(404);
    expect((await patch(otherOrgPm, id, { name: "x" })).statusCode).toBe(404);
    const del = await app.inject({
      method: "DELETE",
      url: `/v1/projects/${id}`,
      headers: bearer(otherOrgPm),
    });
    expect(del.statusCode).toBe(404);
    expect(del.json().message).toBe("Data tidak ditemukan");
    expect((await get(otherOrgPm, "/v1/projects")).json().data.total).toBe(0);
    expect((await get(otherOrgPm, "/v1/projects/summary")).json().data.total).toBe(0);
    // The owner still sees it, untouched.
    expect((await get(pm, `/v1/projects/${id}`)).json().data.name).toBe("Website");
  });

  it("rejects a malformed id with 422", async () => {
    expect((await get(pm, "/v1/projects/not-a-uuid")).statusCode).toBe(422);
  });

  it("never leaks internal tasks to a client; progress is the client's number for everyone", async () => {
    const id = await makeProject();
    const [m] = await db
      .insert(milestones)
      .values({ orgId: ORG_A, projectId: id, title: "M1", position: 0 })
      .returning();
    const base = { orgId: ORG_A, projectId: id, milestoneId: m?.id as string };
    await db.insert(tasks).values([
      { ...base, title: "Publik", status: "done", position: 0 },
      { ...base, title: "Rahasia", status: "todo", position: 1, isInternal: true },
    ]);

    const staff = feProject.parse((await get(pm, `/v1/projects/${id}`)).json().data);
    expect(staff.progress).toBe(100);
    expect(staff.milestones[0]?.progress).toBe(100);
    expect(staff.milestones[0]?.tasks).toHaveLength(2);

    const seen = feProject.parse((await get(client, `/v1/projects/${id}`)).json().data);
    expect(seen.progress).toBe(100);
    expect(seen.milestones[0]?.progress).toBe(100);
    expect(seen.milestones[0]?.tasks).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain("Rahasia");

    expect(feList.parse((await get(pm, "/v1/projects")).json().data).items[0]?.progress).toBe(100);
    expect(feList.parse((await get(client, "/v1/projects")).json().data).items[0]?.progress).toBe(
      100
    );
  });

  it("sets completed_at on completion and clears it otherwise", async () => {
    const id = await makeProject();
    const done = (await patch(pm, id, { status: "completed" })).json().data;
    expect(new Date(done.completed_at).toISOString()).toBe(done.completed_at);
    const back = (await patch(pm, id, { status: "in_progress" })).json().data;
    expect(back.completed_at).toBeNull();
  });

  it("archives on DELETE: gone from list and detail", async () => {
    const id = await makeProject();
    const del = await app.inject({
      method: "DELETE",
      url: `/v1/projects/${id}`,
      headers: bearer(pm),
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().data).toBeNull();
    expect((await get(pm, "/v1/projects")).json().data.total).toBe(0);
    expect((await get(pm, `/v1/projects/${id}`)).statusCode).toBe(404);
    expect((await get(pm, "/v1/projects/summary")).json().data.total).toBe(0);
  });

  it("searches by code or name, filters by health and status, and paginates", async () => {
    await makeProject({ name: "Website" });
    await makeProject({ name: "Aplikasi", health: "at_risk" });
    const names = async (q: string) =>
      feList.parse((await get(pm, `/v1/projects${q}`)).json().data).items.map((i) => i.name);
    expect(await names(`?search=${projectCodeYear(new Date())}-001`)).toEqual(["Website"]);
    expect(await names("?search=aplik")).toEqual(["Aplikasi"]);
    expect(await names("?health=at_risk")).toEqual(["Aplikasi"]);
    expect(await names("?status=completed")).toEqual([]);
    const page2 = (await get(pm, "/v1/projects?page=2&page_size=1")).json().data;
    expect(page2.items).toHaveLength(1);
    expect(page2.total).toBe(2);
    expect((await get(pm, "/v1/projects?page=0")).statusCode).toBe(422);
  });

  it("flags overdue projects against today (UTC)", async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    await makeProject({ name: "LATE", target_date: day(-1) });
    await makeProject({ name: "OK", target_date: day(0) });
    const items = feList.parse((await get(pm, "/v1/projects")).json().data).items;
    expect(Object.fromEntries(items.map((i) => [i.name, i.is_overdue]))).toEqual({
      LATE: true,
      OK: false,
    });
  });

  it("summarises projects, excluding completed ones from health counts", async () => {
    await makeProject({ name: "A", health: "on_track" });
    await makeProject({ name: "B", health: "at_risk" });
    await makeProject({ name: "C", health: "off_track", status: "completed" });
    const id = await makeProject({ name: "D" });
    await db.insert(milestones).values({
      orgId: ORG_A,
      projectId: id,
      title: "M",
      position: 0,
      status: "awaiting_approval",
    });
    const summary = feSummary.parse((await get(client, "/v1/projects/summary")).json().data);
    expect(summary).toEqual({
      total: 4,
      on_track: 2,
      at_risk: 1,
      off_track: 0,
      completed: 1,
      awaiting_approval: 1,
    });
    const item = feList.parse((await get(pm, "/v1/projects?search=D")).json().data).items[0];
    expect(item).toMatchObject({ milestone_count: 1, awaiting_approval_count: 1 });
  });
});
