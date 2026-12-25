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
import { buildApp, redactIntakeUrl } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { invoicePaymentAttempts, invoices } from "../../../db/schema/index.js";
import { payTokenOf, tokenHash } from "../pay-token.js";

const SECRET = "pay-link-secret-0123456789-0123456789";
const PAYMENT_ENV = {
  PAYMENT_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64"),
  PAY_LINK_SECRET: SECRET,
  PUBLIC_API_URL: "https://api.example.test/",
  APP_URL: "https://app.example.test",
};
const SANDBOX = {
  server_key: "SB-Mid-server-aaa",
  signature_key: "signature-aaa",
  client_key: "SB-Mid-client-aaa",
};
const PRODUCTION = {
  server_key: "Mid-server-ppp",
  signature_key: "signature-ppp",
  client_key: "Mid-client-ppp",
};
const NOTHING_DUE = "Tidak ada tagihan yang perlu dibayar";
const NOT_FOUND = "Link tidak ditemukan";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let close: () => Promise<void>;
let pm: string;
let client: string;
let other: string;
let snaps: { url: string; headers: Record<string, string>; body: any }[];
let snapDown: boolean;

const midtransFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  if (!url.endsWith("/snap/v1/transactions")) {
    return new Response(JSON.stringify({ status_code: "200" }), { status: 200 });
  }
  if (snapDown) throw new TypeError("network");
  snaps.push({
    url,
    headers: init?.headers as Record<string, string>,
    body: JSON.parse(String(init?.body)),
  });
  const n = snaps.length;
  return new Response(
    JSON.stringify({ token: `snap-${n}`, redirect_url: `https://snap.test/${n}` }),
    { status: 201 }
  );
};

const appWith = (env: Record<string, string>) =>
  buildApp({ env: testEnv(issuer.issuer(), env), db, midtransFetch });

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { orgSlug: "contoh" });
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
    sub: "client-1",
  });
  other = await tokenFor(issuer, ["project:all"], { orgId: ORG_B, sub: "user-b" });
});
beforeEach(async () => {
  snaps = [];
  snapDown = false;
  ({ db, close } = await createTestDb());
  app = await appWith(PAYMENT_ENV);
});
afterEach(async () => {
  await app.close();
  await close();
});
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });
const view = (token: string) => app.inject({ method: "GET", url: `/v1/pay/${token}` });
const checkout = (token: string) =>
  app.inject({ method: "POST", url: `/v1/pay/${token}/checkout` });
const detail = async (id: string, as = pm) =>
  (await call(as, "GET", `/v1/invoices/${id}`)).json().data;
const connect = async (keys = SANDBOX, as = pm) =>
  expect((await call(as, "PUT", "/v1/payment-gateway", keys)).statusCode).toBe(200);

