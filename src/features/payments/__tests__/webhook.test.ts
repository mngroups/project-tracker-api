import { createHash } from "node:crypto";
import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  fakeDirectory,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import {
  emailOutbox,
  invoicePaymentAttempts,
  invoicePayments,
  invoices,
  type PaymentAttemptRow,
  paymentTerms,
} from "../../../db/schema/index.js";
import type { EmailTransport, OutgoingEmail } from "../../../integrations/email/transport.js";

const PAYMENT_ENV = {
  PAYMENT_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64"),
  PAY_LINK_SECRET: "pay-link-secret-0123456789-0123456789",
  PUBLIC_API_URL: "https://api.example.test/",
  APP_URL: "https://app.example.test",
  EMAIL_ENABLED: "true",
  EMAIL_LINK_SECRET: "x".repeat(32),
  LOG_LEVEL: "warn",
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
/** Rp10.000.000 + PPN = 11.099.999; PPh 23 200.000 withheld; the client transfers the rest. */
const TOTAL = 11_099_999;
const PPH = 200_000;
const DUE = TOTAL - PPH;

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let close: () => Promise<void>;
let pm: string;
let sent: OutgoingEmail[];
let logs: string[];
let snaps: { headers: Record<string, string> }[];
/** What GET /v2/<order>/status answers, per order id; unset → 404. */
let statuses: Map<string, object>;
let statusCalls: string[];
let directory: ReturnType<typeof fakeDirectory>;

const midtransFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/snap/v1/transactions")) {
    snaps.push({ headers: init?.headers as Record<string, string> });
    const n = snaps.length;
    return new Response(
      JSON.stringify({ token: `snap-${n}`, redirect_url: `https://snap.test/${n}` }),
      { status: 201 }
    );
  }
  const status = url.match(/\/v2\/([^/]+)\/status$/);
  if (status) {
    const orderId = decodeURIComponent(status[1] as string);
    statusCalls.push(orderId);
    const answer = statuses.get(orderId);
    return answer
      ? new Response(JSON.stringify(answer), { status: 200 })
      : new Response(JSON.stringify({ status_code: "404" }), { status: 404 });
  }
  return new Response(JSON.stringify({ status_code: "200" }), { status: 200 });
};

const transport: EmailTransport = {
  async send(m) {
    sent.push(m);
    return { id: `re_${sent.length}` };
  },
};

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { orgSlug: "contoh", sub: "pm-1" });
});
beforeEach(async () => {
  sent = [];
  logs = [];
  snaps = [];
  statuses = new Map();
  statusCalls = [];
  ({ db, close } = await createTestDb());
  directory = fakeDirectory([
    { userId: "fin-1", name: "Fina", email: "fina@org.id", permissions: ["project:all"] },
    { userId: "dev-1", name: "Dedi", email: "dedi@org.id", permissions: ["project:view"] },
  ]);
  app = await buildApp({
    env: testEnv(issuer.issuer(), PAYMENT_ENV),
    db,
    midtransFetch,
    emailTransport: transport,
    directory,
    logStream: { write: (m) => void logs.push(m) },
  });
});
afterEach(async () => {
  await app.close();
  await close();
});
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT";
const call = (method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(pm), payload });

function sign(n: { order_id: string; status_code: string; gross_amount: string }, key: string) {
  return createHash("sha512")
    .update(`${n.order_id}${n.status_code}${n.gross_amount}${key}`)
    .digest("hex");
}

/** A Midtrans notification for `attempt`, signed with `key`. */
function notification(
  attempt: PaymentAttemptRow,
  over: Record<string, string> = {},
  key = PRODUCTION.signature_key
) {
  const n = {
    order_id: attempt.orderId,
    status_code: "200",
    gross_amount: `${attempt.grossAmount}.00`,
    transaction_status: "settlement",
    payment_type: "bank_transfer",
    transaction_id: "tx-123",
    // 03:00 WIB on the 26th is still the 25th in UTC.
    settlement_time: "2026-12-26 03:00:00",
    transaction_time: "2026-12-26 02:55:00",
    ...over,
  };
  return { ...n, signature_key: sign(n, key) };
}

const notify = (publicId: string, payload: object) =>
  app.inject({ method: "POST", url: `/v1/webhooks/midtrans/${publicId}`, payload });

