import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  CRON_TEST_SECRET,
  callerFixture,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { invoices } from "../../../db/schema/index.js";
import { createProjectsRepository } from "../../projects/repository.js";
import { createBillingRepository } from "../repository.js";
import { createBillingService } from "../service.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
    sub: "client-1",
  });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db: test.db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const call = (token: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

async function setup() {
  const project = (await call(pm, "POST", "/v1/projects", { code: "P", name: "P" })).json().data.id;
  await addMember(db, project, "client-1");
  const mid = (await call(pm, "POST", `/v1/projects/${project}/milestones`, { title: "M" })).json()
    .data.id;
  const billing = createBillingService(createBillingRepository(db), createProjectsRepository(db));
  const caller = callerFixture();
  await billing.putProjectBilling(caller, project, {
    contract_value: 1_000,
    ppn_enabled: false,
    pph23_enabled: false,
    billing_name: "K",
    billing_address: null,
    billing_npwp: null,
    billing_email: null,
  });
  await billing.applyPreset(caller, project, {
    scheme: "dp_terms",
    percents: [30, 40, 30],
    middle: [{ trigger: "milestone_approved", milestone_id: mid }],
  });
  return { project, mid };
}

describe("billing triggers in the app", () => {
  it("drafts the milestone's term when the client approves it", async () => {
    const { project, mid } = await setup();
    const base = `/v1/projects/${project}/milestones/${mid}`;
    await call(pm, "POST", `${base}/submit`, {});
    expect((await call(client, "POST", `${base}/approve`, {})).statusCode).toBe(200);
    expect((await db.select().from(invoices)).map((i) => i.subtotal)).toEqual([400]);
  });

  it("drafts the DP when the project starts", async () => {
    const { project } = await setup();
    const res = await call(pm, "PATCH", `/v1/projects/${project}`, { status: "in_progress" });
    expect(res.statusCode).toBe(200);
    expect((await db.select().from(invoices)).map((i) => i.subtotal)).toEqual([300]);
  });

  it("runs billing in the daily cron", async () => {
    await setup();
    const res = await app.inject({
      method: "GET",
      url: "/internal/cron/daily",
      headers: { authorization: `Bearer ${CRON_TEST_SECRET}` },
    });
    expect(res.statusCode).toBe(200);
  });
});