/** An issued Rp10.000.000 + PPN invoice (total 11.099.999) with PPh 23 on. */
async function issued(as = pm, code = "P"): Promise<string> {
  const project = (await call(as, "POST", "/v1/projects", { code, name: `Proyek ${code}` })).json()
    .data.id;
  if (as === pm) await addMember(db, project, "client-1");
  await call(as, "PUT", "/v1/billing-profile", {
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
  await call(as, "PUT", `/v1/projects/${project}/billing`, {
    contract_value: 10_000_000,
    ppn_enabled: true,
    pph23_enabled: true,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: "klien@example.test",
  });
  const preset = await call(as, "POST", `/v1/projects/${project}/billing/preset`, {
    scheme: "lump_sum",
    at: "start",
  });
  const term = preset.json().data.terms[0].id;
  const draft = await call(as, "POST", `/v1/projects/${project}/payment-terms/${term}/invoice`);
  const id = draft.json().data.id;
  const res = await call(as, "POST", `/v1/invoices/${id}/issue`, { issue_date: "2026-12-07" });
  expect(res.statusCode).toBe(200);
  return id;
}

const tokenOfUrl = (url: string) => url.split("/").at(-1) as string;
async function linkOf(id: string, as = pm): Promise<string> {
  const url = (await detail(id, as)).pay_url as string;
  expect(url).toMatch(/^https:\/\/app\.example\.test\/bayar\/[A-Za-z0-9_-]{32}$/);
  return tokenOfUrl(url);
}
const pay = (id: string, amount: number, pph23 = 0) =>
  call(pm, "POST", `/v1/invoices/${id}/payments`, {
    paid_on: "2026-12-08",
    amount_received: amount,
    pph23_withheld: pph23,
    reference: "",
  });
const attempts = () => db.select().from(invoicePaymentAttempts);

describe("pay token", () => {
  it("is 32 url-safe characters, different per invoice, version and secret", () => {
    const token = payTokenOf("a", 1, SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(payTokenOf("a", 1, SECRET)).toBe(token);
    expect(
      new Set([
        token,
        payTokenOf("b", 1, SECRET),
        payTokenOf("a", 2, SECRET),
        payTokenOf("a", 1, "x"),
      ]).size
    ).toBe(4);
    expect(tokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is redacted from request logs", () => {
    expect(redactIntakeUrl("/v1/pay/abc")).toBe("/v1/pay/:token");
    expect(redactIntakeUrl("/v1/pay/abc/checkout")).toBe("/v1/pay/:token/checkout");
  });
});

describe("public pay view", () => {
  it("view shows amount_due and the PPh line", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    const res = await view(token);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const number = (await detail(id)).number;
    expect(res.json().data).toEqual({
      state: "payable",
      org_name: "PT Monexa Digital",
      logo_url: `${issuer.issuer()}/branding/orgs/contoh/logo`,
      invoice_number: number,
      project_name: "Proyek P",
      issue_date: "2026-12-07",
      due_date: "2026-12-21",
      total: 11_099_999,
      settled: 0,
      pph23: { enabled: true, amount: 200_000, base: 10_000_000 },
      amount_due: 10_899_999,
      bank: { name: "BCA", account: "123", holder: "PT Monexa Digital" },
      sandbox: true,
      popup: { client_key: SANDBOX.client_key, sandbox: true },
      waiting: false,
    });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect(row?.payTokenHash).toBe(tokenHash(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("unknown or rotated token answers 404", async () => {
    await connect();
    await linkOf(await issued());
    const res = await view("x".repeat(32));
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe(NOT_FOUND);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await checkout("x".repeat(32))).statusCode).toBe(404);
  });

  it("a token never reads another org's invoice", async () => {
    await connect();
    const a = await issued();
    // Issued before org B connects, so no link has been handed out for it yet.
    const b = await issued(other, "B");
    await connect(SANDBOX, other);
    const tokenA = await linkOf(a);
    // Forged for org B's invoice id: without the secret no stored hash matches.
    expect((await view(payTokenOf(b, 1, "guessed-secret"))).statusCode).toBe(404);
    // Not yet handed out, so no hash is stored for it.
    expect((await view(payTokenOf(b, 1, SECRET))).statusCode).toBe(404);
    const tokenB = await linkOf(b, other);
    expect((await view(tokenB)).json().data.project_name).toBe("Proyek B");
    expect((await view(tokenA)).json().data.project_name).toBe("Proyek P");
    expect((await view(payTokenOf(b, 2, SECRET))).statusCode).toBe(404);
    expect((await call(pm, "POST", `/v1/invoices/${b}/pay-link/rotate`)).statusCode).toBe(404);
  });

  it("paid invoice shows state paid without popup", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    await pay(id, 10_899_999, 200_000);
    const data = (await view(token)).json().data;
    expect(data).toMatchObject({ state: "paid", popup: null, amount_due: 0, waiting: false });
    expect((await detail(id)).pay_url).toBeNull();
  });

  it("has nothing left to pay once only the PPh 23 is outstanding", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    await pay(id, 10_899_999);
    expect((await view(token)).json().data).toMatchObject({
      state: "paid",
      amount_due: 0,
      popup: null,
    });
    expect((await checkout(token)).statusCode).toBe(409);
  });

  it("void shows state void", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    expect((await call(pm, "POST", `/v1/invoices/${id}/void`)).statusCode).toBe(200);
    expect((await view(token)).json().data).toMatchObject({ state: "void", popup: null });
    expect((await checkout(token)).statusCode).toBe(409);
    expect((await app.inject(`/v1/pay/${token}/pdf`)).statusCode).toBe(404);
  });

  it("shows unavailable after disconnect", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    expect((await call(pm, "DELETE", "/v1/payment-gateway")).statusCode).toBe(200);
    expect((await view(token)).json().data).toMatchObject({
      state: "unavailable",
      popup: null,
      bank: { name: "BCA" },
    });
    const res = await checkout(token);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe(NOTHING_DUE);
    expect((await detail(id)).pay_url).toBeNull();
    expect(snaps).toEqual([]);
  });
});

describe("checkout", () => {
  it("checkout creates a Snap transaction for amount_due with the override notification URL", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    const res = await checkout(token);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json().data).toEqual({
      token: "snap-1",
      redirect_url: "https://snap.test/1",
      client_key: SANDBOX.client_key,
      sandbox: true,
    });
    const [snap] = snaps;
    expect(snap?.url).toBe("https://app.sandbox.midtrans.com/snap/v1/transactions");
    expect(snap?.headers["X-Override-Notification"]).toMatch(
      /^https:\/\/api\.example\.test\/v1\/webhooks\/midtrans\/[0-9a-f]{32}$/
    );
    const number = (await detail(id)).number as string;
    expect(snap?.body.transaction_details.gross_amount).toBe(10_899_999);
    expect(snap?.body.item_details[0].name).toBe(`Invoice ${number}`);
    expect(snap?.body.customer_details).toEqual({
      first_name: "PT Klien",
      email: "klien@example.test",
    });
    const [row] = await attempts();
    expect(row).toMatchObject({
      orgId: ORG_A,
      invoiceId: id,
      grossAmount: 10_899_999,
      pph23Portion: 200_000,
      snapToken: "snap-1",
      redirectUrl: "https://snap.test/1",
      mode: "sandbox",
      status: "pending",
    });
    expect(row?.orderId).toBe(snap?.body.transaction_details.order_id);
    expect(row?.orderId).toMatch(new RegExp(`^PT-${number.replaceAll("/", "")}-[0-9a-z]{6}$`));
    expect(row?.orderId.length).toBeLessThanOrEqual(50);
    const hours = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect((await view(token)).json().data.waiting).toBe(true);
  });

  it("checkout starts Midtrans' expiry at the attempt's own clock and returns to the pay page", async () => {
    await connect();
    const token = await linkOf(await issued());
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T18:02:03.456Z") });
    try {
      await checkout(token);
    } finally {
      vi.useRealTimers();
    }
    expect(snaps[0]?.body.expiry).toEqual({
      start_time: "2027-01-01 01:02:03 +0700",
      unit: "hour",
      duration: 24,
    });
    expect(snaps[0]?.body.callbacks).toEqual({
      finish: `https://app.example.test/bayar/${token}`,
    });
    const [row] = await attempts();
    expect(row?.expiresAt.toISOString()).toBe("2027-01-01T18:02:03.000Z");
  });

  it("checkout reuses a pending unexpired attempt with the same amount", async () => {
    await connect();
    const token = await linkOf(await issued());
    const first = (await checkout(token)).json().data;
    expect((await checkout(token)).json().data).toEqual(first);
    expect(snaps).toHaveLength(1);
    expect(await attempts()).toHaveLength(1);
  });

  it("checkout makes a new attempt when the pending one has expired", async () => {
    await connect();
    const token = await linkOf(await issued());
    await checkout(token);
    await db.update(invoicePaymentAttempts).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await view(token)).json().data.waiting).toBe(false);
    expect((await checkout(token)).json().data.token).toBe("snap-2");
  });

  it("checkout makes a new attempt when the amount changed", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    await checkout(token);
    await pay(id, 1_000_000);
    expect((await checkout(token)).json().data.token).toBe("snap-2");
    expect(snaps.at(-1)?.body.transaction_details.gross_amount).toBe(9_899_999);
    expect((await attempts()).map((a) => a.status)).toEqual(["pending", "pending"]);
  });

  it("checkout makes a new attempt when only the PPh 23 portion changed", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    await checkout(token);
    await db.update(invoicePaymentAttempts).set({ pph23Portion: 0 });
    expect((await checkout(token)).json().data.token).toBe("snap-2");
  });

  it("refuses checkout when nothing is due", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    await pay(id, 10_899_999, 200_000);
    const res = await checkout(token);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe(NOTHING_DUE);
    expect(snaps).toEqual([]);
  });

  it("answers 502 and stores nothing when Midtrans cannot be reached", async () => {
    await connect();
    const token = await linkOf(await issued());
    snapDown = true;
    const res = await checkout(token);
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toBe("Pembayaran online sedang bermasalah, coba lagi nanti");
    expect(res.body).not.toContain(SANDBOX.server_key);
    expect(await attempts()).toEqual([]);
  });

  it("is rate limited to 10 a minute", async () => {
    await connect();
    const token = await linkOf(await issued());
    for (let i = 0; i < 10; i++) expect((await checkout(token)).statusCode).toBe(200);
    expect((await checkout(token)).statusCode).toBe(429);
  });
});

