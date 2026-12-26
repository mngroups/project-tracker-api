import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { invoicePaymentAttempts, orgPaymentGateways } from "../../../db/schema/index.js";
import { createGatewayService } from "../gateway-service.js";
import { createPaymentsRepository } from "../repository.js";

const KEY = Buffer.alloc(32, 7);
const PAYMENT_ENV = {
  PAYMENT_CREDENTIALS_KEY: KEY.toString("base64"),
  PAY_LINK_SECRET: "pay-link-secret-0123456789-0123456789",
  PUBLIC_API_URL: "https://api.example.test",
  APP_URL: "https://app.example.test",
};
const KEYS = {
  server_key: "SB-Mid-server-aaa",
  signature_key: "signature-aaa",
  client_key: "SB-Mid-client-aaa",
};
const OTHER_KEYS = {
  server_key: "SB-Mid-server-bbb",
  signature_key: "signature-bbb",
  client_key: "SB-Mid-client-bbb",
};
const RUNNING = "Masih ada pembayaran yang berjalan, coba lagi nanti";
const DISABLED = "Pembayaran online belum diaktifkan";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let close: () => Promise<void>;
let pm: string;
let client: string;
let other: string;
let cancels: { url: string; authorization: string }[];
/** What Midtrans answers to a cancel, by order id; default 200. "down" never answers. */
let answers: Record<string, number | "down">;

const midtransFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const headers = init?.headers as Record<string, string>;
  cancels.push({ url, authorization: headers.authorization ?? "" });
  const orderId = url.split("/").at(-2) ?? "";
  const answer = answers[orderId] ?? 200;
  if (answer === "down") throw new TypeError("network");
  return new Response(JSON.stringify({ status_code: String(answer) }), { status: 200 });
};

const appWith = (overrides: Record<string, string>) =>
  buildApp({ env: testEnv(issuer.issuer(), overrides), db, midtransFetch });

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
    sub: "client-1",
  });
  other = await tokenFor(issuer, ["project:all"], { orgId: ORG_B, sub: "user-b" });
});
beforeEach(async () => {
  cancels = [];
  answers = {};
  ({ db, close } = await createTestDb());
  app = await appWith(PAYMENT_ENV);
});
afterEach(async () => {
  await app.close();
  await close();
});
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });
const get = (token = pm) => call(token, "GET", "/v1/payment-gateway");
const put = (body: object = KEYS, token = pm) => call(token, "PUT", "/v1/payment-gateway", body);
const del = (token = pm) => call(token, "DELETE", "/v1/payment-gateway");

const row = async () => {
  const [r] = await db.select().from(orgPaymentGateways).where(eq(orgPaymentGateways.orgId, ORG_A));
  if (!r) throw new Error("no gateway row");
  return r;
};

const service = () =>
  createGatewayService(createPaymentsRepository(db), {
    config: { key: KEY, publicApiUrl: PAYMENT_ENV.PUBLIC_API_URL },
  });

async function invoice(): Promise<string> {
  const project = (await call(pm, "POST", "/v1/projects", { code: "P", name: "P" })).json().data.id;
  await addMember(db, project, "client-1");
  await call(pm, "PUT", "/v1/billing-profile", {
    issuer_name: "PT Monexa Digital",
    issuer_address: "Jl. Contoh 1",
    issuer_npwp: null,
    issuer_phone: null,
    issuer_email: null,
    bank_name: "BCA",
    bank_account: "123",
    bank_holder: "PT Monexa Digital",
    invoice_prefix: "INV",
    default_due_days: 14,
    footer_note: "",
  });
  await call(pm, "PUT", `/v1/projects/${project}/billing`, {
    contract_value: 20_000_000,
    ppn_enabled: true,
    pph23_enabled: false,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: null,
  });
  const preset = await call(pm, "POST", `/v1/projects/${project}/billing/preset`, {
    scheme: "lump_sum",
    at: "start",
  });
  const term = preset.json().data.terms[0].id;
  const draft = await call(pm, "POST", `/v1/projects/${project}/payment-terms/${term}/invoice`);
  expect(draft.statusCode).toBe(201);
  return draft.json().data.id;
}

async function attempt(invoiceId: string, orderId: string, expiresInMs = 3_600_000) {
  await db.insert(invoicePaymentAttempts).values({
    orgId: ORG_A,
    invoiceId,
    orderId,
    grossAmount: 1000,
    pph23Portion: 0,
    snapToken: "snap",
    redirectUrl: "https://snap.test",
    mode: "sandbox",
    expiresAt: new Date(Date.now() + expiresInMs),
  });
}

const statuses = async () =>
  Object.fromEntries(
    (await db.select().from(invoicePaymentAttempts)).map((a) => [a.orderId, a.status])
  );

