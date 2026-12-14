import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"]);
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const create = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/v1/projects", headers: bearer(pm), payload });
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
