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
import { emailOutbox, projects } from "../../../db/schema/index.js";
import {
  EmailSendError,
  type EmailTransport,
  type OutgoingEmail,
} from "../../../integrations/email/transport.js";
import { createRelevance } from "../relevance.js";
import { createEmailRepository } from "../repository.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let sent: OutgoingEmail[];
let outage: boolean;

const transport: EmailTransport = {
  async send(m) {
    if (outage) throw new EmailSendError("network: down", false);
    sent.push(m);
    return { id: `re_${sent.length}` };
  },
};

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "PM" });
});
beforeEach(async () => {
  sent = [];
  outage = false;
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), {
      EMAIL_ENABLED: "true",
      EMAIL_LINK_SECRET: "x".repeat(32),
      APP_URL: "https://app.test",
    }),
    db: test.db,
    closeDb: test.close,
    emailTransport: transport,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });

const outbox = () => db.select().from(emailOutbox);

async function project(): Promise<string> {
  const res = await call(pm, "POST", "/v1/projects", { code: "P", name: "Website" });
  const id = res.json().data.id as string;
  await addMember(db, id, "client-1");
  await addMember(db, id, "pm-1");
  return id;
}

async function submitted(projectId: string): Promise<string> {
  const m = await call(pm, "POST", `/v1/projects/${projectId}/milestones`, { title: "Desain" });
  const mid = m.json().data.id as string;
  expect(
    (await call(pm, "POST", `/v1/projects/${projectId}/milestones/${mid}/submit`, {})).statusCode
  ).toBe(200);
  return mid;
}

const PROFILE = {
  issuer_name: "PT Monexa Digital",
  issuer_address: "Jl. Contoh 1",
  issuer_npwp: null,
  issuer_phone: null,
  issuer_email: "finance@monexa.id",
  bank_name: "BCA",
  bank_account: "123",
  bank_holder: "PT Monexa Digital",
  invoice_prefix: "INV",
  default_due_days: 14,
  footer_note: "",
};

async function draftInvoice(): Promise<{ projectId: string; invoiceId: string }> {
  const projectId = await project();
  expect((await call(pm, "PUT", "/v1/billing-profile", PROFILE)).statusCode).toBe(200);
  await call(pm, "PUT", `/v1/projects/${projectId}/billing`, {
    contract_value: 10_000_000,
    ppn_enabled: false,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: null,
    billing_email: "Finance@Klien.ID",
  });
  const preset = await call(pm, "POST", `/v1/projects/${projectId}/billing/preset`, {
    scheme: "lump_sum",
    at: "end",
  });
  const termId = preset.json().data.terms[0].id as string;
  const draft = await call(pm, "POST", `/v1/projects/${projectId}/payment-terms/${termId}/invoice`);
  return { projectId, invoiceId: draft.json().data.id as string };
}

