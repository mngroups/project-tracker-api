import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  ORG_B,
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
let other: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
    sub: "client-1",
  });
  other = await tokenFor(issuer, ["project:all"], { orgId: ORG_B, sub: "user-b" });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db: test.db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

const PROFILE = {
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
};

async function project() {
  const id = (await call(pm, "POST", "/v1/projects", { code: "P", name: "P" })).json().data.id;
  await addMember(db, id, "client-1");
  return id as string;
}

async function billedProject() {
  const id = await project();
  expect((await call(pm, "PUT", "/v1/billing-profile", PROFILE)).statusCode).toBe(200);
  const put = await call(pm, "PUT", `/v1/projects/${id}/billing`, {
    contract_value: 20_000_000,
    ppn_enabled: true,
    pph23_enabled: false,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: null,
  });
  expect(put.statusCode).toBe(200);
  const preset = await call(pm, "POST", `/v1/projects/${id}/billing/preset`, {
    scheme: "lump_sum",
    at: "start",
  });
  expect(preset.statusCode).toBe(200);
  return { id, termId: preset.json().data.terms[0].id as string };
}

describe("billing routes", () => {
  it("runs the whole flow: draft, issue, payment, totals", async () => {
    const { id, termId } = await billedProject();
    const draft = await call(pm, "POST", `/v1/projects/${id}/payment-terms/${termId}/invoice`);
    expect(draft.statusCode).toBe(201);
    const inv = draft.json().data.id;
    expect(
      (await call(pm, "POST", `/v1/projects/${id}/payment-terms/${termId}/invoice`)).statusCode
    ).toBe(409);

    const issued = await call(pm, "POST", `/v1/invoices/${inv}/issue`, {
      issue_date: "2026-12-07",
    });
    expect(issued.json().data).toMatchObject({ number: "INV/2026/12/0001", total: 22_199_999 });

    const paid = await call(pm, "POST", `/v1/invoices/${inv}/payments`, {
      paid_on: "2026-12-10",
      amount_received: 21_799_999,
      pph23_withheld: 400_000,
      reference: "TRF",
    });
    expect(paid.json().data.status).toBe("paid");

    const billing = (await call(pm, "GET", `/v1/projects/${id}/billing`)).json().data;
    expect(billing.totals).toEqual({
      contract: 20_000_000,
      billed: 22_199_999,
      received: 22_199_999,
      outstanding: 0,
    });
    expect(billing.terms[0]).toMatchObject({ status: "paid", invoice_id: inv });
  });

  it("shows clients issued invoices only and hides drafts by id", async () => {
    const { id, termId } = await billedProject();
    const inv = (
      await call(pm, "POST", `/v1/projects/${id}/payment-terms/${termId}/invoice`)
    ).json().data.id;
    const seen = (await call(client, "GET", `/v1/projects/${id}/billing`)).json().data;
    expect(seen.invoices).toEqual([]);
    expect(seen.terms[0].invoice_id).toBeNull();
    expect((await call(client, "GET", `/v1/invoices/${inv}`)).statusCode).toBe(404);

    await call(pm, "POST", `/v1/invoices/${inv}/issue`, {});
    expect((await call(client, "GET", `/v1/invoices/${inv}`)).statusCode).toBe(200);
    expect(
      (await call(client, "GET", `/v1/projects/${id}/billing`)).json().data.invoices
    ).toHaveLength(1);
  });

  it("refuses billing writes from clients", async () => {
    const { id, termId } = await billedProject();
    expect((await call(client, "PUT", "/v1/billing-profile", PROFILE)).statusCode).toBe(403);
    expect(
      (await call(client, "POST", `/v1/projects/${id}/payment-terms/${termId}/invoice`)).statusCode
    ).toBe(403);
    expect(
      (await call(client, "PATCH", `/v1/projects/${id}/payment-terms/${termId}`, { amount: 1 }))
        .statusCode
    ).toBe(403);
  });

  it("answers 404 to another org", async () => {
    const { id } = await billedProject();
    expect((await call(other, "GET", `/v1/projects/${id}/billing`)).statusCode).toBe(404);
  });

  it("validates amounts", async () => {
    const id = await project();
    const res = await call(pm, "PUT", `/v1/projects/${id}/billing`, {
      contract_value: -1,
      ppn_enabled: false,
      pph23_enabled: false,
      billing_name: null,
      billing_address: null,
      billing_npwp: null,
      billing_email: null,
    });
    expect(res.statusCode).toBe(422);
  });

  it("manages terms by hand", async () => {
    const { id, termId } = await billedProject();
    const created = await call(pm, "POST", `/v1/projects/${id}/payment-terms`, {
      label: "Tambahan",
      amount: 1_000,
      trigger: "manual",
      milestone_id: null,
      due_on: null,
    });
    expect(created.statusCode).toBe(201);
    const extra = created.json().data.terms[1].id;
    const patched = await call(pm, "PATCH", `/v1/projects/${id}/payment-terms/${termId}`, {
      label: "Lunas",
    });
    expect(patched.json().data.terms[0].label).toBe("Lunas");
    const del = await call(pm, "DELETE", `/v1/projects/${id}/payment-terms/${extra}`);
    expect(del.json().data.terms).toHaveLength(1);
  });

  it("edits a draft, voids it and drops a payment", async () => {
    const { id, termId } = await billedProject();
    const inv = (
      await call(pm, "POST", `/v1/projects/${id}/payment-terms/${termId}/invoice`)
    ).json().data.id;
    const edited = await call(pm, "PATCH", `/v1/invoices/${inv}`, {
      items: [{ description: "Jasa", qty: 2, unit_price: 1_000 }],
    });
    expect(edited.json().data.subtotal).toBe(2_000);
    await call(pm, "POST", `/v1/invoices/${inv}/issue`, {});
    const paid = await call(pm, "POST", `/v1/invoices/${inv}/payments`, {
      paid_on: "2026-12-10",
      amount_received: 1,
      pph23_withheld: 0,
      reference: "",
    });
    const pid = paid.json().data.payments[0].id;
    expect(
      (await call(pm, "DELETE", `/v1/invoices/${inv}/payments/${pid}`)).json().data.status
    ).toBe("issued");
    expect((await call(pm, "POST", `/v1/invoices/${inv}/void`)).json().data.status).toBe("void");
  });

  it("stores the project's PPh 23 flag and patches it on an issued invoice", async () => {
    const { id, termId } = await billedProject();
    const put = await call(pm, "PUT", `/v1/projects/${id}/billing`, {
      contract_value: 20_000_000,
      ppn_enabled: true,
      pph23_enabled: true,
      billing_name: "PT Klien",
      billing_address: null,
      billing_npwp: null,
      billing_email: null,
    });
    expect(put.json().data.pph23_enabled).toBe(true);
    const without = await call(pm, "PUT", `/v1/projects/${id}/billing`, {
      contract_value: 20_000_000,
      ppn_enabled: true,
      billing_name: "PT Klien",
      billing_address: null,
      billing_npwp: null,
      billing_email: null,
    });
    expect(without.statusCode).toBe(200);
    expect(without.json().data.pph23_enabled).toBe(true);
    const inv = (
      await call(pm, "POST", `/v1/projects/${id}/payment-terms/${termId}/invoice`)
    ).json().data.id;
    const url = `/v1/invoices/${inv}/pph23`;
    expect((await call(pm, "PATCH", url, { enabled: false })).statusCode).toBe(422);
    await call(pm, "POST", `/v1/invoices/${inv}/issue`, {});

    expect((await call(client, "PATCH", url, { enabled: false })).statusCode).toBe(403);
    expect((await call(other, "PATCH", url, { enabled: false })).statusCode).toBe(404);
    expect((await call(pm, "PATCH", url, {})).statusCode).toBe(422);
    const off = await call(pm, "PATCH", url, { enabled: false });
    expect(off.json().data).toMatchObject({
      pph23_enabled: false,
      amount_due: 22_199_999,
      pay_url: null,
    });
  });

  it("returns the profile once set", async () => {
    expect((await call(pm, "GET", "/v1/billing-profile")).json().data).toBeNull();
    await call(pm, "PUT", "/v1/billing-profile", PROFILE);
    expect((await call(pm, "GET", "/v1/billing-profile")).json().data.bank_name).toBe("BCA");
  });
});