describe("pay_url and rotate", () => {
  it("client gets pay_url only in production mode; staff in both", async () => {
    const id = await issued();
    expect((await detail(id)).pay_url).toBeNull();
    await connect(SANDBOX);
    expect((await detail(id)).pay_url).not.toBeNull();
    expect((await detail(id, client)).pay_url).toBeNull();
    await connect(PRODUCTION);
    const staff = (await detail(id)).pay_url;
    expect(staff).not.toBeNull();
    expect((await detail(id, client)).pay_url).toBe(staff);
    expect((await view(tokenOfUrl(staff))).json().data).toMatchObject({
      sandbox: false,
      popup: { client_key: PRODUCTION.client_key, sandbox: false },
    });
  });

  it("gives no pay_url when payments are not configured", async () => {
    await connect();
    const id = await issued();
    const token = await linkOf(id);
    await app.close();
    app = await appWith({});
    expect((await detail(id)).pay_url).toBeNull();
    expect((await view(token)).json().data).toMatchObject({ state: "unavailable", popup: null });
    expect((await checkout(token)).statusCode).toBe(409);
  });

  it("rotate makes the old token 404", async () => {
    await connect();
    const id = await issued();
    const old = await linkOf(id);
    const res = await call(pm, "POST", `/v1/invoices/${id}/pay-link/rotate`);
    expect(res.statusCode).toBe(200);
    const next = tokenOfUrl(res.json().data.pay_url);
    expect(next).not.toBe(old);
    expect((await view(old)).statusCode).toBe(404);
    expect((await checkout(old)).statusCode).toBe(404);
    expect((await app.inject(`/v1/pay/${old}/pdf`)).statusCode).toBe(404);
    expect((await view(next)).statusCode).toBe(200);
  });

  it("rotate needs billing permission", async () => {
    const id = await issued();
    expect((await call(client, "POST", `/v1/invoices/${id}/pay-link/rotate`)).statusCode).toBe(403);
  });

  it("pdf answers application/pdf", async () => {
    await connect();
    const id = await issued();
    const res = await app.inject(`/v1/pay/${await linkOf(id)}/pdf`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toMatch(/^inline; filename="INV-.*\.pdf"$/);
    expect(res.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
  }, 20_000);

  it("keeps the pay routes out of the OpenAPI spec", async () => {
    await app.ready();
    expect(Object.keys((app.swagger() as { paths: object }).paths)).not.toContain(
      "/v1/pay/{token}"
    );
  });
});