/** An issued invoice with PPh 23 on and one checkout made against `keys`. */
async function payable(keys = PRODUCTION) {
  expect((await call("PUT", "/v1/payment-gateway", keys)).statusCode).toBe(200);
  const project = (await call("POST", "/v1/projects", { code: "P", name: "Proyek P" })).json().data
    .id;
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
    ppn_enabled: true,
    pph23_enabled: true,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: "klien@example.test",
  });
  const preset = await call("POST", `/v1/projects/${project}/billing/preset`, {
    scheme: "lump_sum",
    at: "start",
  });
  const termId = preset.json().data.terms[0].id as string;
  const draft = await call("POST", `/v1/projects/${project}/payment-terms/${termId}/invoice`);
  const id = draft.json().data.id as string;
  expect(
    (await call("POST", `/v1/invoices/${id}/issue`, { issue_date: "2026-12-07" })).statusCode
  ).toBe(200);
  const payUrl = (await call("GET", `/v1/invoices/${id}`)).json().data.pay_url as string;
  const token = payUrl.split("/").at(-1) as string;
  expect((await app.inject({ method: "POST", url: `/v1/pay/${token}/checkout` })).statusCode).toBe(
    200
  );
  const [attempt] = await db
    .select()
    .from(invoicePaymentAttempts)
    .where(eq(invoicePaymentAttempts.invoiceId, id));
  const webhook = snaps[0]?.headers["X-Override-Notification"] as string;
  return {
    id,
    termId,
    token,
    attempt: attempt as PaymentAttemptRow,
    publicId: webhook.split("/").at(-1) as string,
  };
}

const paymentsOf = (invoiceId: string) =>
  db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, invoiceId));
const attemptOf = async (id: string) =>
  (await db.select().from(invoicePaymentAttempts).where(eq(invoicePaymentAttempts.id, id)))[0];
