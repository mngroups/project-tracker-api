import type { DevIssuer } from "@mono/server-kit/dev";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import { bearer, startTestIssuer, testEnv, tokenFor } from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { activities, milestones } from "../../../db/schema/index.js";
import { KIND_MESSAGES } from "../../projects/kind.js";
import { MESSAGES } from "../service.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let viewer: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  viewer = await tokenFor(issuer, ["project:view", "project.internal:view"]);
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const post = (url: string, token = pm, payload?: object) =>
  app.inject({ method: "POST", url, headers: bearer(token), payload });

async function milestone(kind: "client" | "internal") {
  const id = (await post("/v1/projects", pm, { name: "P", kind })).json().data.id;
  const mid = (await post(`/v1/projects/${id}/milestones`, pm, { title: "Desain" })).json().data.id;
  return { id, mid, base: `/v1/projects/${id}/milestones/${mid}` };
}

const activityTypes = async (mid: string) =>
  (await db.select().from(activities).where(eq(activities.milestoneId, mid))).map((a) => a.type);

describe("internal milestone complete / reopen", () => {
  it("completes a pending internal milestone", async () => {
    const { mid, base } = await milestone("internal");
    const res = await post(`${base}/complete`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("approved");
    expect(res.json().data.decided_by_name).toBeTruthy();
    expect(res.json().data.decided_at).not.toBeNull();
    expect(await activityTypes(mid)).toContain("milestone_completed");
  });

  it("refuses complete on a client project", async () => {
    const { base } = await milestone("client");
    const res = await post(`${base}/complete`);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe(KIND_MESSAGES.internalOnly);
  });

  it("refuses complete on an already completed milestone", async () => {
    const { base } = await milestone("internal");
    await post(`${base}/complete`);
    const res = await post(`${base}/complete`);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe(MESSAGES.badStatus);
  });

  it("reopens a completed internal milestone and clears the decision", async () => {
    const { id, mid, base } = await milestone("internal");
    await post(`${base}/complete`);
    const res = await post(`${base}/reopen`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ status: "in_progress", decided_at: null });
    const [row] = await db
      .select()
      .from(milestones)
      .where(and(eq(milestones.projectId, id), eq(milestones.id, mid)));
    expect(row).toMatchObject({ decidedBy: null, decidedByName: null, decisionNote: null });
    expect(await activityTypes(mid)).toContain("milestone_reopened");
  });

  it("refuses reopen of a pending milestone", async () => {
    const { base } = await milestone("internal");
    const res = await post(`${base}/reopen`);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe(MESSAGES.badStatus);
  });

  it("refuses reopen on a client project", async () => {
    const { base } = await milestone("client");
    expect((await post(`${base}/reopen`)).json().message).toBe(KIND_MESSAGES.internalOnly);
  });

  it("complete needs project:manage", async () => {
    const { base } = await milestone("internal");
    expect((await post(`${base}/complete`, viewer)).statusCode).toBe(403);
    expect((await post(`${base}/reopen`, viewer)).statusCode).toBe(403);
  });
});
