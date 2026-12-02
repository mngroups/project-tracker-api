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
import { activities, projectNotes } from "../../../db/schema/index.js";

const FORBIDDEN = "Catatan hanya dapat diubah oleh penulisnya dalam 24 jam";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let pm2: string;
let client: string;
let otherOrg: string;
let projectId: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  pm2 = await tokenFor(issuer, ["project:all"], { sub: "pm-2", name: "Budi PM" });
  client = await tokenFor(issuer, ["project:view"], { sub: "c-1", name: "Klien" });
  otherOrg = await tokenFor(issuer, ["project:all"], { orgId: ORG_B });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
  const res = await app.inject({
    method: "POST",
    url: "/v1/projects",
    headers: bearer(pm),
    payload: { code: "N1", name: "N1" },
  });
  projectId = res.json().data.id;
  await addMember(db, projectId, "c-1");
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const post = (token: string, body: unknown, id = projectId) =>
  app.inject({
    method: "POST",
    url: `/v1/projects/${id}/notes`,
    headers: bearer(token),
    payload: body as object,
  });
const list = (token: string, qs = "", id = projectId) =>
  app.inject({ method: "GET", url: `/v1/projects/${id}/notes${qs}`, headers: bearer(token) });

describe("notes", () => {
  it("creates a note and records note_posted", async () => {
    const res = await post(pm, { body: "  Halo  " });
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({
      author_name: "Rina PM",
      author_role: "Project Manager",
      body: "Halo",
      can_edit: true,
    });
    const rows = await db.select().from(activities).where(eq(activities.type, "note_posted"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isInternal: false, actorRole: "Project Manager" });
  });

  it("records note_id and a 140-char excerpt, kept in sync on edit and delete", async () => {
    const created = (await post(pm, { body: "a".repeat(300) })).json().data;
    const feed = () => db.select().from(activities).where(eq(activities.type, "note_posted"));
    let rows = await feed();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({ note_id: created.id, excerpt: "a".repeat(140) });
    const url = `/v1/projects/${projectId}/notes/${created.id}`;
    await app.inject({ method: "PATCH", url, headers: bearer(pm), payload: { body: "edited" } });
    rows = await feed();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({ note_id: created.id, excerpt: "edited" });
    await app.inject({ method: "DELETE", url, headers: bearer(pm) });
    expect(await feed()).toHaveLength(0);
  });

  it("rejects empty and 1001-char bodies (422 app-wide)", async () => {
    expect((await post(pm, { body: "   " })).statusCode).toBe(422);
    expect((await post(pm, { body: "x".repeat(1001) })).statusCode).toBe(422);
  });

  it("forbids clients from posting", async () => {
    expect((await post(client, { body: "hi" })).statusCode).toBe(403);
  });

  it("lists newest first with limit and per-caller can_edit", async () => {
    await post(pm, { body: "satu" });
    await post(pm2, { body: "dua" });
    const res = await list(pm);
    const items = res.json().data.items;
    expect(items.map((i: { body: string }) => i.body)).toEqual(["dua", "satu"]);
    expect(items.map((i: { can_edit: boolean }) => i.can_edit)).toEqual([false, true]);
    expect((await list(client, "?limit=1")).json().data.items).toHaveLength(1);
  });

  it("returns 404 for another org", async () => {
    expect((await list(otherOrg)).statusCode).toBe(404);
    expect((await post(otherOrg, { body: "x" })).statusCode).toBe(404);
  });

  it("lets the author edit and delete", async () => {
    const id = (await post(pm, { body: "lama" })).json().data.id;
    const url = `/v1/projects/${projectId}/notes/${id}`;
    const patched = await app.inject({
      method: "PATCH",
      url,
      headers: bearer(pm),
      payload: { body: "baru" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().data.body).toBe("baru");
    const del = await app.inject({ method: "DELETE", url, headers: bearer(pm) });
    expect(del.statusCode).toBe(200);
    expect((await list(pm)).json().data.items).toHaveLength(0);
  });

  it("blocks another PM from editing or deleting", async () => {
    const id = (await post(pm, { body: "x" })).json().data.id;
    const url = `/v1/projects/${projectId}/notes/${id}`;
    const p = await app.inject({
      method: "PATCH",
      url,
      headers: bearer(pm2),
      payload: { body: "y" },
    });
    expect(p.statusCode).toBe(422);
    expect(p.json().message).toBe(FORBIDDEN);
    expect((await app.inject({ method: "DELETE", url, headers: bearer(pm2) })).statusCode).toBe(
      422
    );
  });

  it("blocks the author after 24 hours", async () => {
    const id = (await post(pm, { body: "x" })).json().data.id;
    await db
      .update(projectNotes)
      .set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
      .where(eq(projectNotes.id, id));
    const url = `/v1/projects/${projectId}/notes/${id}`;
    const p = await app.inject({
      method: "PATCH",
      url,
      headers: bearer(pm),
      payload: { body: "y" },
    });
    expect(p.statusCode).toBe(422);
    expect((await list(pm)).json().data.items[0].can_edit).toBe(false);
    expect((await app.inject({ method: "DELETE", url, headers: bearer(pm) })).statusCode).toBe(422);
  });

  it("returns 404 for a missing note", async () => {
    const url = `/v1/projects/${projectId}/notes/${crypto.randomUUID()}`;
    expect((await app.inject({ method: "DELETE", url, headers: bearer(pm) })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "PATCH", url, headers: bearer(pm), payload: { body: "y" } }))
        .statusCode
    ).toBe(404);
  });
});
