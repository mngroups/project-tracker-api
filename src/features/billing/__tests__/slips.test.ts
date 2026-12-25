import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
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
import {
  attachments,
  invoicePayments,
  invoices,
  paymentTerms,
  projects,
} from "../../../db/schema/index.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let other: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view"], { sub: "client-1" });
  other = await tokenFor(issuer, ["project:all"], { orgId: ORG_B, sub: "user-b" });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({ env: testEnv(issuer.issuer()), db: test.db, closeDb: test.close });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT" | "DELETE";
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

/** A project with one issued PPh 23 invoice (subtotal 20,000,000; total 22,199,999). */
async function issuedInvoice(code = "P", clientName = "PT Klien") {
  const projectId: string = (
    await call(pm, "POST", "/v1/projects", { code, name: `Proyek ${code}` })
  ).json().data.id;
  await addMember(db, projectId, "client-1");
  await call(pm, "PUT", "/v1/billing-profile", PROFILE);
  await call(pm, "PUT", `/v1/projects/${projectId}/billing`, {
    contract_value: 20_000_000,
    ppn_enabled: true,
    pph23_enabled: true,
    billing_name: clientName,
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: null,
  });
  const preset = await call(pm, "POST", `/v1/projects/${projectId}/billing/preset`, {
    scheme: "lump_sum",
    at: "start",
  });
  const termId: string = preset.json().data.terms[0].id;
  const id: string = (
    await call(pm, "POST", `/v1/projects/${projectId}/payment-terms/${termId}/invoice`)
  ).json().data.id;
  const issued = await call(pm, "POST", `/v1/invoices/${id}/issue`, {});
  expect(issued.statusCode).toBe(200);
  return { id, projectId, termId, number: issued.json().data.number as string };
}

async function midtransPayment(invoiceId: string, paidOn = "2026-12-20") {
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
  const [row] = await db
    .insert(invoicePayments)
    .values({
      orgId: inv!.orgId,
      invoiceId,
      paidOn,
      amountReceived: 21_799_999,
      pph23Withheld: 400_000,
      reference: "MT-1",
      recordedBy: "midtrans",
      recordedByName: "Midtrans",
      source: "midtrans",
    })
    .returning();
  return row!.id;
}

async function manualPayment(invoiceId: string, paidOn: string, pph23 = 400_000) {
  const res = await call(pm, "POST", `/v1/invoices/${invoiceId}/payments`, {
    paid_on: paidOn,
    amount_received: 1_000_000,
    pph23_withheld: pph23,
    reference: "TRF",
  });
  expect(res.statusCode).toBe(200);
  const rows = await db.select().from(invoicePayments);
  return rows.find((p) => p.invoiceId === invoiceId && p.paidOn === paidOn)!.id;
}

async function attachment(projectId: string) {
  const [inv] = await db.select().from(invoices).where(eq(invoices.projectId, projectId));
  const [row] = await db
    .insert(attachments)
    .values({
      orgId: inv!.orgId,
      projectId,
      s3Key: `k/${projectId}`,
      fileName: "bupot.pdf",
      contentType: "application/pdf",
      size: 10,
      uploadedBy: "u",
      uploadedByName: "U",
    })
    .returning();
  return row!.id;
}

const payments = (invoiceId: string) => `/v1/invoices/${invoiceId}/payments`;
const slip = (invoiceId: string, paymentId: string) =>
  `${payments(invoiceId)}/${paymentId}/pph23-slip`;
const list = async (query = "", token = pm) =>
  (await call(token, "GET", `/v1/pph23-slips${query}`)).json().data;

