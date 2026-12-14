import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  fakeProvisioner,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { milestones, projects, uatSessions } from "../../../db/schema/index.js";
import { KIND_MESSAGES } from "../kind.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let prov: ReturnType<typeof fakeProvisioner>;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"]);
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  prov = fakeProvisioner();
  app = await buildApp({
    env: testEnv(issuer.issuer()),
    db,
    closeDb: test.close,
    provisioner: prov,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const create = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/v1/projects", headers: bearer(pm), payload });
const patch = (id: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: `/v1/projects/${id}`, headers: bearer(pm), payload });
const get = (token: string, url: string) => app.inject({ url, headers: bearer(token) });

describe("project kind", () => {
  it("creates an internal project", async () => {
    const res = await create({ name: "Ops", kind: "internal" });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.kind).toBe("internal");
  });

  it("defaults kind to client", async () => {
    const res = await create({ name: "Website" });
    expect(res.json().data.kind).toBe("client");
  });

  it("filters the list by kind", async () => {
    await create({ name: "Website" });
    await create({ name: "Ops", kind: "internal" });
    const data = (await get(pm, "/v1/projects?kind=internal")).json().data;
    expect(data.total).toBe(1);
    expect(data.items[0].kind).toBe("internal");
    expect((await get(pm, "/v1/projects")).json().data.total).toBe(2);
  });

  it("client never lists internal projects", async () => {
    const clientProject = (await create({ name: "Website" })).json().data.id;
    await addMember(db, clientProject, "user-1");
    const internal = (await create({ name: "Ops", kind: "internal" })).json().data.id;
    const list = (await get(client, "/v1/projects")).json().data;
    expect(list.items.map((p: { id: string }) => p.id)).toEqual([clientProject]);
    expect((await get(client, `/v1/projects/${internal}`)).statusCode).toBe(404);
  });
});

describe("client-only fields and kind switch", () => {
  const clientProject = async (payload: Record<string, unknown> = {}) =>
    (await create({ name: "Website", ...payload })).json().data;
  const addMilestone = async (projectId: string, status: "awaiting_approval" | "pending") => {
    const [row] = await db
      .insert(milestones)
      .values({
        orgId: (await db.select().from(projects).where(eq(projects.id, projectId)))[0]!.orgId,
        projectId,
        title: "Desain",
        position: 1,
        status,
      })
      .returning();
    return row!;
  };
  const expectRefused = (res: { statusCode: number; json(): { message: string } }, msg: string) => {
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe(msg);
  };

  it("refuses client fields on an internal create", async () => {
    expectRefused(
      await create({ name: "Ops", kind: "internal", pm_email: "a@b.co" }),
      KIND_MESSAGES.clientOnly
    );
    expectRefused(
      await create({ name: "Ops", kind: "internal", staging_url: "https://s.example.com" }),
      KIND_MESSAGES.clientOnly
    );
  });

  it("allows pm_name on internal", async () => {
    const res = await create({ name: "Ops", kind: "internal", pm_name: "Rina" });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.pm_name).toBe("Rina");
  });

  it("allows blank client fields on an internal create", async () => {
    const res = await create({ name: "Ops", kind: "internal", pm_email: "", staging_url: null });
    expect(res.statusCode).toBe(201);
  });

  it("refuses switch to internal while a milestone awaits approval", async () => {
    const p = await clientProject();
    await addMilestone(p.id, "awaiting_approval");
    expectRefused(await patch(p.id, { kind: "internal" }), KIND_MESSAGES.switchBlocked);
    expect((await get(pm, `/v1/projects/${p.id}`)).json().data.kind).toBe("client");
  });

  it("refuses switch to internal with a client member", async () => {
    const p = await clientProject();
    await addMember(db, p.id, "user-9");
    expectRefused(await patch(p.id, { kind: "internal" }), KIND_MESSAGES.switchBlocked);
  });

  it("refuses switch to internal with billing set up", async () => {
    const p = await clientProject();
    await db.update(projects).set({ contractValue: 1_000_000 }).where(eq(projects.id, p.id));
    expectRefused(await patch(p.id, { kind: "internal" }), KIND_MESSAGES.switchBlocked);
  });

  it("refuses switch to internal with a UAT session", async () => {
    const p = await clientProject();
    const m = await addMilestone(p.id, "pending");
    await db.insert(uatSessions).values({
      orgId: m.orgId,
      projectId: p.id,
      milestoneId: m.id,
      round: 1,
      startsAt: new Date(),
      createdBy: "user-1",
    });
    expectRefused(await patch(p.id, { kind: "internal" }), KIND_MESSAGES.switchBlocked);
  });

  it("switch to internal clears client contact fields", async () => {
    const p = await clientProject({
      pm_email: "rina@flowkind.id",
      pm_phone: "081234567890",
      staging_url: "https://staging.example.com",
      staging_version: "1.2",
    });
    await addMilestone(p.id, "pending");
    const res = await patch(p.id, { kind: "internal" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      kind: "internal",
      pm_email: null,
      pm_phone: null,
      staging_url: null,
      staging_version: null,
    });
  });

  it("switch to client with client fields in one request is allowed", async () => {
    const p = (await create({ name: "Ops", kind: "internal" })).json().data;
    const res = await patch(p.id, { kind: "client", pm_email: "rina@flowkind.id" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ kind: "client", pm_email: "rina@flowkind.id" });
  });

  it("switch to internal while sending client fields is refused", async () => {
    const p = await clientProject();
    expectRefused(
      await patch(p.id, { kind: "internal", pm_email: "rina@flowkind.id" }),
      KIND_MESSAGES.clientOnly
    );
  });

  it("refuses client fields on an existing internal project", async () => {
    const p = (await create({ name: "Ops", kind: "internal" })).json().data;
    expectRefused(await patch(p.id, { pm_phone: "081234567890" }), KIND_MESSAGES.clientOnly);
    expect((await patch(p.id, { name: "Ops 2" })).statusCode).toBe(200);
  });

  it("refuses adding a member to an internal project", async () => {
    const p = (await create({ name: "Ops", kind: "internal" })).json().data;
    const res = await app.inject({
      method: "POST",
      url: `/v1/projects/${p.id}/members`,
      headers: bearer(pm),
      payload: { email: "klien@contoh.id", name: "Klien" },
    });
    expectRefused(res, KIND_MESSAGES.clientOnly);
    expect(prov.calls).toHaveLength(0);
  });
});
