import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { addMember, callerFixture, clientCaller } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { activities, paymentTerms, projects } from "../../../db/schema/index.js";
import { createActivityRecorder } from "../../activities/recorder.js";
import { createActivitiesRepository } from "../../activities/repository.js";
import { createProjectsRepository } from "../../projects/repository.js";
import { createInvoicesService } from "../invoices.js";
import { createBillingRepository } from "../repository.js";
import { createBillingService } from "../service.js";

let db: Db;
let close: () => Promise<void>;
let billing: ReturnType<typeof createBillingService>;
let invoices: ReturnType<typeof createInvoicesService>;
let projectId: string;
let termIds: string[];
const pm = callerFixture();
const ISSUE = { issue_date: "2026-12-07" };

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

async function setup(ppn = true) {
  const repo = createBillingRepository(db);
  const projectsRepo = createProjectsRepository(db);
  billing = createBillingService(repo, projectsRepo);
  invoices = createInvoicesService(
    repo,
    projectsRepo,
    createActivityRecorder(createActivitiesRepository(db))
  );
  const [p] = await db
    .insert(projects)
    .values({ orgId: pm.orgId, code: "P", name: "Website", createdBy: "u" })
    .returning();
  projectId = p!.id;
  await billing.putProjectBilling(pm, projectId, {
    contract_value: 50_000_000,
    ppn_enabled: ppn,
    billing_name: "PT Klien",
    billing_address: "Jl. Klien",
    billing_npwp: "01.234.567.8-901.000",
    billing_email: null,
  });
  const b = await billing.applyPreset(pm, projectId, {
    scheme: "dp_terms",
    percents: [30, 40, 30],
    middle: [{ trigger: "date", due_on: "2027-01-10" }],
  });
  termIds = b.terms.map((t) => t.id);
}

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  await setup();
});
afterEach(() => close());

const draft = async (i = 1) => (await invoices.draftFromTerm(pm.orgId, termIds[i]!, null))!;

describe("draftFromTerm", () => {
  it("creates one draft per term, with the term as its item", async () => {
    const inv = await draft();
    expect(inv).toMatchObject({
      status: "draft",
      subtotal: 20_000_000,
      total: 22_199_999,
      number: null,
    });
    const detail = await invoices.get(pm, inv.id);
    expect(detail.items).toEqual([
      expect.objectContaining({
        description: "Termin 2",
        qty: 1,
        unit_price: 20_000_000,
        amount: 20_000_000,
      }),
    ]);
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, termIds[1]!));
    expect(term?.status).toBe("invoiced");
  });

  it("returns null the second time (a term never gets two live invoices)", async () => {
    await draft();
    expect(await invoices.draftFromTerm(pm.orgId, termIds[1]!, null)).toBeNull();
  });
});

describe("update", () => {
  it("recomputes totals from the items of a draft", async () => {
    const inv = await draft();
    const updated = await invoices.update(pm, inv.id, {
      items: [
        { description: "Termin 2", qty: 1, unit_price: 10_000_000 },
        { description: "Hosting", qty: 2, unit_price: 5_000_000 },
      ],
      notes: "Terima kasih",
    });
    expect(updated).toMatchObject({
      subtotal: 20_000_000,
      ppn: 2_199_999,
      total: 22_199_999,
      notes: "Terima kasih",
    });
    expect(updated.items.map((i) => i.amount)).toEqual([10_000_000, 10_000_000]);
  });
});

describe("issue", () => {
  it("needs a billing profile", async () => {
    const inv = await draft();
    await expect(invoices.issue(pm, inv.id, ISSUE)).rejects.toMatchObject({
      code: 422,
      message: "Lengkapi profil penagihan terlebih dahulu",
    });
  });

  it("needs the client's billing name", async () => {
    await billing.putProfile(pm, PROFILE);
    await db.update(projects).set({ billingName: null });
    const inv = await draft();
    await expect(invoices.issue(pm, inv.id, ISSUE)).rejects.toMatchObject({
      code: 422,
      message: "Lengkapi data penagihan klien",
    });
  });

  it("numbers it, sets the due date and snapshots issuer and client", async () => {
    await billing.putProfile(pm, PROFILE);
    const inv = await draft();
    const issued = await invoices.issue(pm, inv.id, ISSUE);
    expect(issued).toMatchObject({
      number: "INV/2026/12/0001",
      status: "issued",
      issue_date: "2026-12-07",
      due_date: "2026-12-21",
    });
    expect(issued.snapshot).toMatchObject({
      issuer: { issuer_name: "PT Monexa Digital" },
      client: { name: "PT Klien", npwp: "01.234.567.8-901.000" },
      project: { code: "P", name: "Website" },
      org: { slug: "contoh", name: "PT Contoh" },
      letterhead: null,
    });
    const acts = await db.select().from(activities);
    expect(acts.map((a) => a.type)).toContain("invoice_issued");
    await expect(invoices.issue(pm, inv.id, ISSUE)).rejects.toMatchObject({ code: 422 });
  });
});