describe("removing a Midtrans payment", () => {
  it("deleting a Midtrans payment without reason is 422", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    for (const body of [undefined, {}, { reason: "   " }]) {
      const res = await call(pm, "DELETE", `${payments(inv.id)}/${pid}`, body);
      expect(res.statusCode).toBe(422);
      expect(res.json().message).toBe("Alasan wajib diisi");
    }
    const long = await call(pm, "DELETE", `${payments(inv.id)}/${pid}`, {
      reason: "x".repeat(301),
    });
    expect(long.statusCode).toBe(422);
    const [row] = await db.select().from(invoicePayments);
    expect(row?.deletedAt).toBeNull();
  });

  it("with a reason it soft-deletes, stays listed as deleted, and the invoice goes back to issued", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    // Any recompute marks it paid first.
    await db.update(invoices).set({ status: "paid" }).where(eq(invoices.id, inv.id));
    await db.update(paymentTerms).set({ status: "paid" }).where(eq(paymentTerms.id, inv.termId));

    const res = await call(pm, "DELETE", `${payments(inv.id)}/${pid}`, { reason: "Refund" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ status: "issued", settled: 0 });
    expect(res.json().data.payments).toEqual([
      expect.objectContaining({ id: pid, deleted: true, delete_reason: "Refund" }),
    ]);
    const [row] = await db.select().from(invoicePayments);
    expect(row).toMatchObject({ deletedBy: "user-1", deleteReason: "Refund" });
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, inv.termId));
    expect(term?.status).toBe("invoiced");

    const again = await call(pm, "DELETE", `${payments(inv.id)}/${pid}`, { reason: "Lagi" });
    expect(again.statusCode).toBe(404);
    expect((await call(pm, "DELETE", `${payments(inv.id)}/${pid}`)).statusCode).toBe(404);
    expect(await db.select().from(invoicePayments)).toHaveLength(1);
  });

  it("still hard-deletes a manual payment without a body", async () => {
    const inv = await issuedInvoice();
    const pid = await manualPayment(inv.id, "2026-12-20");
    expect((await call(pm, "DELETE", `${payments(inv.id)}/${pid}`)).statusCode).toBe(200);
    expect(await db.select().from(invoicePayments)).toEqual([]);
  });

  it("keeps a voided invoice void", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    await db.update(invoices).set({ status: "void" }).where(eq(invoices.id, inv.id));
    const res = await call(pm, "DELETE", `${payments(inv.id)}/${pid}`, { reason: "Refund" });
    expect(res.json().data.status).toBe("void");
  });

  it("is refused for clients", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    const res = await call(client, "DELETE", `${payments(inv.id)}/${pid}`, { reason: "x" });
    expect(res.statusCode).toBe(403);
  });
});

describe("marking a bukti potong", () => {
  it("mark slip received with an attachment from the same project", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    const file = await attachment(inv.projectId);

    const res = await call(pm, "POST", slip(inv.id, pid), { attachment_id: file });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.payments[0]).toMatchObject({
      pph23_slip_received: true,
      pph23_slip_attachment_id: file,
    });
    const [row] = await db.select().from(invoicePayments);
    expect(row?.pph23SlipMarkedBy).toBe("user-1");

    // Marking again without a file keeps the one already there.
    await call(pm, "POST", slip(inv.id, pid));
    expect((await list("?status=all")).items[0]).toMatchObject({
      received: true,
      attachment_id: file,
    });

    const unmarked = await call(pm, "DELETE", slip(inv.id, pid));
    expect(unmarked.json().data.payments[0]).toMatchObject({
      pph23_slip_received: false,
      pph23_slip_attachment_id: null,
    });
  });

  it("marks without a file", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    const res = await call(pm, "POST", slip(inv.id, pid));
    expect(res.json().data.payments[0]).toMatchObject({
      pph23_slip_received: true,
      pph23_slip_attachment_id: null,
    });
  });

  it("refuses an attachment from another project", async () => {
    const inv = await issuedInvoice("A");
    const other = await issuedInvoice("B");
    const pid = await midtransPayment(inv.id);
    const res = await call(pm, "POST", slip(inv.id, pid), {
      attachment_id: await attachment(other.projectId),
    });
    expect(res.statusCode).toBe(422);
    expect((await list()).items).toHaveLength(1);
  });

  it("refuses a payment without PPh", async () => {
    const inv = await issuedInvoice();
    const pid = await manualPayment(inv.id, "2026-12-20", 0);
    expect((await call(pm, "POST", slip(inv.id, pid))).statusCode).toBe(422);
  });

  it("is 404 for a deleted payment and 403 for clients", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    expect((await call(client, "POST", slip(inv.id, pid))).statusCode).toBe(403);
    expect((await call(client, "DELETE", slip(inv.id, pid))).statusCode).toBe(403);
    await call(pm, "DELETE", `${payments(inv.id)}/${pid}`, { reason: "Refund" });
    expect((await call(pm, "POST", slip(inv.id, pid))).statusCode).toBe(404);
  });
});

