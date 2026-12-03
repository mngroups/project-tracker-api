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
import { projectViews } from "../../../db/schema/index.js";
import { createActivitiesRepository } from "../repository.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let otherOrg: string;
let orgId: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  client = await tokenFor(issuer, ["project:view"], { sub: "c-1", name: "Klien" });
  otherOrg = await tokenFor(issuer, ["project:all"], { orgId: ORG_B });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const call = (token: string, method: "GET" | "POST", url: string) =>
  app.inject({ method, url, headers: bearer(token) });

async function makeProject(code: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/projects",
    headers: bearer(pm),
    payload: { code, name: code },
  });
  orgId = (
    await db.query.projects.findFirst({ where: (p, { eq }) => eq(p.id, res.json().data.id) })
  )?.orgId as string;
  await addMember(db, res.json().data.id, "c-1");
  return res.json().data.id;
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
async function add(
  projectId: string,
  over: {
    actorId?: string;
    isInternal?: boolean;
    at?: Date;
    type?: "file_uploaded" | "note_posted";
  } = {}
) {
  await createActivitiesRepository(db).insert({
    orgId,
    projectId,
    type: over.type ?? "file_uploaded",
    actorId: over.actorId ?? "someone",
    actorName: "Seseorang",
    actorRole: "Tim",
    isInternal: over.isInternal ?? false,
    createdAt: over.at ?? minutesAgo(1),
  });
}
const setSeen = (projectId: string, at: Date, userId = "c-1") =>
  db.insert(projectViews).values({ orgId, userId, projectId, lastSeenAt: at });
const unseen = async (token: string) =>
  (await call(token, "GET", "/v1/activities/unseen")).json().data.items;

describe("activity feed", () => {
  it("client never sees internal activities in the feed, total or unseen counts", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    await add(p);
    await add(p, { isInternal: true });
    await add(p, { isInternal: true });

    const feed = (await call(client, "GET", `/v1/projects/${p}/activities`)).json().data;
    expect(feed.total).toBe(1);
    expect(feed.items).toHaveLength(1);
    expect(await unseen(client)).toEqual([{ project_id: p, count: 1 }]);

    await db.delete(projectViews);
    await setSeen(p, minutesAgo(60), "pm-1");
    const pmFeed = (await call(pm, "GET", `/v1/projects/${p}/activities`)).json().data;
    expect(pmFeed.total).toBe(3);
    expect(await unseen(pm)).toEqual([{ project_id: p, count: 3 }]);
  });

  it("own actions are never new", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    await add(p, { actorId: "c-1" });
    await add(p, { actorId: "other" });
    const { items } = (await call(client, "GET", `/v1/projects/${p}/activities`)).json().data;
    expect(items.map((i: { is_new: boolean }) => i.is_new).sort()).toEqual([false, true]);
    expect(await unseen(client)).toEqual([{ project_id: p, count: 1 }]);
  });

  it("first visit has no new items", async () => {
    const p = await makeProject("P-1");
    await add(p);
    const data = (await call(client, "GET", `/v1/projects/${p}/activities`)).json().data;
    expect(data.last_seen_at).toBeNull();
    expect(data.items[0].is_new).toBe(false);
    expect(await unseen(client)).toEqual([]);
  });

  it("seen clears the unseen count for that project only", async () => {
    const a = await makeProject("P-1");
    const b = await makeProject("P-2");
    await setSeen(a, minutesAgo(60));
    await setSeen(b, minutesAgo(60));
    await add(a);
    await add(b);
    expect((await call(client, "POST", `/v1/projects/${a}/seen`)).json().data).toBeNull();
    expect(await unseen(client)).toEqual([{ project_id: b, count: 1 }]);
    const data = (await call(client, "GET", `/v1/projects/${a}/activities`)).json().data;
    expect(data.last_seen_at).not.toBeNull();
    expect(data.items[0].is_new).toBe(false);
  });

  it("seen-all clears every project", async () => {
    const a = await makeProject("P-1");
    const b = await makeProject("P-2");
    await setSeen(a, minutesAgo(60));
    await add(a);
    await add(b);
    expect((await call(client, "POST", "/v1/activities/seen")).json().data).toBeNull();
    expect(await unseen(client)).toEqual([]);
    const data = (await call(client, "GET", `/v1/projects/${b}/activities`)).json().data;
    expect(data.last_seen_at).not.toBeNull();
  });

  it("other org's project is 404", async () => {
    const p = await makeProject("P-1");
    expect((await call(otherOrg, "GET", `/v1/projects/${p}/activities`)).statusCode).toBe(404);
    expect((await call(otherOrg, "POST", `/v1/projects/${p}/seen`)).statusCode).toBe(404);
  });

  it("paginates raw rows newest first", async () => {
    const p = await makeProject("P-1");
    for (let i = 0; i < 3; i++) await add(p, { at: minutesAgo(i + 1) });
    const res = await call(client, "GET", `/v1/projects/${p}/activities?page=2&page_size=2`);
    const data = res.json().data;
    expect(data.total).toBe(3);
    expect(data.items).toHaveLength(1);
  });
});
