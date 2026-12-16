import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  CRON_TEST_SECRET,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import {
  intakeLinks,
  intakes,
  invoicePayments,
  invoices,
  milestones,
  projects,
  tasks,
} from "../../../db/schema/index.js";

const SECRET = "reports-test-secret-0123456789-0123456789";
const PERSONAL = {
  pmEmail: "pm-rahasia@contoh.id",
  pmPhone: "6281200000001",
  npwp: "01.234.567.8-999.000",
  address: "Jl. Rahasia 1",
  billingEmail: "tagihan-rahasia@contoh.id",
  contactName: "Budi Rahasia",
  contactEmail: "budi-rahasia@contoh.id",
  contactPhone: "6281200000002",
  answer: "jawaban-rahasia",
};

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  issuer = await startTestIssuer();
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), { REPORTS_SECRET: SECRET }),
    db,
    closeDb: test.close,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const report = (org: string | null = ORG_A, secret: string | null = SECRET) =>
  app.inject({
    url: `/internal/reports/business${org === null ? "" : `?org_id=${org}`}`,
    headers: secret === null ? {} : bearer(secret),
  });

const one = <T>(rows: T[]): T => rows[0] as T;

async function addProject(values: Partial<typeof projects.$inferInsert> & { code: string }) {
  return one(
    await db
      .insert(projects)
      .values({ orgId: ORG_A, name: `Proyek ${values.code}`, createdBy: "pm", ...values })
      .returning()
  );
}

async function addInvoice(
  projectId: string,
  status: "draft" | "issued" | "partially_paid" | "paid" | "void",
  number: string
) {
  return one(
    await db
      .insert(invoices)
      .values({
        orgId: ORG_A,
        projectId,
        status,
        number,
        issueDate: "2026-12-01",
        dueDate: "2026-12-15",
        subtotal: 10_000_000,
        dpp: 9_166_667,
        ppn: 1_100_000,
        total: 11_100_000,
        ppnEnabled: true,
        createdBy: "pm",
      })
      .returning()
  );
}

async function seed() {
  const main = await addProject({
    code: "A-1",
    status: "in_progress",
    contractValue: 10_000_000,
    paymentScheme: "lump_sum",
    pmEmail: PERSONAL.pmEmail,
    pmPhone: PERSONAL.pmPhone,
    billingNpwp: PERSONAL.npwp,
    billingAddress: PERSONAL.address,
    billingEmail: PERSONAL.billingEmail,
  });
  const internal = await addProject({ code: "A-2", kind: "internal" });
  const archived = await addProject({ code: "A-3", archivedAt: new Date() });
  const other = await addProject({ code: "B-1", orgId: ORG_B, name: "Milik B" });

  const milestone = one(
    await db
      .insert(milestones)
      .values({
        orgId: ORG_A,
        projectId: main.id,
        title: "Desain",
        position: 0,
        status: "awaiting_approval",
        dueDate: "2026-12-20",
      })
      .returning()
  );
  const task = { orgId: ORG_A, projectId: main.id, milestoneId: milestone.id, createdBy: "pm" };
  await db.insert(tasks).values([
    { ...task, title: "Selesai", status: "done", position: 0 },
    { ...task, title: "Belum", status: "todo", position: 1 },
    { ...task, title: "Internal", status: "todo", position: 2, isInternal: true },
  ] as (typeof tasks.$inferInsert)[]);

  await addInvoice(main.id, "draft", "INV-DRAFT");
  await addInvoice(main.id, "void", "INV-VOID");
  const partial = await addInvoice(main.id, "partially_paid", "INV-PARTIAL");
  await db.insert(invoicePayments).values({
    orgId: ORG_A,
    invoiceId: partial.id,
    paidOn: "2026-12-10",
    amountReceived: 5_328_000,
    pph23Withheld: 222_000,
    recordedBy: "pm",
    recordedByName: "PM",
  });

  const link = one(
    await db
      .insert(intakeLinks)
      .values({ orgId: ORG_A, kind: "public", tokenHash: "hash", createdBy: "pm" })
      .returning()
  );
  const intake = {
    orgId: ORG_A,
    linkId: link.id,
    contactName: PERSONAL.contactName,
    contactEmail: PERSONAL.contactEmail,
    contactPhone: PERSONAL.contactPhone,
    answers: { goal: PERSONAL.answer },
  };
  await db.insert(intakes).values([
    { ...intake, status: "draft", projectTitle: "Masih draf" },
    {
      ...intake,
      status: "approved",
      projectTitle: "Toko online",
      companyName: "PT Calon",
      projectId: main.id,
      submittedAt: new Date("2026-12-02T03:00:00Z"),
      decidedAt: new Date("2026-12-03T03:00:00Z"),
    },
  ]);
  return { main, internal, archived, other, partial };
}

