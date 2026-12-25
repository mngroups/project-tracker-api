import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { addMember, callerFixture, clientCaller } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { activities, invoicePayments, paymentTerms, projects } from "../../../db/schema/index.js";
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
    pph23_enabled: false,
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

describe("PPh 23", () => {
  const PAYMENT = {
    paid_on: "2026-12-20",
    amount_received: 1_000_000,
    pph23_withheld: 0,
    reference: "TRF",
  };
  const enableOnProject = () =>
    db.update(projects).set({ pph23Enabled: true }).where(eq(projects.id, projectId));

  async function issued(subtotal?: number) {
    await billing.putProfile(pm, PROFILE);
    const inv = await draft();
    if (subtotal) {
      await invoices.update(pm, inv.id, {
        items: [{ description: "Jasa", qty: 1, unit_price: subtotal }],
      });
    }
    return invoices.issue(pm, inv.id, ISSUE);
  }

  it("issue copies the project's PPh 23 flag", async () => {
    await enableOnProject();
    const inv = await issued();
    expect(inv).toMatchObject({ pph23_enabled: true, pph23_expected: 400_000, pay_url: null });
    await db.update(projects).set({ pph23Enabled: false }).where(eq(projects.id, projectId));
    expect((await invoices.get(pm, inv.id)).pph23_enabled).toBe(true);
  });

  it("PATCH pph23 toggles an issued invoice without payments", async () => {
    const inv = await issued();
    expect(inv).toMatchObject({ pph23_enabled: false, amount_due: 22_199_999 });
    expect(await invoices.setPph23(pm, inv.id, true)).toMatchObject({
      pph23_enabled: true,
      pph23_expected: 400_000,
      amount_due: 21_799_999,
      total: 22_199_999,
    });
    expect(await invoices.setPph23(pm, inv.id, false)).toMatchObject({
      pph23_enabled: false,
      amount_due: 22_199_999,
    });
  });

  it("PATCH pph23 is refused after a payment", async () => {
    const inv = await issued();
    await invoices.addPayment(pm, inv.id, PAYMENT);
    await expect(invoices.setPph23(pm, inv.id, true)).rejects.toMatchObject({
      code: 422,
      message: "PPh 23 tidak bisa diubah setelah ada pembayaran",
    });
  });

  it("PATCH pph23 is refused on a draft and on a void invoice", async () => {
    const inv = await draft();
    const refused = {
      code: 422,
      message: "PPh 23 hanya bisa diubah pada invoice yang sudah diterbitkan",
    };
    await expect(invoices.setPph23(pm, inv.id, true)).rejects.toMatchObject(refused);
    await invoices.void(pm, inv.id);
    await expect(invoices.setPph23(pm, inv.id, true)).rejects.toMatchObject(refused);
  });

  it("detail returns amount_due for subtotal 10_000_000 with PPN and PPh", async () => {
    await enableOnProject();
    const inv = await issued(10_000_000);
    expect(inv).toMatchObject({
      total: 11_099_999,
      pph23_expected: 200_000,
      amount_due: 10_899_999,
    });
  });

  it("ignores a soft-deleted payment in status, amount_due and totals", async () => {
    await enableOnProject();
    const inv = await issued();
    await db.insert(invoicePayments).values({
      orgId: pm.orgId,
      invoiceId: inv.id,
      paidOn: "2026-12-19",
      amountReceived: 22_199_999,
      pph23Withheld: 0,
      reference: "Midtrans",
      recordedBy: "midtrans",
      recordedByName: "Midtrans",
      source: "midtrans",
      deletedAt: new Date(),
      deletedBy: "u",
      deleteReason: "Refund",
    });
    const after = await invoices.addPayment(pm, inv.id, PAYMENT);
    expect(after).toMatchObject({
      status: "partially_paid",
      settled: 1_000_000,
      amount_due: 20_799_999,
    });
    expect(after.payments).toHaveLength(2);
    expect(after.payments[0]).toMatchObject({
      source: "midtrans",
      deleted: true,
      delete_reason: "Refund",
      pph23_slip_received: false,
      pph23_slip_attachment_id: null,
    });
    expect(after.payments[1]).toMatchObject({ source: "manual", deleted: false });
    expect((await billing.getProjectBilling(pm, projectId)).totals.received).toBe(1_000_000);

    await addMember(db, projectId, "client-1");
    const seen = await invoices.get(clientCaller(), inv.id);
    expect(seen.payments[0]).toMatchObject({ deleted: true, delete_reason: null });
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

  it("is not undone by an online payment whose refresh read the invoice just before the void", async () => {
    await billing.putProfile(pm, PROFILE);
    const inv = await invoices.issue(pm, (await draft()).id, ISSUE);
    const repo = createBillingRepository(db);
    let race = true;
    // The webhook's transaction reads the invoice; staff void it and commit; then it writes.
    const racing = createInvoicesService(
      {
        ...repo,
        async findInvoice(orgId: string, id: string) {
          const row = await repo.findInvoice(orgId, id);
          if (race) {
            race = false;
            await invoices.void(pm, id);
            // The late Midtrans payment the refresh is about.
            await db.insert(invoicePayments).values({
              orgId,
              invoiceId: id,
              paidOn: "2026-12-26",
              amountReceived: inv.total,
              recordedBy: "midtrans",
              recordedByName: "Midtrans",
              source: "midtrans",
            });
          }
          return row;
        },
      },
      createProjectsRepository(db),
      createActivityRecorder(createActivitiesRepository(db))
    );
    const after = await racing.refreshAfterPayment(pm.orgId, inv.id);
    expect(after?.row.status).toBe("void");
    expect(after?.settled).toBe(inv.total);
    expect((await repo.findInvoice(pm.orgId, inv.id))?.status).toBe("void");
    const [term] = await db.select().from(paymentTerms).where(eq(paymentTerms.id, termIds[1]!));
    expect(term?.status).toBe("scheduled");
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
