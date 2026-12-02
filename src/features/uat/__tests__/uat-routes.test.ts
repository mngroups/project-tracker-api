import type { DevIssuer } from "@mono/server-kit/dev";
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
import { activities, uatScenarios } from "../../../db/schema/index.js";
import { createUatRepository } from "../repository.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let stranger: string;
let marketing: string;
let team: string;
let otherOrg: string;

const CLIENT_PERMS = ["project:view", "project.milestone:approve", "project.task:update"];

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  client = await tokenFor(issuer, CLIENT_PERMS, { sub: "c-1", name: "Klien Satu" });
  stranger = await tokenFor(issuer, CLIENT_PERMS, { sub: "c-2", name: "Klien Dua" });
  marketing = await tokenFor(issuer, ["project:view", "project.intake:manage"], { sub: "mk-1" });
  team = await tokenFor(issuer, ["project:view", "project.internal:view"], { sub: "tim-1" });
  otherOrg = await tokenFor(issuer, CLIENT_PERMS, { sub: "c-1", orgId: ORG_B });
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

const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

type Setup = { project: string; ms: string[]; base: (i: number) => string };

/** A project with two milestones; the first has two client tasks and one internal task. */
async function setup(code = "P"): Promise<Setup> {
  const project = (await call(pm, "POST", "/v1/projects", { code, name: `Proyek ${code}` })).json()
    .data.id as string;
  await addMember(db, project, "c-1");
  const ms: string[] = [];
  for (const title of ["Dev", "Rilis"]) {
    ms.push(
      (await call(pm, "POST", `/v1/projects/${project}/milestones`, { title })).json().data.id
    );
  }
  for (const [title, is_internal] of [
    ["Login", false],
    ["Dashboard", false],
    ["Catatan biaya", true],
  ] as const) {
    await call(pm, "POST", `/v1/projects/${project}/milestones/${ms[0]}/tasks`, {
      title,
      is_internal,
    });
  }
  return { project, ms, base: (i) => `/v1/projects/${project}/milestones/${ms[i]}` };
}

const start = (s: Setup, body: object = {}, i = 0) =>
  call(pm, "POST", `${s.base(i)}/uat`, { starts_at: inMinutes(120), ...body });

describe("create (Siap UAT)", () => {
  it("fills scenarios from the non-internal tasks and submits the milestone", async () => {
    const s = await setup();
    const res = await start(s, { meeting_url: "https://meet.google.com/abc", build_version: "v1" });
    expect(res.statusCode).toBe(201);
    const session = res.json().data;
    expect(session).toMatchObject({
      round: 1,
      status: "scheduled",
      duration_minutes: 60,
      meeting_url: "https://meet.google.com/abc",
      build_version: "v1",
    });
    expect(session.scenarios.map((x: { title: string }) => x.title)).toEqual([
      "Login",
      "Dashboard",
    ]);
    expect(session.scenarios.every((x: { task_id: string }) => x.task_id)).toBe(true);

    const project = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    expect(project.milestones[0].status).toBe("awaiting_approval");
    const types = (await db.select().from(activities)).map((a) => a.type);
    expect(types).toEqual(expect.arrayContaining(["milestone_submitted", "uat_scheduled"]));
  });

  it("uses explicit scenarios when given, and rejects a foreign or internal task", async () => {
    const s = await setup();
    const detail = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    const internal = detail.milestones[0].tasks.find(
      (t: { is_internal: boolean }) => t.is_internal
    );
    const bad = await start(s, { scenarios: [{ title: "X", task_id: internal.id }] });
    expect(bad.statusCode).toBe(422);
    const bad2 = await start(s, {
      scenarios: [{ title: "X", task_id: "00000000-0000-4000-8000-000000000001" }],
    });
    expect(bad2.statusCode).toBe(422);
    // The failed attempts left nothing behind: the milestone is still not submitted.
    const after = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    expect(after.milestones[0].status).toBe("pending");

    const ok = await start(s, { scenarios: [{ title: "Alur bayar", steps: "1. Buka" }] });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.scenarios).toHaveLength(1);
    expect(ok.json().data.scenarios[0]).toMatchObject({ title: "Alur bayar", steps: "1. Buka" });
  });

  it("allows only one open session per milestone and numbers rounds", async () => {
    const s = await setup();
    expect((await start(s)).statusCode).toBe(201);
    expect((await start(s)).statusCode).toBe(409);

    await call(client, "POST", `${s.base(0)}/request-changes`, { note: "Perbaiki" });
    const second = await start(s);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.round).toBe(2);
  });

  it("refuses an approved milestone, bad URLs and bad durations", async () => {
    const s = await setup();
    expect((await start(s, { meeting_url: "ftp://x.test" })).statusCode).toBe(422);
    expect((await start(s, { duration_minutes: 5 })).statusCode).toBe(422);
    expect((await start(s, { starts_at: "besok" })).statusCode).toBe(422);
    await call(pm, "POST", `${s.base(0)}/submit`, {});
    await call(client, "POST", `${s.base(0)}/approve`, {});
    expect((await start(s)).statusCode).toBe(422);
  });

  it("needs project:manage and a visible project", async () => {
    const s = await setup();
    const body = { starts_at: inMinutes(60) };
    expect((await call(client, "POST", `${s.base(0)}/uat`, body)).statusCode).toBe(403);
    expect((await call(marketing, "POST", `${s.base(0)}/uat`, body)).statusCode).toBe(403);
    const ghost = `/v1/projects/00000000-0000-4000-8000-000000000001/milestones/${s.ms[0]}/uat`;
    expect((await call(pm, "POST", ghost, body)).statusCode).toBe(404);
  });
});