describe("GET /internal/reports/business", () => {
  it("404s when REPORTS_SECRET is unset", async () => {
    const test = await createTestDb();
    const off = await buildApp({
      env: testEnv(issuer.issuer()),
      db: test.db,
      closeDb: test.close,
    });
    const res = await off.inject({
      url: `/internal/reports/business?org_id=${ORG_A}`,
      headers: bearer(SECRET),
    });
    expect(res.statusCode).toBe(404);
    await off.close();
  });

  it("401s without or with a wrong bearer, including the cron secret", async () => {
    expect((await report(ORG_A, null)).statusCode).toBe(401);
    expect((await report(ORG_A, "wrong")).statusCode).toBe(401);
    expect((await report(ORG_A, CRON_TEST_SECRET)).statusCode).toBe(401);
    const user = await tokenFor(issuer, ["project:all"]);
    expect((await report(ORG_A, user)).statusCode).toBe(401);
  });

  it("422s without a valid org_id", async () => {
    expect((await report(null)).statusCode).toBe(422);
    expect((await report("bukan-uuid")).statusCode).toBe(422);
  });

  it("returns only the requested organization", async () => {
    const { other } = await seed();
    const a = await report(ORG_A);
    expect(a.statusCode).toBe(200);
    expect(a.body).not.toContain(other.id);
    expect(a.body).not.toContain("Milik B");
    const b = (await report(ORG_B)).json().data;
    expect(b.projects.map((p: { id: string }) => p.id)).toEqual([other.id]);
    expect([b.invoices, b.payments, b.intakes, b.awaiting_milestones]).toEqual([[], [], [], []]);
  });

  it("leaves out draft and void invoices and draft intakes, keeps archived projects", async () => {
    const { main, internal, archived, partial } = await seed();
    const { data } = (await report()).json();
    expect(data.schema_version).toBe(1);
    const byId = new Map(data.projects.map((p: { id: string }) => [p.id, p]));
    expect(byId.size).toBe(3);
    expect(byId.get(archived.id)).toMatchObject({ archived: true });
    expect(byId.get(internal.id)).toMatchObject({ kind: "internal", contract_value: null });
    expect(byId.get(main.id)).toMatchObject({
      code: "A-1",
      archived: false,
      progress: 50,
      contract_value: 10_000_000,
      payment_scheme: "lump_sum",
      retainer_amount: null,
      forecast: { kind: "insufficient" },
      next_milestone: { title: "Desain", due_date: "2026-12-20" },
    });
    expect(data.awaiting_milestones).toEqual([
      { project_id: main.id, title: "Desain", submitted_at: expect.any(String) },
    ]);
    expect(data.invoices).toEqual([
      {
        id: partial.id,
        project_id: main.id,
        number: "INV-PARTIAL",
        status: "partially_paid",
        issue_date: "2026-12-01",
        due_date: "2026-12-15",
        subtotal: 10_000_000,
        ppn: 1_100_000,
        total: 11_100_000,
      },
    ]);
    expect(data.payments).toEqual([
      {
        invoice_id: partial.id,
        paid_on: "2026-12-10",
        amount_received: 5_328_000,
        pph23_withheld: 222_000,
      },
    ]);
    expect(data.intakes).toEqual([
      {
        id: expect.any(String),
        status: "approved",
        project_title: "Toko online",
        company_name: "PT Calon",
        submitted_at: "2026-12-02T03:00:00.000Z",
        decided_at: "2026-12-03T03:00:00.000Z",
        project_id: main.id,
      },
    ]);
  });

  it("has no personal fields", async () => {
    await seed();
    const { body, statusCode } = await report();
    expect(statusCode).toBe(200);
    for (const value of Object.values(PERSONAL)) expect(body).not.toContain(value);
  });

  it("matches the billing summary", async () => {
    const { main } = await seed();
    const pm = await tokenFor(issuer, ["project:all"]);
    const billing = (
      await app.inject({ url: `/v1/projects/${main.id}/billing`, headers: bearer(pm) })
    ).json().data;
    const { payments } = (await report()).json().data;
    const received = payments.reduce(
      (s: number, p: { amount_received: number; pph23_withheld: number }) =>
        s + p.amount_received + p.pph23_withheld,
      0
    );
    expect(received).toBe(5_550_000);
    expect(billing.totals.received).toBe(received);
  });
});
