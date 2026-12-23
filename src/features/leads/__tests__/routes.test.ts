import type { DevIssuer } from "@mono/server-kit/dev";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  fakePresignerFor,
  fakeProvisioner,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { intakeLinks, intakes, leads } from "../../../db/schema/index.js";
import { createLeadsRepository } from "../repository.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let marketing: string;
let marketing2: string;
let client: string;
let mkB: string;
let pmNoIntake: string;
let pmWithIntake: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  marketing = await tokenFor(issuer, ["project:view", "project.intake:manage"], {
    sub: "mk-1",
    name: "Mira",
  });
  marketing2 = await tokenFor(issuer, ["project:view", "project.intake:manage"], {
    sub: "mk-2",
    name: "Dewi",
  });
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], { sub: "c-1" });
  pmNoIntake = await tokenFor(issuer, ["project:view", "project:manage"], { sub: "pm-1" });
  pmWithIntake = await tokenFor(
    issuer,
    ["project:view", "project:manage", "project.intake:manage"],
    {
      sub: "pm-2",
      name: "Rina",
    }
  );
  mkB = await tokenFor(issuer, ["project:view", "project.intake:manage"], {
    sub: "mk-b",
    orgId: ORG_B,
    name: "Mira B",
  });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer()),
    db,
    closeDb: test.close,
    provisioner: fakeProvisioner(),
    presignerFor: fakePresignerFor() as unknown as (p: string) => Presigner,
    presigner: { stat: async () => null } as unknown as Presigner,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PATCH";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

const create = async (body: object = {}, token = marketing) => {
  const res = await call(token, "POST", "/v1/leads", {
    name: "Budi",
    source: "instagram",
    ...body,
  });
  expect(res.statusCode).toBe(201);
  return res.json().data;
};