describe("action emails", () => {
  it("submitting a milestone emails the project's members except the submitter", async () => {
    const projectId = await project();
    const mid = await submitted(projectId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toEqual(["client-1@example.test"]);
    expect(sent[0]?.subject).toContain("Desain");
    expect(sent[0]?.html).toContain(
      `https://app.test/projects/${projectId}?tab=milestone&amp;modal=approval&amp;target=${mid}`
    );
    const [row] = await outbox();
    expect(row).toMatchObject({ kind: "approval_request", status: "sent" });
    expect(row?.dedupeKey).toMatch(/^approval:/);
  });

  it("members of the same project id in another org are never recipients", async () => {
    const projectId = await project();
    // A stray membership row carrying another org's id must never leak into the recipient list.
    await addMember(db, projectId, "intruder", ORG_B);
    await submitted(projectId);
    expect(sent[0]?.to).toEqual(["client-1@example.test"]);
  });

  it("issuing an invoice emails billing_email plus members, with the PDF attached", async () => {
    const { invoiceId } = await draftInvoice();
    const res = await call(pm, "POST", `/v1/invoices/${invoiceId}/issue`, {});
    expect(res.statusCode).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toEqual(["client-1@example.test", "finance@klien.id"]);
    expect(sent[0]?.attachments?.map((a) => a.filename)).toEqual([
      expect.stringMatching(/^INV.*\.pdf$/),
    ]);
    expect(sent[0]?.replyTo).toBe("finance@monexa.id");
    expect(sent[0]?.from).toContain("PT Monexa Digital via Project Tracker");
    const [row] = await outbox();
    expect(row?.dedupeKey).toBe(`invoice:${invoiceId}:issued`);
  });

  it("issuing a draft-only path or recording an internal activity enqueues nothing", async () => {
    const projectId = await project();
    await draftInvoice();
    await call(pm, "POST", `/v1/projects/${projectId}/notes`, { body: "internal" });
    const m = await call(pm, "POST", `/v1/projects/${projectId}/milestones`, { title: "X" });
    expect(m.statusCode).toBe(201);
    expect(await outbox()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("a transport outage during issue still returns the issued invoice and leaves the row pending", async () => {
    const { invoiceId } = await draftInvoice();
    outage = true;
    const res = await call(pm, "POST", `/v1/invoices/${invoiceId}/issue`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("issued");
    const [row] = await outbox();
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("resubmission after changes sends a new email (new activity id)", async () => {
    const client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], {
      sub: "client-1",
    });
    const projectId = await project();
    const mid = await submitted(projectId);
    const back = await call(
      client,
      "POST",
      `/v1/projects/${projectId}/milestones/${mid}/request-changes`,
      { note: "Ubah warna" }
    );
    expect(back.statusCode).toBe(200);
    expect(
      (await call(pm, "POST", `/v1/projects/${projectId}/milestones/${mid}/submit`, {})).statusCode
    ).toBe(200);
    const rows = await outbox();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.dedupeKey)).size).toBe(2);
    expect(sent).toHaveLength(2);
  });

  it("relevance turns a voided invoice's pending row into skipped", async () => {
    const { invoiceId } = await draftInvoice();
    outage = true;
    await call(pm, "POST", `/v1/invoices/${invoiceId}/issue`, {});
    expect((await call(pm, "POST", `/v1/invoices/${invoiceId}/void`)).statusCode).toBe(200);
    const [row] = await outbox();
    if (!row) throw new Error("no row");
    expect(await createRelevance(db)(row)).toEqual({ send: false });
  });

  it("relevance patches a live outstanding and drops approvals already decided", async () => {
    const { invoiceId } = await draftInvoice();
    outage = true;
    await call(pm, "POST", `/v1/invoices/${invoiceId}/issue`, {});
    const pay = await call(pm, "POST", `/v1/invoices/${invoiceId}/payments`, {
      paid_on: "2026-12-10",
      amount_received: 1_000_000,
      pph23_withheld: 0,
      reference: "TRF",
    });
    expect(pay.json()).toMatchObject({ data: { status: "partially_paid" } });
    const [inv] = await outbox();
    if (!inv) throw new Error("no row");
    expect(await createRelevance(db)(inv)).toEqual({
      send: true,
      data: { outstanding: 9_000_000 },
    });
    // Approval for a milestone that is no longer awaiting approval.
    const repo = createEmailRepository(db);
    const [p] = await db.select().from(projects).where(eq(projects.orgId, ORG_A));
    await repo.enqueue([
      {
        orgId: ORG_A,
        projectId: p?.id ?? "",
        kind: "approval_request",
        dedupeKey: "approval:x",
        recipients: ["a@b.c"],
        data: {
          kind: "approval_request",
          projectName: "W",
          milestoneTitle: "M",
          submittedOn: "2026-12-09",
          href: "h",
          fromName: "F",
          replyTo: null,
          milestoneId: "00000000-0000-0000-0000-000000000000",
        },
      },
    ]);
    const rows = await outbox();
    const approval = rows.find((r) => r.dedupeKey === "approval:x");
    if (!approval) throw new Error("no approval row");
    expect(await createRelevance(db)(approval)).toEqual({ send: false });
  });
});