const invoiceOf = async (id: string) =>
  (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
/** Billing staff emails about online payments (Fina also gets "Project baru"). */
const staffMail = () =>
  sent.filter((m) => m.to.includes("fina@org.id") && !m.subject.startsWith("Project baru"));

describe("Midtrans webhook", () => {
  it("settlement records a payment with source midtrans, pph23 from the attempt, paidOn in WIB, reference 'Midtrans <type> <txid>', and the invoice becomes paid", async () => {
    const { id, termId, attempt, publicId } = await payable();
    expect(attempt.grossAmount).toBe(DUE);
    expect(attempt.pph23Portion).toBe(PPH);

    const res = await notify(publicId, notification(attempt));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.result).toBe("recorded");

    const [payment] = await paymentsOf(id);
    expect(payment).toMatchObject({
      source: "midtrans",
      attemptId: attempt.id,
      amountReceived: DUE,
      pph23Withheld: PPH,
      paidOn: "2026-12-26",
      reference: "Midtrans bank_transfer tx-123",
      recordedBy: "midtrans",
      recordedByName: "Midtrans",
    });
    expect(await attemptOf(attempt.id)).toMatchObject({
      status: "settled",
      paymentId: payment?.id,
    });
    expect((await invoiceOf(id))?.status).toBe("paid");
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, termId));
    expect(term?.status).toBe("paid");

    const mail = staffMail();
    expect(mail).toHaveLength(1);
    expect(mail[0]?.to).toEqual(["fina@org.id"]);
    expect(mail[0]?.subject).toContain("Pembayaran diterima");
    const [row] = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.kind, "online_payment_received"));
    expect(row?.dedupeKey).toBe(`midtrans:${attempt.orderId}:normal`);
  });

  it("capture with fraud_status accept records; challenge does not", async () => {
    const { id, attempt, publicId } = await payable();
    const challenge = await notify(
      publicId,
      notification(attempt, { transaction_status: "capture", fraud_status: "challenge" })
    );
    expect(challenge.statusCode).toBe(200);
    expect(challenge.json().data.result).toBe("ignored");
    expect(await paymentsOf(id)).toHaveLength(0);
    expect((await attemptOf(attempt.id))?.status).toBe("pending");

    const accept = await notify(
      publicId,
      notification(attempt, {
        transaction_status: "capture",
        fraud_status: "accept",
        payment_type: "credit_card",
        settlement_time: "",
      })
    );
    expect(accept.json().data.result).toBe("recorded");
    const [payment] = await paymentsOf(id);
    expect(payment?.reference).toBe("Midtrans credit_card tx-123");
    // No settlement time on a capture: the transaction time (WIB) is the payment date.
    expect(payment?.paidOn).toBe("2026-12-26");
  });

  it("records a retried notification once under concurrency", async () => {
    const { id, attempt, publicId } = await payable();
    const body = notification(attempt);
    const [a, b] = await Promise.all([notify(publicId, body), notify(publicId, body)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect([a.json().data.result, b.json().data.result].sort()).toEqual(["duplicate", "recorded"]);
    expect(await paymentsOf(id)).toHaveLength(1);
    // And a later retry still records nothing.
    expect((await notify(publicId, body)).json().data.result).toBe("duplicate");
    expect(await paymentsOf(id)).toHaveLength(1);
    expect(staffMail()).toHaveLength(1);
  });

  it("refuses a bad signature (wrong key, and a sandbox-signed payload to a production gateway)", async () => {
    const { id, attempt, publicId } = await payable();
    const wrong = await notify(publicId, notification(attempt, {}, "not-the-key"));
    expect(wrong.statusCode).toBe(401);
    const sandboxSigned = await notify(publicId, notification(attempt, {}, SANDBOX.signature_key));
    expect(sandboxSigned.statusCode).toBe(401);
    expect(await paymentsOf(id)).toHaveLength(0);
    const refused = logs.filter((l) => l.includes("payment webhook refused"));
    expect(refused).toHaveLength(2);
    expect(refused[0]).toContain("bad_signature");
  });

  it("answers 404 for an unknown gateway and 400 for a malformed body", async () => {
    const { attempt, publicId } = await payable();
    expect((await notify("nope", notification(attempt))).statusCode).toBe(404);
    const { signature_key: _drop, ...unsigned } = notification(attempt);
    const bad = await notify(publicId, { ...unsigned, gross_amount: 10 });
    expect(bad.statusCode).toBe(400);
    expect(logs.join("\n")).not.toContain(attempt.orderId);
  });

  it("refuses a gross_amount different from the attempt", async () => {
    const { id, attempt, publicId } = await payable();
    const res = await notify(publicId, notification(attempt, { gross_amount: "1000.00" }));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.result).toBe("ignored");
    expect(await paymentsOf(id)).toHaveLength(0);
    expect(logs.some((l) => l.includes("gross_amount_mismatch"))).toBe(true);
  });

  it("unknown order_id is ignored with 200", async () => {
    const { attempt, publicId } = await payable();
    const res = await notify(
      publicId,
      notification({ ...attempt, orderId: "OMZA-123" } as PaymentAttemptRow)
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data.result).toBe("ignored");
    expect(logs.some((l) => l.includes("OMZA-123"))).toBe(true);
  });

  it("expire marks the attempt expired, cancel marks it failed, pending changes nothing", async () => {
    const { attempt, publicId } = await payable();
    const pending = await notify(
      publicId,
      notification(attempt, { transaction_status: "pending" })
    );
    expect(pending.json().data.result).toBe("ignored");
    const expired = await notify(
      publicId,
      notification(attempt, { transaction_status: "expire", status_code: "407" })
    );
    expect(expired.json().data.result).toBe("updated");
    expect((await attemptOf(attempt.id))?.status).toBe("expired");
    // Already final: a cancel does not overwrite it.
    const cancel = await notify(publicId, notification(attempt, { transaction_status: "cancel" }));
    expect(cancel.json().data.result).toBe("ignored");
    expect((await attemptOf(attempt.id))?.status).toBe("expired");
  });

  it("records the payment even when the staff directory is down", async () => {
    const { id, attempt, publicId } = await payable();
    directory.state.down = true;
    expect((await notify(publicId, notification(attempt))).json().data.result).toBe("recorded");
    expect(await paymentsOf(id)).toHaveLength(1);
    expect(staffMail()).toHaveLength(0);
    expect(logs.some((l) => l.includes("staff email enqueue failed"))).toBe(true);
  });

  it("records a settlement that arrives after the attempt was expired", async () => {
    const { id, attempt, publicId } = await payable();
    await notify(publicId, notification(attempt, { transaction_status: "expire" }));
    const res = await notify(publicId, notification(attempt));
    expect(res.json().data.result).toBe("recorded");
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("records an overpayment and alerts staff", async () => {
    const { id, attempt, publicId } = await payable();
    // Paid by transfer meanwhile, recorded by hand.
    const manual = await call("POST", `/v1/invoices/${id}/payments`, {
      paid_on: "2026-12-20",
      amount_received: DUE,
      pph23_withheld: PPH,
      reference: "BCA",
    });
    expect(manual.statusCode).toBe(200);

    expect((await notify(publicId, notification(attempt))).json().data.result).toBe("recorded");
    expect(await paymentsOf(id)).toHaveLength(2);
    expect((await invoiceOf(id))?.status).toBe("paid");
    const mail = staffMail();
    expect(mail).toHaveLength(1);
    expect(mail[0]?.subject).toContain("Kelebihan bayar");
    const [row] = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.kind, "online_payment_alert"));
    expect(row?.dedupeKey).toBe(`midtrans:${attempt.orderId}:overpaid`);
  });

  it("a late payment on a void invoice is recorded and the invoice stays void, with an alert", async () => {
    const { id, termId, attempt, publicId } = await payable();
    expect((await call("POST", `/v1/invoices/${id}/void`)).statusCode).toBe(200);

    expect((await notify(publicId, notification(attempt))).json().data.result).toBe("recorded");
    expect(await paymentsOf(id)).toHaveLength(1);
    expect((await invoiceOf(id))?.status).toBe("void");
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, termId));
    expect(term?.status).toBe("scheduled");
    const mail = staffMail();
    expect(mail).toHaveLength(1);
    expect(mail[0]?.subject).toContain("sudah dibatalkan");
  });

  it("refund notification marks the attempt refunded and alerts staff, invoice unchanged", async () => {
    const { id, attempt, publicId } = await payable();
    await notify(publicId, notification(attempt));
    const res = await notify(publicId, notification(attempt, { transaction_status: "refund" }));
    expect(res.json().data.result).toBe("updated");
    expect((await attemptOf(attempt.id))?.status).toBe("refunded");
    expect((await invoiceOf(id))?.status).toBe("paid");
    expect(await paymentsOf(id)).toHaveLength(1);
    const subjects = staffMail().map((m) => m.subject);
    expect(subjects).toHaveLength(2);
    expect(subjects[1]).toContain("Pembayaran Midtrans dikembalikan");
    // A repeat of the refund is a duplicate, and a settlement retry after it too.
    const again = await notify(publicId, notification(attempt, { transaction_status: "refund" }));
    expect(again.json().data.result).toBe("duplicate");
    expect((await notify(publicId, notification(attempt))).json().data.result).toBe("duplicate");
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("sandbox settlement writes no invoice payment and emails 'Pembayaran uji berhasil'", async () => {
    const { id, attempt, publicId } = await payable(SANDBOX);
    expect(attempt.mode).toBe("sandbox");
    const res = await notify(publicId, notification(attempt, {}, SANDBOX.signature_key));
    expect(res.json().data.result).toBe("recorded");
    expect(await paymentsOf(id)).toHaveLength(0);
    expect((await attemptOf(attempt.id))?.status).toBe("settled");
    expect((await invoiceOf(id))?.status).toBe("issued");
    const mail = staffMail();
    expect(mail).toHaveLength(1);
    expect(mail[0]?.subject).toContain("Pembayaran uji berhasil");
    expect(
      (await notify(publicId, notification(attempt, {}, SANDBOX.signature_key))).json().data.result
    ).toBe("duplicate");
  });

  it("verifies against the previous signature key and records for a disconnected gateway", async () => {
    const { id, attempt, publicId } = await payable();
    // Replacing the keys keeps the old Signature Key for a while; disconnecting keeps the row.
    expect(
      (
        await call("PUT", "/v1/payment-gateway", {
          ...PRODUCTION,
          signature_key: "signature-new",
        })
      ).statusCode
    ).toBe(200);
    // The attempt is cancelled at Midtrans (fake: 200) yet the money may still arrive.
    expect(
      (await app.inject({ method: "DELETE", url: "/v1/payment-gateway", headers: bearer(pm) }))
        .statusCode
    ).toBe(200);
    const res = await notify(publicId, notification(attempt));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.result).toBe("recorded");
    expect(await paymentsOf(id)).toHaveLength(1);
  });
});