describe("GET /v1/pph23-slips", () => {
  it("list shows missing slips across two projects, newest first, excludes deleted", async () => {
    const a = await issuedInvoice("A", "PT Alfa");
    const b = await issuedInvoice("B", "PT Beta");
    const older = await manualPayment(a.id, "2026-10-05");
    const newer = await midtransPayment(b.id, "2026-12-20");
    const received = await manualPayment(b.id, "2026-11-01");
    await manualPayment(a.id, "2026-11-15", 0);
    const removed = await midtransPayment(a.id, "2026-12-22");
    await call(pm, "DELETE", `${payments(a.id)}/${removed}`, { reason: "Refund" });
    await call(pm, "POST", slip(b.id, received));

    const missing = await list();
    expect(missing).toMatchObject({ total: 2, page: 1 });
    expect(missing.items).toEqual([
      {
        payment_id: newer,
        invoice_id: b.id,
        invoice_number: b.number,
        project_id: b.projectId,
        project_name: "Proyek B",
        project_archived: false,
        client_name: "PT Beta",
        pph23_withheld: 400_000,
        paid_on: "2026-12-20",
        source: "midtrans",
        received: false,
        attachment_id: null,
      },
      expect.objectContaining({ payment_id: older, client_name: "PT Alfa", source: "manual" }),
    ]);
    const all = await list("?status=all");
    expect(all.items.map((i: { payment_id: string }) => i.payment_id)).toEqual([
      newer,
      received,
      older,
    ]);
    expect(await list("?page=2")).toEqual({ items: [], total: 2, page: 2 });
  });

  it("keeps an archived project's slips listed, markable and unmarkable", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, inv.projectId));

    expect((await list()).items).toEqual([
      expect.objectContaining({ payment_id: pid, project_archived: true }),
    ]);
    const marked = await call(pm, "POST", slip(inv.id, pid));
    expect(marked.statusCode).toBe(200);
    expect(marked.json().data).toMatchObject({ pay_url: null });
    expect(marked.json().data.payments[0]).toMatchObject({ pph23_slip_received: true });
    expect(await list()).toMatchObject({ items: [], total: 0 });
    expect((await list("?status=all")).items[0]).toMatchObject({ received: true });
    expect((await call(pm, "DELETE", slip(inv.id, pid))).statusCode).toBe(200);
    expect((await list()).total).toBe(1);

    expect((await call(client, "POST", slip(inv.id, pid))).statusCode).toBe(403);
    expect((await call(other, "POST", slip(inv.id, pid))).statusCode).toBe(404);
  });

  it("month filter", async () => {
    const inv = await issuedInvoice();
    for (const day of ["2026-09-30", "2026-10-01", "2026-12-31", "2027-01-01"]) {
      await manualPayment(inv.id, day);
    }
    const dates = async (q: string) =>
      (await list(q)).items.map((i: { paid_on: string }) => i.paid_on);
    expect(await dates("?from=2026-10&to=2026-12")).toEqual(["2026-12-31", "2026-10-01"]);
    expect(await dates("?from=2027-01")).toEqual(["2027-01-01"]);
    expect(await dates("?to=2026-09")).toEqual(["2026-09-30"]);
    expect((await call(pm, "GET", "/v1/pph23-slips?from=2026-13")).statusCode).toBe(422);
  });

  it("pages 50 at a time", async () => {
    const inv = await issuedInvoice();
    const first = await midtransPayment(inv.id);
    const [seed] = await db.select().from(invoicePayments);
    const { id: _, createdAt: __, ...values } = seed!;
    await db.insert(invoicePayments).values(Array.from({ length: 50 }, () => values));
    expect(first).toBeDefined();
    expect((await list()).items).toHaveLength(50);
    expect(await list("?page=2")).toMatchObject({ total: 51, page: 2 });
    expect((await list("?page=2")).items).toHaveLength(1);
  });

  it("org B sees none of org A", async () => {
    const inv = await issuedInvoice();
    const pid = await midtransPayment(inv.id);
    expect(await list("?status=all", other)).toEqual({ items: [], total: 0, page: 1 });
    expect((await call(other, "POST", slip(inv.id, pid))).statusCode).toBe(404);
    expect((await call(other, "DELETE", slip(inv.id, pid))).statusCode).toBe(404);
    const del = await call(other, "DELETE", `${payments(inv.id)}/${pid}`, { reason: "x" });
    expect(del.statusCode).toBe(404);
  });

  it("is refused for clients", async () => {
    expect((await call(client, "GET", "/v1/pph23-slips")).statusCode).toBe(403);
  });
});
