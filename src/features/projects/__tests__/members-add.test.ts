import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  fakeProvisioner,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import { ProvisioningError } from "../../../integrations/auth-provisioning.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let prov: ReturnType<typeof fakeProvisioner>;
let pm: string;
let pmB: string;
let client: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina" });
  pmB = await tokenFor(issuer, ["project:all"], { sub: "pm-b", orgId: ORG_B });
  client = await tokenFor(issuer, ["project:view"], { sub: "c-1" });
});
beforeEach(async () => {
  const test = await createTestDb();
  prov = fakeProvisioner();
  app = await buildApp({
    env: testEnv(issuer.issuer()),
    db: test.db,
    closeDb: test.close,
    provisioner: prov,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const call = (token: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

async function project(token = pm, code = "P1"): Promise<string> {
  return (await call(token, "POST", "/v1/projects", { code, name: "Proyek" })).json().data.id;
}

describe("POST /v1/projects/:id/members", () => {
  it("provisions the client, adds the member and returns the grant uncached", async () => {
    const id = await project();
    const res = await call(pm, "POST", `/v1/projects/${id}/members`, {
      email: " Klien@Contoh.ID ",
      name: " Pak Klien ",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json().data).toEqual({
      user_id: "u-klien@contoh.id",
      email: "klien@contoh.id",
      name: "Pak Klien",
      created: true,
      temporary_password: "Sementara-1234",
    });
    expect(prov.calls).toHaveLength(1);
    const members = (await call(pm, "GET", `/v1/projects/${id}/members`)).json().data;
    expect(members).toHaveLength(1);
    expect(members[0].user_id).toBe("u-klien@contoh.id");
    // The new member sees the project.
    const clientToken = await tokenFor(issuer, ["project:view"], { sub: "u-klien@contoh.id" });
    const list = (await call(clientToken, "GET", "/v1/projects")).json().data;
    expect(list.items.map((p: { id: string }) => p.id)).toEqual([id]);
  });

  it("is idempotent for an existing member", async () => {
    const id = await project();
    const body = { email: "a@x.id", name: "A" };
    await call(pm, "POST", `/v1/projects/${id}/members`, body);
    await call(pm, "POST", `/v1/projects/${id}/members`, body);
    expect((await call(pm, "GET", `/v1/projects/${id}/members`)).json().data).toHaveLength(1);
  });

  it("answers 404 and provisions nothing for another org's project", async () => {
    const idB = await project(pmB, "PB");
    const res = await call(pm, "POST", `/v1/projects/${idB}/members`, {
      email: "a@x.id",
      name: "A",
    });
    expect(res.statusCode).toBe(404);
    expect(prov.calls).toHaveLength(0);
    expect((await call(pmB, "GET", `/v1/projects/${idB}/members`)).json().data).toEqual([]);
  });

  it("answers 404 for an unknown project, 403 without manage, 422 for a bad body", async () => {
    const id = await project();
    const none = "00000000-0000-4000-8000-000000000999";
    const ok = { email: "a@x.id", name: "A" };
    expect((await call(pm, "POST", `/v1/projects/${none}/members`, ok)).statusCode).toBe(404);
    expect((await call(client, "POST", `/v1/projects/${id}/members`, ok)).statusCode).toBe(403);
    expect(
      (await call(pm, "POST", `/v1/projects/${id}/members`, { email: "nope", name: "A" }))
        .statusCode
    ).toBe(422);
    expect(prov.calls).toHaveLength(0);
  });

  it("answers 502 with the reason when provisioning fails, and adds no member", async () => {
    const id = await project();
    prov.state.fail = new ProvisioningError("x", "unknown_role", 422);
    const res = await call(pm, "POST", `/v1/projects/${id}/members`, {
      email: "a@x.id",
      name: "A",
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({
      message: "Gagal membuat akun klien, coba lagi",
      data: { reason: "unknown_role" },
    });
    expect((await call(pm, "GET", `/v1/projects/${id}/members`)).json().data).toEqual([]);

    prov.state.fail = new ProvisioningError("x");
    const res2 = await call(pm, "POST", `/v1/projects/${id}/members`, {
      email: "a@x.id",
      name: "A",
    });
    expect(res2.json().data.reason).toBe("unknown");
  });

  it("lets unexpected errors surface as 500", async () => {
    const id = await project();
    prov.provisionClient = async () => {
      throw new Error("boom");
    };
    const res = await call(pm, "POST", `/v1/projects/${id}/members`, {
      email: "a@x.id",
      name: "A",
    });
    expect(res.statusCode).toBe(500);
  });
});