describe("read", () => {
  it("answers null before any session, then the session and the effective staging URL", async () => {
    const s = await setup();
    await call(pm, "PATCH", `/v1/projects/${s.project}`, {
      staging_url: "https://staging.contoh.id",
      staging_version: "v0.4.0",
    });
    const empty = (await call(client, "GET", `${s.base(0)}/uat`)).json().data;
    expect(empty).toMatchObject({
      session: null,
      earlier_rounds: [],
      effective_staging_url: "https://staging.contoh.id/",
      effective_build_version: "v0.4.0",
    });

    await start(s);
    let view = (await call(client, "GET", `${s.base(0)}/uat`)).json().data;
    expect(view.session.staging_url).toBeNull();
    expect(view.effective_staging_url).toBe("https://staging.contoh.id/");

    const sid = view.session.id;
    await call(pm, "PATCH", `/v1/projects/${s.project}/uat/${sid}`, {
      staging_url: "https://preview-1.contoh.id",
      build_version: "pr-12",
    });
    view = (await call(client, "GET", `${s.base(0)}/uat`)).json().data;
    expect(view.effective_staging_url).toBe("https://preview-1.contoh.id/");
    expect(view.effective_build_version).toBe("pr-12");
  });

  it("is invisible to other projects' clients and other orgs", async () => {
    const s = await setup();
    await start(s);
    for (const token of [stranger, otherOrg]) {
      expect((await call(token, "GET", `${s.base(0)}/uat`)).statusCode).toBe(404);
    }
    const unknownMilestone = `/v1/projects/${s.project}/milestones/00000000-0000-4000-8000-000000000001/uat`;
    expect((await call(pm, "GET", unknownMilestone)).statusCode).toBe(404);
  });
});

