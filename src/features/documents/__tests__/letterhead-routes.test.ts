import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  bearer,
  fakePresignerFor,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { createActivityRecorder } from "../../activities/recorder.js";
import { createActivitiesRepository } from "../../activities/repository.js";
import { createInvoicesService } from "../../billing/invoices.js";
import { createBillingRepository } from "../../billing/repository.js";
import { createProjectsRepository } from "../../projects/repository.js";
import { createLetterheadRepository } from "../letterhead-repository.js";
import { DEFAULT_LAYOUT } from "../render.js";
import { createDocumentsService } from "../service.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let client: string;
let presignerFor: ReturnType<typeof fakePresignerFor>;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"]);
  client = await tokenFor(issuer, ["project:view"], { sub: "client-1" });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  presignerFor = fakePresignerFor();
  app = await buildApp({
    env: testEnv(issuer.issuer()),
    db: test.db,
    closeDb: test.close,
    presignerFor,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

const A4 = { width: 2480, height: 3508 };
const KEY = "letterheads/up-1/kop.jpg";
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

const putLetterhead = (key = KEY, size = A4) =>
  call(pm, "PUT", "/v1/letterheads", {
    doc_type: null,
    s3_key: key,
    ...size,
    layout: DEFAULT_LAYOUT,
  });

async function issuedInvoice() {
  await call(pm, "PUT", "/v1/billing-profile", PROFILE);
  const project = (await call(pm, "POST", "/v1/projects", { code: "P", name: "P" })).json().data.id;
  await addMember(db, project, "client-1");
  await call(pm, "PUT", `/v1/projects/${project}/billing`, {
    contract_value: 1_000,
    ppn_enabled: false,
    pph23_enabled: false,
    billing_name: "PT Klien",
    billing_address: null,
    billing_npwp: null,
    billing_email: null,
  });
  const term = (
    await call(pm, "POST", `/v1/projects/${project}/billing/preset`, {
      scheme: "lump_sum",
      at: "end",
    })
  ).json().data.terms[0].id;
  const inv = (
    await call(pm, "POST", `/v1/projects/${project}/payment-terms/${term}/invoice`)
  ).json().data.id;
  return { project, inv };
}

describe("letterheads", () => {
  it("presigns uploads under the letterheads prefix", async () => {
    const res = await call(pm, "POST", "/v1/letterheads/presign", {
      filename: "kop.jpg",
      content_type: "image/jpeg",
      size: 500_000,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.s3_key).toMatch(/^letterheads\//);
    expect(presignerFor.prefixes).toContain("letterheads");
  });

  it("refuses an image that is not A4", async () => {
    const res = await putLetterhead(KEY, { width: 1000, height: 1000 });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe("Gambar harus berukuran A4 (rasio 1:1,414)");
  });

  it("refuses a key outside the letterheads prefix or a missing object", async () => {
    expect((await putLetterhead("uploads/x/kop.jpg")).statusCode).toBe(422);
    expect((await putLetterhead("letterheads/missing/kop.jpg")).statusCode).toBe(422);
  });

  it("saves, lists, changes the layout of and deletes the default letterhead", async () => {
    const saved = await putLetterhead();
    expect(saved.statusCode).toBe(200);
    const id = saved.json().data.id;
    const list = (await call(pm, "GET", "/v1/letterheads")).json().data;
    expect(list).toEqual([expect.objectContaining({ id, doc_type: null, s3_key: KEY })]);
    expect(list[0].url).toContain(KEY);
    const layout = { ...DEFAULT_LAYOUT, content: { ...DEFAULT_LAYOUT.content, top: 50 } };
    const patched = await call(pm, "PATCH", `/v1/letterheads/${id}/layout`, { layout });
    expect(patched.json().data.layout.content.top).toBe(50);
    await putLetterhead("letterheads/up-9/baru.jpg");
    expect((await call(pm, "GET", "/v1/letterheads")).json().data).toHaveLength(1);
    expect((await call(pm, "DELETE", `/v1/letterheads/${id}`)).statusCode).toBe(404);
  });

  it("is for billing managers only", async () => {
    expect((await call(client, "GET", "/v1/letterheads")).statusCode).toBe(403);
  });

  it("renders a preview PDF", async () => {
    await call(pm, "PUT", "/v1/billing-profile", PROFILE);
    const res = await call(pm, "POST", "/v1/letterheads/preview", {
      layout: DEFAULT_LAYOUT,
      s3_key: null,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
  });
});

/** The documents service over the test db, as the email dispatcher uses it (no caller). */
function documentsOver(d: Db) {
  const billing = createBillingRepository(d);
  return createDocumentsService({
    letterheads: createLetterheadRepository(d),
    billing,
    invoices: createInvoicesService(
      billing,
      createProjectsRepository(d),
      createActivityRecorder(createActivitiesRepository(d))
    ),
    presigner: presignerFor("letterheads"),
    authIssuer: issuer.issuer(),
  });
}

describe("renderIssuedInvoicePdf", () => {
  it("renders an issued invoice for its org without a caller", async () => {
    const { inv } = await issuedInvoice();
    await call(pm, "POST", `/v1/invoices/${inv}/issue`, { issue_date: "2026-12-07" });
    const out = await documentsOver(db).renderIssuedInvoicePdf(ORG_A, inv);
    expect(out?.filename).toBe("INV-2026-12-0001.pdf");
    expect(out?.pdf.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("returns null for a draft or void invoice, and for another org's invoice", async () => {
    const { inv } = await issuedInvoice();
    const docs = documentsOver(db);
    expect(await docs.renderIssuedInvoicePdf(ORG_A, inv)).toBeNull();
    await call(pm, "POST", `/v1/invoices/${inv}/issue`, {});
    expect(await docs.renderIssuedInvoicePdf(ORG_B, inv)).toBeNull();
    await call(pm, "POST", `/v1/invoices/${inv}/void`);
    expect(await docs.renderIssuedInvoicePdf(ORG_A, inv)).toBeNull();
  });
});

describe("invoice PDF", () => {
  it("serves the PDF of an issued invoice to a client member", async () => {
    await putLetterhead();
    const { inv } = await issuedInvoice();
    await call(pm, "POST", `/v1/invoices/${inv}/issue`, { issue_date: "2026-12-07" });
    const res = await call(client, "GET", `/v1/invoices/${inv}/pdf`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('inline; filename="INV-2026-12-0001.pdf"');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("keeps the issued snapshot after the profile and letterhead change", async () => {
    await putLetterhead();
    const { inv } = await issuedInvoice();
    const issued = (await call(pm, "POST", `/v1/invoices/${inv}/issue`, {})).json().data;
    await call(pm, "PUT", "/v1/billing-profile", { ...PROFILE, issuer_name: "PT Baru" });
    await putLetterhead("letterheads/up-9/baru.jpg");
    const again = (await call(pm, "GET", `/v1/invoices/${inv}`)).json().data;
    expect(again.snapshot).toEqual(issued.snapshot);
    expect(again.snapshot.issuer.issuer_name).toBe("PT Monexa Digital");
    expect(again.snapshot.letterhead.s3Key).toBe(KEY);
    expect((await call(pm, "GET", `/v1/invoices/${inv}/pdf`)).statusCode).toBe(200);
  });

  it("serves a draft PDF to the team but not to a client", async () => {
    const { inv } = await issuedInvoice();
    expect((await call(pm, "GET", `/v1/invoices/${inv}/pdf`)).statusCode).toBe(200);
    expect((await call(client, "GET", `/v1/invoices/${inv}/pdf`)).statusCode).toBe(404);
  });
});
