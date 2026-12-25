import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  CRON_TEST_SECRET,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { emailOutbox, invoices } from "../../../db/schema/index.js";
import type { EmailTransport, OutgoingEmail } from "../../../integrations/email/transport.js";
import { payTokenOf, tokenHash } from "../../payments/pay-token.js";
import { enqueueReminders } from "../jobs.js";
import { createEmailRepository } from "../repository.js";

const SECRET = "pay-link-secret-0123456789-0123456789";
const BASE_ENV = {
  EMAIL_ENABLED: "true",
  EMAIL_LINK_SECRET: "x".repeat(32),
  APP_URL: "https://app.example.test",
};
const PAYMENT_ENV = {
  PAYMENT_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64"),
  PAY_LINK_SECRET: SECRET,
  PUBLIC_API_URL: "https://api.example.test/",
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

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let close: () => Promise<void>;
let pm: string;
let sent: OutgoingEmail[];

const transport: EmailTransport = {
  async send(m) {
    sent.push(m);
    return { id: `re_${sent.length}` };
  },
};
const midtransFetch: typeof fetch = async () =>
  new Response(JSON.stringify({ status_code: "404" }), { status: 404 });

const appWith = (env: Record<string, string>) =>
  buildApp({
    env: testEnv(issuer.issuer(), env),
    db,
    emailTransport: transport,
    midtransFetch,
  });

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "PM" });
});
beforeEach(async () => {
  sent = [];
  ({ db, close } = await createTestDb());
  app = await appWith({ ...BASE_ENV, ...PAYMENT_ENV });
});
afterEach(async () => {
  await app.close();
  await close();
});
afterAll(() => issuer.app.close());

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(pm), payload });

const connect = async (keys: typeof SANDBOX) =>
  expect((await call("PUT", "/v1/payment-gateway", keys)).statusCode).toBe(200);

/** Issues a Rp10.000.000 invoice (PPh 23 on, so Rp9.800.000 to transfer); returns its id. */
async function issue(): Promise<string> {
  const project = (await call("POST", "/v1/projects", { code: "P", name: "Website" })).json().data
    .id as string;
  await addMember(db, project, "client-1");
  await call("PUT", "/v1/billing-profile", {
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
  await call("PUT", `/v1/projects/${project}/billing`, {
    contract_value: 10_000_000,
    ppn_enabled: false,
    pph23_enabled: true,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: "finance@klien.id",
  });
  const preset = await call("POST", `/v1/projects/${project}/billing/preset`, {
    scheme: "lump_sum",
    at: "end",
  });
  const term = preset.json().data.terms[0].id as string;
  const draft = await call("POST", `/v1/projects/${project}/payment-terms/${term}/invoice`);
  const id = draft.json().data.id as string;
  expect((await call("POST", `/v1/invoices/${id}/issue`, {})).statusCode).toBe(200);
  return id;
}

const payUrlFor = (invoiceId: string) =>
  `https://app.example.test/bayar/${payTokenOf(invoiceId, 1, SECRET)}`;

/** Runs the H (due today) reminder and sends it. */
async function remind(invoiceId: string): Promise<OutgoingEmail> {
  const [row] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
  sent = [];
  await enqueueReminders(db, createEmailRepository(db), row?.dueDate as string, {
    appUrl: BASE_ENV.APP_URL,
  });
  await app.inject({
    url: "/internal/cron/daily",
    headers: { authorization: `Bearer ${CRON_TEST_SECRET}` },
  });
  const mail = sent.find((m) => m.subject.includes("jatuh tempo"));
  if (!mail) throw new Error("no reminder sent");
  return mail;
}

describe("Bayar online in invoice emails", () => {
  it("issued email has the Bayar online button with the pay URL and amount due when the gateway is production", async () => {
    await connect(PRODUCTION);
    const id = await issue();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.html).toContain("Bayar online");
    expect(sent[0]?.text).toContain(`Bayar online: ${payUrlFor(id)}`);
    expect(sent[0]?.text).toContain("Bayar Rp 9.800.000 langsung dari link ini");

    // The link resolves, and the queued row never holds the token.
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    expect(row?.payTokenHash).toBe(tokenHash(payTokenOf(id, 1, SECRET)));
    const [queued] = await db.select().from(emailOutbox);
    expect(JSON.stringify(queued?.data)).not.toContain("/bayar/");
  });

  it("no button for sandbox gateways or orgs without a gateway", async () => {
    const id = await issue();
    expect(sent[0]?.text).not.toContain("Bayar online");

    await connect(SANDBOX);
    expect((await remind(id)).text).not.toContain("Bayar online");
  });

  it("no button after the gateway is disconnected", async () => {
    await connect(PRODUCTION);
    const id = await issue();
    expect((await call("DELETE", "/v1/payment-gateway")).statusCode).toBe(200);
    expect((await remind(id)).text).not.toContain("Bayar online");
  });

  it("no button and no error when online payments are not configured", async () => {
    await connect(PRODUCTION);
    await app.close();
    app = await appWith(BASE_ENV);
    await issue();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).not.toContain("Bayar online");
  });

  it("reminder recomputes amount due after a partial payment", async () => {
    await connect(PRODUCTION);
    const id = await issue();
    const paid = await call("POST", `/v1/invoices/${id}/payments`, {
      paid_on: "2026-12-10",
      amount_received: 4_000_000,
      pph23_withheld: 0,
      reference: "TRF",
    });
    expect(paid.json()).toMatchObject({ data: { status: "partially_paid" } });
    const mail = await remind(id);
    expect(mail.text).toContain(`Bayar online: ${payUrlFor(id)}`);
    expect(mail.text).toContain("Bayar Rp 5.800.000 langsung dari link ini");
    expect(mail.text).toContain("Sisa tagihan: Rp 6.000.000");
  });
});
