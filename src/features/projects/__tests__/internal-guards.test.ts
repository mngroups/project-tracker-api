import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import { bearer, startTestIssuer, testEnv, tokenFor } from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import { KIND_MESSAGES } from "../kind.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let pm: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
});
beforeEach(async () => {
  const test = await createTestDb();
  app = await buildApp({ env: testEnv(issuer.issuer()), db: test.db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT";
const call = (method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(pm), payload });

async function projectWithMilestone(kind: "client" | "internal") {
  const id = (await call("POST", "/v1/projects", { name: "P", kind })).json().data.id;
  const mid = (await call("POST", `/v1/projects/${id}/milestones`, { title: "Desain" })).json().data
    .id;
  return { id, mid };
}

const BILLING_BODY = {
  contract_value: 10_000_000,
  ppn_enabled: false,
  pph23_enabled: false,
  billing_name: null,
  billing_address: null,
  billing_npwp: null,
  billing_email: null,
};
const TERM_BODY = {
  label: "DP",
  amount: 1_000_000,
  trigger: "project_start",
  milestone_id: null,
  due_on: null,
};
const UAT_BODY = { starts_at: "2027-01-10T09:00:00+07:00" };

function expectClientOnly(res: { statusCode: number; json(): { message: string } }) {
  expect(res.statusCode).toBe(422);
  expect(res.json().message).toBe(KIND_MESSAGES.clientOnly);
}

describe("client-only features on internal projects", () => {
  it("refuses billing writes and still answers the read", async () => {
    const { id } = await projectWithMilestone("internal");
    expectClientOnly(await call("PUT", `/v1/projects/${id}/billing`, BILLING_BODY));
    expectClientOnly(
      await call("POST", `/v1/projects/${id}/billing/preset`, { scheme: "lump_sum", at: "end" })
    );
    expectClientOnly(await call("POST", `/v1/projects/${id}/payment-terms`, TERM_BODY));
    expect((await call("GET", `/v1/projects/${id}/billing`)).statusCode).toBe(200);
  });

  it("refuses a UAT session", async () => {
    const { id, mid } = await projectWithMilestone("internal");
    expectClientOnly(await call("POST", `/v1/projects/${id}/milestones/${mid}/uat`, UAT_BODY));
  });

  it("refuses submit, approve and request-changes and leaves the status alone", async () => {
    const { id, mid } = await projectWithMilestone("internal");
    for (const path of ["submit", "approve", "request-changes"]) {
      expectClientOnly(
        await call("POST", `/v1/projects/${id}/milestones/${mid}/${path}`, { note: "x" })
      );
    }
    const detail = (await call("GET", `/v1/projects/${id}`)).json().data;
    expect(detail.milestones[0].status).toBe("pending");
  });

  it("client projects keep billing, UAT and approvals", async () => {
    const { id, mid } = await projectWithMilestone("client");
    expect((await call("PUT", `/v1/projects/${id}/billing`, BILLING_BODY)).statusCode).toBe(200);
    expect((await call("POST", `/v1/projects/${id}/payment-terms`, TERM_BODY)).statusCode).toBe(
      201
    );
    expect(
      (await call("POST", `/v1/projects/${id}/milestones/${mid}/submit`, {})).json().data.status
    ).toBe("awaiting_approval");
    const other = await projectWithMilestone("client");
    expect(
      (await call("POST", `/v1/projects/${other.id}/milestones/${other.mid}/uat`, UAT_BODY))
        .statusCode
    ).toBe(201);
  });
});