describe("update", () => {
  async function open() {
    const s = await setup();
    const session = (await start(s)).json().data;
    return { s, session, url: `/v1/projects/${s.project}/uat/${session.id}` };
  }

  it("edits schedule, links and notes; an empty link clears it", async () => {
    const { session, url } = await open();
    const res = await call(pm, "PATCH", url, {
      starts_at: "2026-12-10T07:00:00Z",
      duration_minutes: 90,
      meeting_url: "https://zoom.us/j/1",
      review_until: "2026-12-09",
      notes: "Bawa laptop",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      starts_at: "2026-12-10T07:00:00.000Z",
      ends_at: "2026-12-10T08:30:00.000Z",
      duration_minutes: 90,
      review_until: "2026-12-09",
      notes: "Bawa laptop",
    });
    const cleared = await call(pm, "PATCH", url, { meeting_url: "" });
    expect(cleared.json().data.meeting_url).toBeNull();
    expect(session.id).toBeDefined();
  });

  it("adds, edits, removes and reorders scenarios, keeping results", async () => {
    const { session, url, s } = await open();
    const [a, b] = session.scenarios;
    await call(client, "POST", `${url}/scenarios/${a.id}/result`, { result: "passed" });
    const res = await call(pm, "PATCH", url, {
      scenarios: [{ title: "Baru" }, { id: a.id, title: "Login (revisi)", steps: "Langkah" }],
    });
    expect(res.statusCode).toBe(200);
    const list = res.json().data.scenarios;
    expect(list.map((x: { title: string }) => x.title)).toEqual(["Baru", "Login (revisi)"]);
    expect(list[1]).toMatchObject({ id: a.id, result: "passed", steps: "Langkah", position: 1 });
    expect(list.some((x: { id: string }) => x.id === b.id)).toBe(false);

    const unknown = await call(pm, "PATCH", url, {
      scenarios: [{ id: "00000000-0000-4000-8000-000000000001", title: "Hantu" }],
    });
    expect(unknown.statusCode).toBe(422);
    const dup = await call(pm, "PATCH", url, {
      scenarios: [
        { id: a.id, title: "A" },
        { id: a.id, title: "A2" },
      ],
    });
    expect(dup.statusCode).toBe(422);
    const badTask = await call(pm, "PATCH", url, {
      scenarios: [{ title: "T", task_id: "00000000-0000-4000-8000-000000000001" }],
    });
    expect(badTask.statusCode).toBe(422);
    expect(s.project).toBeDefined();
  });

  it("needs manage and an open session", async () => {
    const { s, session, url } = await open();
    expect((await call(client, "PATCH", url, { notes: "x" })).statusCode).toBe(403);
    await call(client, "POST", `${s.base(0)}/request-changes`, { note: "Ulang" });
    expect((await call(pm, "PATCH", url, { notes: "x" })).statusCode).toBe(409);
    const missing = `/v1/projects/${s.project}/uat/00000000-0000-4000-8000-000000000001`;
    expect((await call(pm, "PATCH", missing, { notes: "x" })).statusCode).toBe(404);
    expect(session.status).toBe("scheduled");
  });
});

