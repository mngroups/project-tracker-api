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
import { milestones, projectViews } from "../../../db/schema/index.js";
import { createActivitiesRepository } from "../../activities/repository.js";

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
  otherOrg = await tokenFor(issuer, ["project:all"], { orgId: ORG_B, sub: "o-1" });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const get = (token: string, url = "/v1/notifications") =>
  app.inject({ method: "GET", url, headers: bearer(token) });

async function makeProject(code: string, token = pm): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/projects",
    headers: bearer(token),
    payload: { code, name: `Nama ${code}` },
  });
  const id = res.json().data.id as string;
  await addMember(db, id, "c-1");
  await addMember(db, id, "c-2");
  orgId = (await db.query.projects.findFirst({ where: (p, { eq }) => eq(p.id, id) }))
    ?.orgId as string;
  return id;
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
async function add(
  projectId: string,
  over: {
    actorId?: string;
    isInternal?: boolean;
    at?: Date;
    type?: "file_uploaded" | "milestone_submitted";
    milestoneId?: string | null;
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
    milestoneId: over.milestoneId ?? null,
    createdAt: over.at ?? minutesAgo(1),
  });
}
const setSeen = (projectId: string, at: Date, userId = "c-1") =>
  db.insert(projectViews).values({ orgId, userId, projectId, lastSeenAt: at });

describe("GET /v1/notifications", () => {
  it("requires auth", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/notifications" })).statusCode).toBe(401);
  });

  it("returns unseen items newest first with project name and href", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    await add(p, { at: minutesAgo(10) });
    await add(p, { at: minutesAgo(2) });
    const res = await get(client);
    expect(res.statusCode).toBe(200);
    const { items, unseen_count } = res.json().data;
    expect(unseen_count).toBe(2);
    expect(items).toHaveLength(2);
    expect(new Date(items[0].created_at) > new Date(items[1].created_at)).toBe(true);
    expect(items[0]).toMatchObject({
      project_id: p,
      project_name: "Nama P-1",
      actor_name: "Seseorang",
      actor_role: "Tim",
      type: "file_uploaded",
      href: `/projects/${p}?tab=aktivitas`,
    });
  });

  it("deep-links approval submissions to the approval modal", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    const m = "11111111-1111-4111-8111-111111111111";
    await add(p, { type: "milestone_submitted", milestoneId: m });
    const [item] = (await get(client)).json().data.items;
    expect(item.milestone_id).toBe(m);
    expect(item.href).toBe(`/projects/${p}?tab=milestone&modal=approval&target=${m}`);
  });

  it("a client never receives internal rows, in items or count", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    await setSeen(p, minutesAgo(60), "pm-1");
    await add(p);
    await add(p, { isInternal: true });
    const c = (await get(client)).json().data;
    expect(c.unseen_count).toBe(1);
    expect(c.items).toHaveLength(1);
    const t = (await get(pm)).json().data;
    expect(t.unseen_count).toBe(2);
  });

  it("lists milestones awaiting a decision to approvers only, without marking them seen", async () => {
    const approver = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
      sub: "c-2",
    });
    const p = await makeProject("P-A");
    const [m] = await db
      .insert(milestones)
      .values({
        orgId,
        projectId: p,
        title: "Desain",
        position: 0,
        status: "awaiting_approval",
        dueDate: "2026-12-05",
      })
      .returning();
    await add(p, { type: "milestone_submitted", milestoneId: m?.id as string });
    const want = {
      project_id: p,
      project_name: "Nama P-A",
      milestone_id: m?.id,
      milestone_title: "Desain",
      due_date: "2026-12-05",
      href: `/projects/${p}?tab=milestone&modal=approval&target=${m?.id}`,
    };
    expect((await get(approver)).json().data.awaiting).toEqual([want]);
    // Still listed on the next call: a pending decision is not an unseen row.
    expect((await get(approver)).json().data.awaiting).toEqual([want]);
    expect((await get(client)).json().data.awaiting).toEqual([]);
    expect((await get(otherOrg)).json().data.awaiting).toEqual([]);
  });

  it("excludes the viewer's own actions", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    await add(p, { actorId: "c-1" });
    const data = (await get(client)).json().data;
    expect(data).toEqual({
      awaiting: [],
      intakes_pending: [],
      uat_upcoming: [],
      items: [],
      unseen_count: 0,
    });
  });

  it("first visit (no view row) counts nothing; seen rows are excluded", async () => {
    const p = await makeProject("P-1");
    await add(p);
    expect((await get(client)).json().data.unseen_count).toBe(0);
    await setSeen(p, minutesAgo(0));
    expect((await get(client)).json().data.unseen_count).toBe(0);
  });

  it("other orgs' rows are invisible", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    await add(p);
    expect((await get(otherOrg)).json().data).toEqual({
      awaiting: [],
      intakes_pending: [],
      uat_upcoming: [],
      items: [],
      unseen_count: 0,
    });
  });

  it("limit caps items but unseen_count stays the full total", async () => {
    const p = await makeProject("P-1");
    await setSeen(p, minutesAgo(60));
    for (let i = 1; i <= 3; i++) await add(p, { at: minutesAgo(i) });
    const data = (await get(client, "/v1/notifications?limit=2")).json().data;
    expect(data.items).toHaveLength(2);
    expect(data.unseen_count).toBe(3);
    expect((await get(client, "/v1/notifications?limit=0")).statusCode).toBe(422);
  });
});