describe("payment gateway routes", () => {
  it("reports not connected before any PUT", async () => {
    expect((await get()).json().data).toEqual({
      connected: false,
      enabled: true,
      mode: null,
      client_key: null,
      connected_at: null,
      webhook_url: null,
    });
    expect((await del()).statusCode).toBe(200);
  });

  it("PUT stores sealed keys and GET never returns them", async () => {
    const res = await put({ ...KEYS, server_key: `  ${KEYS.server_key}  ` });
    expect(res.statusCode).toBe(200);
    const stored = await row();
    expect(stored.serverKeyEnc).not.toContain(KEYS.server_key);
    expect(stored.signatureKeyEnc).not.toContain(KEYS.signature_key);
    expect(stored.publicId).toMatch(/^[0-9a-f]{32}$/);
    expect(service().openGateway(stored)).toEqual({
      serverKey: KEYS.server_key,
      signatureKey: KEYS.signature_key,
      previousSignatureKey: null,
      clientKey: KEYS.client_key,
      mode: "sandbox",
      connected: true,
    });
    const view = await get();
    expect(view.json().data).toEqual({
      connected: true,
      enabled: true,
      mode: "sandbox",
      client_key: KEYS.client_key,
      connected_at: stored.connectedAt.toISOString(),
      webhook_url: `https://api.example.test/v1/webhooks/midtrans/${stored.publicId}`,
    });
    for (const body of [res.body, view.body]) {
      expect(body).not.toContain("server_key");
      expect(body).not.toContain(KEYS.server_key);
      expect(body).not.toContain(KEYS.signature_key);
    }
  });

  it("rejects a production client key with a sandbox server key", async () => {
    const res = await put({ ...KEYS, client_key: "Mid-client-prod" });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe("Client Key harus dari mode yang sama dengan Server Key");
    expect((await get()).json().data.connected).toBe(false);
  });

  it("requires all three keys", async () => {
    const res = await put({ server_key: " ", signature_key: "", client_key: "x".repeat(201) });
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain("Server Key wajib diisi");
    expect(res.body).toContain("Signature Key wajib diisi");
    expect(res.body).toContain("Client Key maksimal 200 karakter");
    expect((await put({})).body).toContain("Client Key wajib diisi");
  });

  it("answers 503 Pembayaran online belum diaktifkan when env is unset", async () => {
    await put();
    await app.close();
    app = await appWith({});
    for (const res of [await put(), await del()]) {
      expect(res.statusCode).toBe(503);
      expect(res.json().message).toBe(DISABLED);
    }
    expect((await get()).json().data).toMatchObject({
      connected: true,
      enabled: false,
      webhook_url: null,
    });
    expect((await row()).disconnectedAt).toBeNull();
  });

  it("client role gets 403", async () => {
    for (const res of [await get(client), await put(KEYS, client), await del(client)]) {
      expect(res.statusCode).toBe(403);
    }
  });

  it("org B cannot see org A's gateway", async () => {
    await put();
    expect((await get(other)).json().data.connected).toBe(false);
    expect((await del(other)).statusCode).toBe(200);
    expect((await row()).disconnectedAt).toBeNull();
  });

  it("replacing keys keeps public_id and the previous signature key for 25 hours", async () => {
    await put();
    const before = await row();
    const start = Date.now();
    expect((await put(OTHER_KEYS)).statusCode).toBe(200);
    const after = await row();
    expect(after.publicId).toBe(before.publicId);
    expect(after.previousSignatureKeyEnc).toBe(before.signatureKeyEnc);
    const until = after.previousKeyUntil?.getTime() ?? 0;
    expect(until - start).toBeGreaterThanOrEqual(25 * 3_600_000);
    expect(until - Date.now()).toBeLessThanOrEqual(25 * 3_600_000);
    expect(service().openGateway(after)).toMatchObject({
      serverKey: OTHER_KEYS.server_key,
      signatureKey: OTHER_KEYS.signature_key,
      previousSignatureKey: KEYS.signature_key,
    });
    // Saving the same Signature Key again must not push the old one out.
    await put(OTHER_KEYS);
    expect(service().openGateway(await row()).previousSignatureKey).toBe(KEYS.signature_key);
  });

  it("openGateway hides the previous signature key after previous_key_until", async () => {
    await put();
    await put(OTHER_KEYS);
    await db.update(orgPaymentGateways).set({ previousKeyUntil: new Date(Date.now() - 1000) });
    expect(service().openGateway(await row()).previousSignatureKey).toBeNull();
  });

  it("DELETE is soft: keeps the row and keys, and PUT reconnects with the same public_id", async () => {
    await put();
    const before = await row();
    const res = await del();
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ connected: false, webhook_url: null });
    expect((await get()).json().data).toMatchObject({
      connected: false,
      mode: null,
      client_key: null,
    });
    const gone = await row();
    expect(gone.disconnectedAt).toBeInstanceOf(Date);
    expect(gone.serverKeyEnc).toBe(before.serverKeyEnc);
    expect(gone.signatureKeyEnc).toBe(before.signatureKeyEnc);
    const repo = createPaymentsRepository(db);
    const found = await repo.gatewayByPublicId(before.publicId);
    expect(found && service().openGateway(found)).toMatchObject({
      signatureKey: KEYS.signature_key,
      connected: false,
    });

    expect((await put(OTHER_KEYS)).statusCode).toBe(200);
    const back = await row();
    expect(back.publicId).toBe(before.publicId);
    expect(back.disconnectedAt).toBeNull();
    expect(service().openGateway(back).previousSignatureKey).toBe(KEYS.signature_key);
    expect((await get()).json().data.connected).toBe(true);
  });

  it("DELETE cancels pending unexpired attempts at Midtrans and marks them failed", async () => {
    await put();
    const id = await invoice();
    await attempt(id, "INV-live");
    await attempt(id, "INV-old", -1000);
    expect((await del()).statusCode).toBe(200);
    expect(cancels).toEqual([
      {
        url: "https://api.sandbox.midtrans.com/v2/INV-live/cancel",
        authorization: `Basic ${Buffer.from(`${KEYS.server_key}:`).toString("base64")}`,
      },
    ]);
    expect(await statuses()).toEqual({ "INV-live": "failed", "INV-old": "pending" });
  });

  it.each([404, 412])("a cancel answering %i counts as done", async (code) => {
    await put();
    await attempt(await invoice(), "INV-final");
    answers["INV-final"] = code;
    expect((await del()).statusCode).toBe(200);
    expect(await statuses()).toEqual({ "INV-final": "failed" });
  });

  it.each([500, "down"] as const)(
    "DELETE answers 409 when a cancel fails (%s), and keeps the gateway",
    async (answer) => {
      await put();
      const id = await invoice();
      await attempt(id, "INV-ok");
      await attempt(id, "INV-bad");
      answers["INV-bad"] = answer;
      const res = await del();
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe(RUNNING);
      expect((await row()).disconnectedAt).toBeNull();
      expect(await statuses()).toEqual({ "INV-ok": "failed", "INV-bad": "pending" });
    }
  );

  // Keys revoked or regenerated in Midtrans can no longer cancel anything: they must not lock
  // the org out of replacing them.
  it.each([
    ["PUT", () => put(OTHER_KEYS)],
    ["DELETE", () => del()],
  ])("%s goes through when the old keys answer a cancel with 401", async (_method, change) => {
    await put();
    await attempt(await invoice(), "INV-revoked");
    answers["INV-revoked"] = 401;
    expect((await change()).statusCode).toBe(200);
    expect(await statuses()).toEqual({ "INV-revoked": "failed" });
  });

  it("warns about a 401 cancel without keys or Midtrans' answer", async () => {
    await put();
    await attempt(await invoice(), "INV-revoked");
    const warn = vi.fn();
    const revoked: typeof fetch = async () =>
      new Response(JSON.stringify({ status_message: "secret body" }), { status: 401 });
    const gateways = createGatewayService(createPaymentsRepository(db), {
      config: { key: KEY, publicApiUrl: PAYMENT_ENV.PUBLIC_API_URL },
      fetch: revoked,
      log: { warn },
    });
    await gateways.disconnect({ orgId: ORG_A } as Parameters<typeof gateways.disconnect>[0]);
    expect(warn).toHaveBeenCalledWith(
      { orgId: ORG_A, orderId: "INV-revoked" },
      "Midtrans refused the old keys, attempt marked failed without cancelling"
    );
  });

  it("PUT with keys of a different merchant also cancels pending attempts first", async () => {
    await put();
    const before = await row();
    await attempt(await invoice(), "INV-live");
    answers["INV-live"] = 500;
    const refused = await put(OTHER_KEYS);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toBe(RUNNING);
    expect((await row()).serverKeyEnc).toBe(before.serverKeyEnc);

    answers = {};
    expect((await put(OTHER_KEYS)).statusCode).toBe(200);
    // With the keys that created the transaction, not the new ones.
    expect(cancels.at(-1)?.authorization).toBe(
      `Basic ${Buffer.from(`${KEYS.server_key}:`).toString("base64")}`
    );
    expect(await statuses()).toEqual({ "INV-live": "failed" });
  });
});