describe("payments", () => {
  async function issued() {
    await billing.putProfile(pm, PROFILE);
    return invoices.issue(pm, (await draft()).id, ISSUE);
  }

  it("marks the invoice and its term paid once received plus PPh 23 covers the total", async () => {
    const inv = await issued();
    const partial = await invoices.addPayment(pm, inv.id, {
      paid_on: "2026-12-20",
      amount_received: 10_000_000,
      pph23_withheld: 0,
      reference: "TRF-1",
    });
    expect(partial.status).toBe("partially_paid");
    const paid = await invoices.addPayment(pm, inv.id, {
      paid_on: "2026-12-21",
      amount_received: 11_799_999,
      pph23_withheld: 400_000,
      reference: "TRF-2",
    });
    expect(paid.status).toBe("paid");
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, termIds[1]!));
    expect(term?.status).toBe("paid");
    const back = await invoices.removePayment(pm, inv.id, paid.payments[1]!.id);
    expect(back.status).toBe("partially_paid");
  });

  it("refuses payments on a draft", async () => {
    const inv = await draft();
    await expect(
      invoices.addPayment(pm, inv.id, {
        paid_on: "2026-12-20",
        amount_received: 1,
        pph23_withheld: 0,
        reference: "",
      })
    ).rejects.toMatchObject({ code: 422 });
  });

  it("hides payment references from clients", async () => {
    const inv = await issued();
    await invoices.addPayment(pm, inv.id, {
      paid_on: "2026-12-20",
      amount_received: 1,
      pph23_withheld: 0,
      reference: "TRF-1",
    });
    await addMember(db, projectId, "client-1");
    const seen = await invoices.get(clientCaller(), inv.id);
    expect(seen.payments[0]?.reference).toBeNull();
  });
});

describe("void", () => {
  it("is refused while payments exist", async () => {
    await billing.putProfile(pm, PROFILE);
    const inv = await invoices.issue(pm, (await draft()).id, ISSUE);
    await invoices.addPayment(pm, inv.id, {
      paid_on: "2026-12-20",
      amount_received: 1,
      pph23_withheld: 0,
      reference: "",
    });
    await expect(invoices.void(pm, inv.id)).rejects.toMatchObject({
      code: 422,
      message: "Hapus pembayaran terlebih dahulu",
    });
  });

  it("puts the term back on schedule so a new draft can be made", async () => {
    const inv = await draft();
    expect((await invoices.void(pm, inv.id)).status).toBe("void");
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, termIds[1]!));
    expect(term?.status).toBe("scheduled");
    expect(await invoices.draftFromTerm(pm.orgId, termIds[1]!, null)).not.toBeNull();
  });
});

describe("visibility", () => {
  it("hides drafts from clients and other orgs", async () => {
    const inv = await draft();
    await addMember(db, projectId, "client-1");
    await expect(invoices.get(clientCaller(), inv.id)).rejects.toMatchObject({ code: 404 });
    await expect(
      invoices.get(callerFixture({ orgId: "00000000-0000-4000-8000-00000000000b" }), inv.id)
    ).rejects.toMatchObject({ code: 404 });
  });

  it("refuses changes from callers without billing permission", async () => {
    const inv = await draft();
    await addMember(db, projectId, "client-1");
    await expect(invoices.void(clientCaller(), inv.id)).rejects.toMatchObject({ code: 403 });
  });
});

describe("draftForRetainer", () => {
  it("creates one retainer term and draft per month", async () => {
    await billing.applyPreset(pm, projectId, { scheme: "retainer", amount: 5_000_000, day: 5 });
    const inv = await invoices.draftForRetainer(pm.orgId, projectId, "2026-12");
    expect(inv).toMatchObject({ subtotal: 5_000_000 });
    const detail = await invoices.get(pm, inv!.id);
    expect(detail.items[0]?.description).toBe("Retainer Desember 2026");
    expect(await invoices.draftForRetainer(pm.orgId, projectId, "2026-12")).toBeNull();
  });
});