describe("create and detail", () => {
  it("creates a lead owned by the caller with a system activity", async () => {
    const lead = await create({
      business_name: "Toko Maju",
      whatsapp: "08123",
      email: "budi@maju.id",
      services: ["website"],
      platform: "omza",
    });
    expect(lead).toMatchObject({
      name: "Budi",
      business_name: "Toko Maju",
      stage: "new",
      owner_id: "mk-1",
      owner_name: "Mira",
      platform: "omza",
      services: ["website"],
      project_id: null,
      project_code: null,
      intakes: [],
    });
    expect(lead.activities).toHaveLength(1);
    expect(lead.activities[0]).toMatchObject({
      kind: "system",
      body: "Calon client dibuat",
      created_by_name: "Mira",
    });
    const res = await call(marketing, "GET", `/v1/leads/${lead.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(lead.id);
  });

  it("rejects a bad source", async () => {
    const res = await call(marketing, "POST", "/v1/leads", { name: "x", source: "bogus" });
    expect(res.statusCode).toBe(422);
  });
});

describe("list", () => {
  it("filters by stage, owner, due and q, and puts due leads first", async () => {
    const a = await create({
      name: "Andi",
      business_name: "Kopi Senja",
      next_follow_up_on: "2020-01-01",
    });
    const b = await create({ name: "Budi", email: "budi@x.id" });
    const c = await create({ name: "Cici" }, marketing2);
    await call(marketing, "PATCH", `/v1/leads/${b.id}`, { stage: "contacted" });
    await call(marketing, "PATCH", `/v1/leads/${c.id}`, {
      next_follow_up_on: "2020-01-01",
      stage: "won",
    });

    const all = (await call(marketing, "GET", "/v1/leads")).json().data.items;
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({ id: a.id, due: true });
    expect(all.find((x: { id: string }) => x.id === c.id).due).toBe(false);

    const byStage = (await call(marketing, "GET", "/v1/leads?stage=contacted")).json().data.items;
    expect(byStage.map((x: { id: string }) => x.id)).toEqual([b.id]);

    const mine = (await call(marketing2, "GET", "/v1/leads?owner=me")).json().data.items;
    expect(mine.map((x: { id: string }) => x.id)).toEqual([c.id]);

    const due = (await call(marketing, "GET", "/v1/leads?due=1")).json().data.items;
    expect(due.map((x: { id: string }) => x.id)).toEqual([a.id]);

    for (const q of ["kopi", "BUDI@X", "andi"]) {
      const found = (await call(marketing, "GET", `/v1/leads?q=${q}`)).json().data.items;
      expect(found).toHaveLength(1);
    }
    const phone = await create({ name: "Dedi", whatsapp: "081999" });
    const byPhone = (await call(marketing, "GET", "/v1/leads?q=081999")).json().data.items;
    expect(byPhone.map((x: { id: string }) => x.id)).toEqual([phone.id]);
  });

  it("does not list another org's leads", async () => {
    await create({}, mkB);
    expect((await call(marketing, "GET", "/v1/leads")).json().data.items).toEqual([]);
  });
});

describe("patch", () => {
  it("refuses lost without a reason and records the reason when given", async () => {
    const lead = await create();
    const bad = await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { stage: "lost" });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().message).toBe("Alasan batal wajib diisi");

    const ok = await call(marketing, "PATCH", `/v1/leads/${lead.id}`, {
      stage: "lost",
      lost_reason: "Budget kurang",
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({ stage: "lost", lost_reason: "Budget kurang" });
    expect(ok.json().data.activities[0]).toMatchObject({
      kind: "stage_change",
      body: "Tahap: Baru → Batal — Budget kurang",
    });
  });

  it("clears the reason when moving away from lost", async () => {
    const lead = await create();
    await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { stage: "lost", lost_reason: "x" });
    const res = await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { stage: "contacted" });
    expect(res.json().data).toMatchObject({ stage: "contacted", lost_reason: null });
    expect(res.json().data.activities[0].body).toBe("Tahap: Batal → Dihubungi");
  });

  it("edits fields without a stage activity", async () => {
    const lead = await create();
    const res = await call(marketing, "PATCH", `/v1/leads/${lead.id}`, {
      name: "Budi S",
      platform: "shopify",
      stage: "new",
    });
    expect(res.json().data).toMatchObject({ name: "Budi S", platform: "shopify" });
    expect(res.json().data.activities).toHaveLength(1);
  });
});

describe("take over and notes", () => {
  it("take-over moves the owner and logs it", async () => {
    const lead = await create();
    const res = await call(marketing2, "POST", `/v1/leads/${lead.id}/take-over`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ owner_id: "mk-2", owner_name: "Dewi" });
    expect(res.json().data.activities[0]).toMatchObject({
      kind: "system",
      body: "Diambil alih oleh Dewi",
    });
  });

  it("a note is logged and may set or clear the next follow-up", async () => {
    const lead = await create({ next_follow_up_on: "2027-01-01" });
    const set = await call(marketing, "POST", `/v1/leads/${lead.id}/notes`, {
      body: "Sudah ditelepon",
      next_follow_up_on: "2027-02-02",
    });
    expect(set.json().data.next_follow_up_on).toBe("2027-02-02");
    expect(set.json().data.activities[0]).toMatchObject({ kind: "note", body: "Sudah ditelepon" });

    const keep = await call(marketing, "POST", `/v1/leads/${lead.id}/notes`, { body: "Lagi" });
    expect(keep.json().data.next_follow_up_on).toBe("2027-02-02");

    const clear = await call(marketing, "POST", `/v1/leads/${lead.id}/notes`, {
      body: "Selesai",
      next_follow_up_on: null,
    });
    expect(clear.json().data.next_follow_up_on).toBeNull();
  });
});

describe("invite", () => {
  it("creates an invite link whose intake carries the lead id", async () => {
    const lead = await create({ name: "Budi", email: "budi@maju.id" });
    const res = await call(marketing, "POST", `/v1/leads/${lead.id}/invite`, {});
    expect(res.statusCode).toBe(201);
    const { url, token } = res.json().data;
    expect(token).toBeTruthy();
    expect(url).toContain(token);

    const [link] = await db.select().from(intakeLinks);
    expect(link).toMatchObject({ kind: "invite", label: "Budi", leadId: lead.id });
    const [intake] = await db.select().from(intakes);
    expect(intake?.leadId).toBe(lead.id);

    const detail = (await call(marketing, "GET", `/v1/leads/${lead.id}`)).json().data;
    expect(detail.activities[0]).toMatchObject({ kind: "system", body: "Link discovery dibuat" });
    expect(detail.intakes).toEqual([
      {
        id: intake?.id,
        status: "draft",
        form_version: intake?.formVersion,
        submitted_at: null,
        meeting_start: null,
        booking_status: null,
      },
    ]);
  });
});

describe("isolation and permissions", () => {
  it("another org's lead answers 404 on every route", async () => {
    const lead = await create({}, mkB);
    const checks: [Method, string, object?][] = [
      ["GET", `/v1/leads/${lead.id}`],
      ["PATCH", `/v1/leads/${lead.id}`, { name: "x" }],
      ["POST", `/v1/leads/${lead.id}/take-over`, {}],
      ["POST", `/v1/leads/${lead.id}/notes`, { body: "x" }],
      ["POST", `/v1/leads/${lead.id}/invite`, {}],
    ];
    for (const [m, url, body] of checks) {
      expect((await call(marketing, m, url, body)).statusCode, `${m} ${url}`).toBe(404);
    }
    expect(await db.select().from(intakeLinks)).toHaveLength(0);
  });

  it("a client role is refused on every route", async () => {
    const lead = await create();
    const checks: [Method, string, object?][] = [
      ["GET", "/v1/leads"],
      ["POST", "/v1/leads", { name: "x", source: "website" }],
      ["GET", `/v1/leads/${lead.id}`],
      ["PATCH", `/v1/leads/${lead.id}`, { name: "x" }],
      ["POST", `/v1/leads/${lead.id}/take-over`, {}],
      ["POST", `/v1/leads/${lead.id}/notes`, { body: "x" }],
      ["POST", `/v1/leads/${lead.id}/invite`, {}],
    ];
    for (const [m, url, body] of checks) {
      expect((await call(client, m, url, body)).statusCode, `${m} ${url}`).toBe(403);
    }
  });
});

describe("repository helpers", () => {
  const orgId = ORG_A;
  it("insertLead, updateLead and insertActivity write org-scoped rows", async () => {
    const repo = createLeadsRepository(db);
    const lead = await repo.insertLead({ orgId, name: "Repo", createdBy: "system" });
    await repo.insertActivity({
      orgId,
      leadId: lead.id,
      kind: "system",
      body: "x",
      createdBy: "system",
      createdByName: "Sistem",
    });
    expect(await repo.updateLead(ORG_B, lead.id, { stage: "contacted" })).toBeNull();
    const updated = await repo.updateLead(orgId, lead.id, { stage: "contacted" });
    expect(updated?.stage).toBe("contacted");
    expect((await db.select().from(leads).where(eq(leads.id, lead.id)))[0]?.stage).toBe(
      "contacted"
    );
  });

  it("findOpenLeadByContact matches email case-insensitively and any phone spelling", async () => {
    const repo = createLeadsRepository(db);
    const mail = await repo.insertLead({ orgId, name: "A", email: "a@x.id", createdBy: "u" });
    const phone = await repo.insertLead({
      orgId,
      name: "B",
      whatsapp: "+62 812-3456",
      createdBy: "u",
    });
    const done = await repo.insertLead({
      orgId,
      name: "C",
      whatsapp: "0899111",
      stage: "won",
      createdBy: "u",
    });
    expect((await repo.findOpenLeadByContact(orgId, "A@X.ID", ""))?.id).toBe(mail.id);
    for (const w of ["0812 3456", "+628123456", "628123456"]) {
      expect((await repo.findOpenLeadByContact(orgId, "", w))?.id, w).toBe(phone.id);
    }
    expect(await repo.findOpenLeadByContact(orgId, "", "0899111")).toBeNull();
    expect(await repo.findOpenLeadByContact(ORG_B, "a@x.id", "")).toBeNull();
    expect(await repo.findOpenLeadByContact(orgId, "", "")).toBeNull();
    expect(done.stage).toBe("won");
  });
});

describe("notes per stage and general notes", () => {
  it("stores the stage on every activity and the new stage on a stage change", async () => {
    const lead = await create();
    expect(lead.activities[0].stage).toBe("new");
    await call(marketing, "POST", `/v1/leads/${lead.id}/notes`, { body: "Halo" });
    const moved = (
      await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { stage: "contacted" })
    ).json().data;
    const [change, note] = moved.activities;
    expect(change).toMatchObject({ kind: "stage_change", stage: "contacted" });
    expect(note).toMatchObject({ kind: "note", stage: "new" });
    await call(marketing, "POST", `/v1/leads/${lead.id}/notes`, { body: "Lagi" });
    const again = (await call(marketing, "GET", `/v1/leads/${lead.id}`)).json().data;
    expect(again.activities[0]).toMatchObject({ body: "Lagi", stage: "contacted" });
  });

  it("returns activities with a null stage for older rows", async () => {
    const lead = await create();
    await db.execute(sql`update lead_activities set stage = null`);
    const res = (await call(marketing, "GET", `/v1/leads/${lead.id}`)).json().data;
    expect(res.activities[0].stage).toBeNull();
  });

  it("patches general notes (trimmed, max 5000) without writing an activity", async () => {
    const lead = await create();
    expect(lead.notes).toBe("");
    const res = await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { notes: "  Suka kopi  " });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.notes).toBe("Suka kopi");
    expect(res.json().data.activities).toHaveLength(1);
    const long = await call(marketing, "PATCH", `/v1/leads/${lead.id}`, {
      notes: "x".repeat(5001),
    });
    expect(long.statusCode).toBe(422);
  });
});

describe("project from a lead", () => {
  const make = (token: string, body: object) =>
    app.inject({ method: "POST", url: "/v1/projects", headers: bearer(token), payload: body });

  it("links the lead, marks it won and logs both activities", async () => {
    const lead = await create();
    await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { stage: "proposal" });
    const res = await make(pmWithIntake, { name: "Toko", lead_id: lead.id });
    expect(res.statusCode).toBe(201);
    const project = res.json().data;
    const got = (await call(marketing, "GET", `/v1/leads/${lead.id}`)).json().data;
    expect(got).toMatchObject({ stage: "won", project_id: project.id, project_code: project.code });
    const bodies = got.activities.map((a: { body: string }) => a.body);
    expect(bodies).toContain(`Jadi project ${project.code}`);
    expect(bodies).toContain("Tahap: Penawaran → Jadi project");
    const change = got.activities.find((a: { kind: string }) => a.kind === "stage_change");
    expect(change.stage).toBe("won");
  });

  it("clears a lost reason and skips the stage change when already won", async () => {
    const lead = await create();
    await call(marketing, "PATCH", `/v1/leads/${lead.id}`, { stage: "lost", lost_reason: "mahal" });
    await make(pmWithIntake, { name: "Toko", lead_id: lead.id });
    const got = (await call(marketing, "GET", `/v1/leads/${lead.id}`)).json().data;
    expect(got).toMatchObject({ stage: "won", lost_reason: null });
    const won = await create();
    await call(marketing, "PATCH", `/v1/leads/${won.id}`, { stage: "won" });
    await make(pmWithIntake, { name: "Toko 2", lead_id: won.id });
    const after = (await call(marketing, "GET", `/v1/leads/${won.id}`)).json().data;
    expect(
      after.activities.filter((a: { body: string }) => a.body.includes("→ Jadi project"))
    ).toHaveLength(1);
  });

  it("refuses without intake permission, an unknown lead, a taken lead and internal kind", async () => {
    const lead = await create();
    const denied = await make(pmNoIntake, { name: "x", lead_id: lead.id });
    expect(denied.statusCode).toBe(403);
    const other = await create({}, mkB);
    const missing = await make(pmWithIntake, { name: "x", lead_id: other.id });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().message).toBe("Calon client tidak ditemukan");
    const internal = await make(pmWithIntake, { name: "x", kind: "internal", lead_id: lead.id });
    expect(internal.statusCode).toBe(422);
    expect((await make(pmWithIntake, { name: "ok", lead_id: lead.id })).statusCode).toBe(201);
    const taken = await make(pmWithIntake, { name: "dua", lead_id: lead.id });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().message).toBe("Calon client ini sudah punya project");
    const list = (await call(pmWithIntake, "GET", "/v1/projects")).json().data.items;
    expect(list.map((p: { name: string }) => p.name).sort()).toEqual(["ok"]);
  });
});