describe("reconcile on view", () => {
  it("reading the pay view with a pending attempt asks Midtrans status and records a settlement", async () => {
    const { id, token, attempt } = await payable();
    const { signature_key: _s, ...settled } = notification(attempt);
    statuses.set(attempt.orderId, settled);

    const res = await app.inject({ method: "GET", url: `/v1/pay/${token}` });
    expect(res.statusCode).toBe(200);
    expect(statusCalls).toEqual([attempt.orderId]);
    expect(res.json().data.state).toBe("paid");
    expect(await paymentsOf(id)).toHaveLength(1);
    expect((await invoiceOf(id))?.status).toBe("paid");
  });

  it("still renders when Midtrans has no transaction or answers junk", async () => {
    const { id, token, attempt } = await payable();
    const first = await app.inject({ method: "GET", url: `/v1/pay/${token}` });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.waiting).toBe(true);
    statuses.set(attempt.orderId, { transaction_status: "settlement", gross_amount: 5 });
    const second = await app.inject({ method: "GET", url: `/v1/pay/${token}` });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.state).toBe("payable");
    expect(await paymentsOf(id)).toHaveLength(0);
  });

  it("shows sandbox false once the gateway is disconnected", async () => {
    const { token } = await payable(SANDBOX);
    await app.inject({ method: "DELETE", url: "/v1/payment-gateway", headers: bearer(pm) });
    const res = await app.inject({ method: "GET", url: `/v1/pay/${token}` });
    expect(res.json().data.state).toBe("unavailable");
    expect(res.json().data.sandbox).toBe(false);
    expect(statusCalls).toEqual([]);
  });
});