describe("scenario results", () => {
  async function open() {
    const s = await setup();
    const session = (await start(s)).json().data;
    const url = `/v1/projects/${s.project}/uat/${session.id}`;
    return {
      s,
      session,
      url,
      result: (i: number) => `${url}/scenarios/${session.scenarios[i].id}/result`,
    };
  }

  it("stamps the tester, moves the session to in_review and records failures", async () => {
    const { s, result, url } = await open();
    const noNote = await call(client, "POST", result(0), { result: "failed" });
    expect(noNote.statusCode).toBe(422);
    expect(noNote.json().message).toBe("Catatan wajib diisi untuk skenario yang gagal");

    const failed = await call(client, "POST", result(0), {
      result: "failed",
      note: "Tombol error",
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.json().data.status).toBe("in_review");
    expect(failed.json().data.scenarios[0]).toMatchObject({
      result: "failed",
      client_note: "Tombol error",
      tested_by_name: "Klien Satu",
    });
    expect(failed.json().data.scenarios[0].tested_at).toBeTruthy();
    const types = (await db.select().from(activities)).map((a) => a.type);
    expect(types).toContain("uat_scenario_failed");

    const passed = await call(client, "POST", result(0), { result: "passed" });
    expect(passed.json().data.scenarios[0]).toMatchObject({ result: "passed", client_note: null });
    expect(url).toContain(s.project);
  });

  it("is limited to approvers who can see the project", async () => {
    const { result } = await open();
    expect((await call(marketing, "POST", result(0), { result: "passed" })).statusCode).toBe(403);
    expect((await call(team, "POST", result(0), { result: "passed" })).statusCode).toBe(403);
    expect((await call(stranger, "POST", result(0), { result: "passed" })).statusCode).toBe(404);
    expect((await call(otherOrg, "POST", result(0), { result: "passed" })).statusCode).toBe(404);
    expect((await call(pm, "POST", result(0), { result: "passed" })).statusCode).toBe(200);
  });

  it("404s an unknown scenario and 409s a finished session", async () => {
    const { s, session, url, result } = await open();
    const ghost = `${url}/scenarios/00000000-0000-4000-8000-000000000001/result`;
    expect((await call(client, "POST", ghost, { result: "passed" })).statusCode).toBe(404);
    await call(client, "POST", result(0), { result: "passed" });
    await call(client, "POST", result(1), { result: "passed" });
    await call(client, "POST", `${s.base(0)}/approve`, {});
    const late = await call(client, "POST", result(0), { result: "failed", note: "x" });
    expect(late.statusCode).toBe(409);
    expect(session.scenarios).toHaveLength(2);
  });
});

describe("sign-off through the milestone decision", () => {
  async function open() {
    const s = await setup();
    const session = (await start(s)).json().data;
    const url = `/v1/projects/${s.project}/uat/${session.id}`;
    const mark = (i: number, result: string, note?: string) =>
      call(client, "POST", `${url}/scenarios/${session.scenarios[i].id}/result`, { result, note });
    return { s, session, mark };
  }

  it("blocks approve while scenarios are untested", async () => {
    const { s, mark } = await open();
    await mark(0, "passed");
    const res = await call(client, "POST", `${s.base(0)}/approve`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("Masih ada skenario yang belum diuji");
    const detail = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    expect(detail.milestones[0].status).toBe("awaiting_approval");
  });

  it("approves once everything is tested, even with a failure, and completes the session", async () => {
    const { s, mark } = await open();
    await mark(0, "passed");
    await mark(1, "failed", "Lambat");
    const res = await call(client, "POST", `${s.base(0)}/approve`, { note: "Lanjut" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("approved");
    const view = (await call(client, "GET", `${s.base(0)}/uat`)).json().data;
    expect(view.session.status).toBe("passed");
    const done = (await db.select().from(activities)).filter((a) => a.type === "uat_completed");
    expect(done).toHaveLength(1);
    expect(done[0]?.payload).toMatchObject({ result: "passed", passed_count: 1, failed_count: 1 });
  });

  it("request-changes fails the session and files a follow-up task per failed scenario", async () => {
    const { s, mark } = await open();
    await mark(0, "failed", "Login error");
    await mark(1, "passed");
    const res = await call(client, "POST", `${s.base(0)}/request-changes`, { note: "Perbaiki" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("changes_requested");

    const view = (await call(client, "GET", `${s.base(0)}/uat`)).json().data;
    expect(view.session.status).toBe("failed");
    const failedScenario = view.session.scenarios[0];
    expect(failedScenario.followup_task_id).toBeTruthy();
    expect(view.session.scenarios[1].followup_task_id).toBeNull();

    const detail = (await call(client, "GET", `/v1/projects/${s.project}`)).json().data;
    const next = detail.milestones[1].tasks;
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      id: failedScenario.followup_task_id,
      title: "Temuan UAT: Login",
      source: "uat",
      is_internal: false,
    });
    expect(
      detail.milestones[0].tasks.every((t: { source: string | null }) => t.source === null)
    ).toBe(true);
  });

  it("files the follow-up in the same milestone when it is the last", async () => {
    const s = await setup();
    const session = (await start(s, { scenarios: [{ title: "Peluncuran" }] }, 1)).json().data;
    await call(
      client,
      "POST",
      `/v1/projects/${s.project}/uat/${session.id}/scenarios/${session.scenarios[0].id}/result`,
      { result: "failed", note: "Gagal" }
    );
    await call(client, "POST", `${s.base(1)}/request-changes`, { note: "Ulang" });
    const detail = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    expect(detail.milestones[1].tasks.map((t: { title: string }) => t.title)).toEqual([
      "Temuan UAT: Peluncuran",
    ]);
  });

  it("round 2 can be started after request-changes and lists round 1 as earlier", async () => {
    const { s, mark } = await open();
    await mark(0, "failed", "x");
    await mark(1, "passed");
    await call(client, "POST", `${s.base(0)}/request-changes`, { note: "Ulang" });
    await start(s);
    const view = (await call(client, "GET", `${s.base(0)}/uat`)).json().data;
    expect(view.session.round).toBe(2);
    expect(view.earlier_rounds).toEqual([
      expect.objectContaining({
        round: 1,
        status: "failed",
        scenario_count: 2,
        passed_count: 1,
        failed_count: 1,
      }),
    ]);
  });

  it("a milestone without a session approves as before", async () => {
    const s = await setup();
    await call(pm, "POST", `${s.base(0)}/submit`, {});
    const res = await call(client, "POST", `${s.base(0)}/approve`, {});
    expect(res.statusCode).toBe(200);
  });
});

describe("calendar.ics", () => {
  it("serves an RFC 5545 event with escaped text", async () => {
    const s = await setup("ICS");
    await call(pm, "PATCH", `/v1/projects/${s.project}`, {
      staging_url: "https://staging.contoh.id",
    });
    const session = (
      await start(s, {
        starts_at: "2026-12-03T07:00:00Z",
        duration_minutes: 90,
        meeting_url: "https://meet.google.com/abc-def",
        notes: "Bawa data; siapkan, akun",
      })
    ).json().data;
    const res = await call(
      client,
      "GET",
      `/v1/projects/${s.project}/uat/${session.id}/calendar.ics`
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/calendar");
    expect(res.headers["content-disposition"]).toContain(".ics");
    const body = res.body.replace(/\r\n /g, "");
    expect(body).toContain("BEGIN:VCALENDAR\r\n");
    expect(body).toContain(`UID:uat-${session.id}@project-tracker\r\n`);
    expect(body).toContain("DTSTART:20261203T070000Z\r\n");
    expect(body).toContain("DTEND:20261203T083000Z\r\n");
    expect(body).toContain("SUMMARY:UAT Dev – Proyek ICS\r\n");
    expect(body).toContain("LOCATION:https://meet.google.com/abc-def\r\n");
    expect(body).toContain("Lingkungan uji: https://staging.contoh.id/\\n");
    expect(body).toContain("Catatan: Bawa data\\; siapkan\\, akun");
    expect(body).toContain("TRIGGER:-PT60M");
  });

  it("is scoped like the session", async () => {
    const s = await setup();
    const session = (await start(s)).json().data;
    const url = `/v1/projects/${s.project}/uat/${session.id}/calendar.ics`;
    expect((await call(stranger, "GET", url)).statusCode).toBe(404);
    expect((await call(otherOrg, "GET", url)).statusCode).toBe(404);
  });
});

describe("reminders and home", () => {
  const upcoming = async (token: string) =>
    (await call(token, "GET", "/v1/notifications")).json().data.uat_upcoming as {
      session_id: string;
      soon: boolean;
      label: string;
      starts_in_minutes: number;
    }[];

  it("lists sessions within 24h, flags the last hour, skips later or past ones", async () => {
    const a = await setup("A");
    const soonId = (
      await start(a, { starts_at: inMinutes(30), meeting_url: "https://m.test/1" })
    ).json().data.id;
    const b = await setup("B");
    const laterId = (await start(b, { starts_at: inMinutes(600) })).json().data.id;
    const c = await setup("C");
    await start(c, { starts_at: inMinutes(60 * 24 * 3) });
    const d = await setup("D");
    await start(d, { starts_at: inMinutes(-30) });

    const list = await upcoming(pm);
    expect(list.map((x) => x.session_id).sort()).toEqual([soonId, laterId].sort());
    const soon = list.find((x) => x.session_id === soonId);
    expect(soon).toMatchObject({ soon: true, label: "Mulai 1 jam lagi" });
    expect(soon?.starts_in_minutes).toBeLessThanOrEqual(30);
    expect(list.find((x) => x.session_id === laterId)).toMatchObject({ soon: false });
  });

  it("goes to project members and managers only, scoped per project", async () => {
    const a = await setup("A");
    const sid = (await start(a, { starts_at: inMinutes(30) })).json().data.id;
    expect((await upcoming(client)).map((x) => x.session_id)).toEqual([sid]);
    expect(await upcoming(stranger)).toEqual([]);
    expect(await upcoming(otherOrg)).toEqual([]);
    expect(await upcoming(marketing)).toEqual([]);
    expect(await upcoming(team)).toEqual([]);
  });

  it("stops once the session is decided", async () => {
    const a = await setup("A");
    await start(a, { starts_at: inMinutes(30) });
    await call(client, "POST", `${a.base(0)}/request-changes`, { note: "x" });
    expect(await upcoming(pm)).toEqual([]);
  });

  it("adds the open session to the home page's awaiting items", async () => {
    const s = await setup("H");
    await call(pm, "PATCH", `/v1/projects/${s.project}`, {
      staging_url: "https://staging.contoh.id",
    });
    const at = inMinutes(300);
    await start(s, { starts_at: at, meeting_url: "https://m.test/h" });
    const home = (await call(client, "GET", "/v1/home")).json().data;
    expect(home.awaiting[0].uat).toEqual({
      starts_at: new Date(at).toISOString(),
      meeting_url: "https://m.test/h",
      staging_url: "https://staging.contoh.id/",
      round: 1,
    });
    // A plain submission has no UAT.
    const t = await setup("T");
    await call(pm, "POST", `${t.base(0)}/submit`, {});
    const plain = (await call(pm, "GET", "/v1/home")).json().data.awaiting;
    expect(plain.find((x: { project_id: string }) => x.project_id === t.project).uat).toBeNull();
  });
});

describe("project staging fields", () => {
  it("accepts http(s) URLs, treats empty as null and rejects others", async () => {
    const s = await setup();
    const url = `/v1/projects/${s.project}`;
    const ok = await call(pm, "PATCH", url, {
      staging_url: " https://staging.contoh.id ",
      staging_version: "v1.0",
    });
    expect(ok.json().data).toMatchObject({
      staging_url: "https://staging.contoh.id/",
      staging_version: "v1.0",
    });
    expect((await call(pm, "PATCH", url, { staging_url: "javascript:alert(1)" })).statusCode).toBe(
      422
    );
    expect((await call(pm, "PATCH", url, { staging_url: "bukan url" })).statusCode).toBe(422);
    const cleared = await call(pm, "PATCH", url, { staging_url: "", staging_version: "" });
    expect(cleared.json().data).toMatchObject({ staging_url: null, staging_version: null });
  });

  it("normalises URLs and rejects spaces, control characters and credentials", async () => {
    const s = await setup();
    const url = `/v1/projects/${s.project}`;
    const ok = await call(pm, "PATCH", url, { staging_url: "HTTPS://Staging.Contoh.id/app?x=1" });
    expect(ok.json().data.staging_url).toBe("https://staging.contoh.id/app?x=1");
    for (const bad of [
      "https://user:pass@staging.contoh.id",
      "https://user@staging.contoh.id",
      "https://staging.contoh.id/a b",
      "https://staging.contoh.id/\u0007",
      "https://staging.contoh.id/a\nb",
    ]) {
      expect((await call(pm, "PATCH", url, { staging_url: bad })).statusCode, bad).toBe(422);
    }
    const sessionBad = await start(s, { meeting_url: "https://u:p@meet.test/x" });
    expect(sessionBad.statusCode).toBe(422);
    const sessionOk = await start(s, { meeting_url: "https://MEET.test/x" });
    expect(sessionOk.json().data.meeting_url).toBe("https://meet.test/x");
  });
});

describe("races and edge cases", () => {
  it("locks writes to an open session: a closed one refuses results and edits", async () => {
    const s = await setup();
    const session = (await start(s)).json().data;
    const repo = createUatRepository(db);
    expect(
      await repo.lockOpen(session.orgId ?? "00000000-0000-4000-8000-00000000000a", session.id)
    ).not.toBeNull();
    const url = `/v1/projects/${s.project}/uat/${session.id}`;
    for (const sc of session.scenarios) {
      await call(client, "POST", `${url}/scenarios/${sc.id}/result`, { result: "passed" });
    }
    await call(client, "POST", `${s.base(0)}/approve`, {});
    expect(await repo.lockOpen("00000000-0000-4000-8000-00000000000a", session.id)).toBeNull();
    const late = await call(client, "POST", `${url}/scenarios/${session.scenarios[0].id}/result`, {
      result: "failed",
      note: "terlambat",
    });
    expect(late.statusCode).toBe(409);
    expect((await call(pm, "PATCH", url, { scenarios: [{ title: "Baru" }] })).statusCode).toBe(409);
    const rows = await db.select().from(uatScenarios);
    expect(rows.every((r) => r.result === "passed")).toBe(true);
  });

  it("a result and an approve racing never approve with an untested scenario", async () => {
    const s = await setup();
    const session = (await start(s)).json().data;
    const url = `/v1/projects/${s.project}/uat/${session.id}`;
    await call(client, "POST", `${url}/scenarios/${session.scenarios[0].id}/result`, {
      result: "passed",
    });
    const [result, approve] = await Promise.all([
      call(client, "POST", `${url}/scenarios/${session.scenarios[1].id}/result`, {
        result: "passed",
      }),
      call(client, "POST", `${s.base(0)}/approve`, {}),
    ]);
    const rows = await db.select().from(uatScenarios);
    if (approve.statusCode === 200) {
      expect(rows.every((r) => r.result !== "untested")).toBe(true);
    } else {
      expect(approve.statusCode).toBe(409);
      expect(result.statusCode).toBe(200);
    }
    const [r2, r3] = await Promise.all([
      call(client, "POST", `${s.base(0)}/approve`, {}),
      call(client, "POST", `${url}/scenarios/${session.scenarios[0].id}/result`, {
        result: "failed",
        note: "x",
      }),
    ]);
    // Once approved, a later result is refused; a result that won the race leaves approve valid.
    expect([200, 409, 422]).toContain(r2.statusCode);
    expect([200, 409]).toContain(r3.statusCode);
  });

  it("files follow-ups past an approved milestone, else in the same one", async () => {
    const s = await setup();
    const third = (
      await call(pm, "POST", `/v1/projects/${s.project}/milestones`, { title: "Penutup" })
    ).json().data.id;
    // Approve the middle milestone, so the follow-up must skip it.
    await call(pm, "POST", `${s.base(1)}/submit`, {});
    await call(client, "POST", `${s.base(1)}/approve`, {});
    const session = (await start(s, { scenarios: [{ title: "Alur" }] })).json().data;
    await call(
      client,
      "POST",
      `/v1/projects/${s.project}/uat/${session.id}/scenarios/${session.scenarios[0].id}/result`,
      { result: "failed", note: "gagal" }
    );
    await call(client, "POST", `${s.base(0)}/request-changes`, { note: "ulang" });
    const detail = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    expect(detail.milestones[1].tasks).toEqual([]);
    expect(detail.milestones.find((m: { id: string }) => m.id === third).tasks).toHaveLength(1);
  });

  it("keeps a submission made before UAT existed", async () => {
    const s = await setup();
    await call(pm, "POST", `${s.base(0)}/submit`, {});
    const res = await start(s);
    expect(res.statusCode).toBe(201);
    const types = (await db.select().from(activities)).map((a) => a.type);
    expect(types.filter((t) => t === "milestone_submitted")).toHaveLength(1);
    expect(types).toContain("uat_scheduled");
    const detail = (await call(pm, "GET", `/v1/projects/${s.project}`)).json().data;
    expect(detail.milestones[0].status).toBe("awaiting_approval");
  });
});
