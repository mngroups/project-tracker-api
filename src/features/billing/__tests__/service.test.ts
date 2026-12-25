import { createTestDb } from "../../../__tests__/db.js";
import { addMember, callerFixture, clientCaller, ORG_B } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { milestones, paymentTerms, projects } from "../../../db/schema/index.js";
import { createProjectsRepository } from "../../projects/repository.js";
import { createBillingRepository } from "../repository.js";
import { createBillingService } from "../service.js";

let db: Db;
let close: () => Promise<void>;
let service: ReturnType<typeof createBillingService>;
let projectId: string;
let milestoneId: string;
const pm = callerFixture();

const PROFILE = {
  issuer_name: "PT Monexa Digital",
  issuer_address: "Jl. Contoh 1, Jakarta",
  issuer_npwp: null,
  issuer_phone: null,
  issuer_email: null,
  bank_name: "BCA",
  bank_account: "1234567890",
  bank_holder: "PT Monexa Digital",
  invoice_prefix: "INV",
  default_due_days: 14,
  footer_note: "",
};
const BILLING = {
  contract_value: 50_000_000,
  ppn_enabled: true,
  pph23_enabled: false,
  billing_name: "PT Klien",
  billing_address: "Jl. Klien 2",
  billing_npwp: null,
  billing_email: null,
};
const DP = {
  scheme: "dp_terms" as const,
  percents: [30, 40, 30],
  middle: [{ trigger: "milestone_approved" as const, milestone_id: "" }],
};

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  service = createBillingService(createBillingRepository(db), createProjectsRepository(db));
  const [p] = await db
    .insert(projects)
    .values({ orgId: pm.orgId, code: "P", name: "Website", createdBy: "u" })
    .returning();
  projectId = p!.id;
  const [m] = await db
    .insert(milestones)
    .values({ orgId: pm.orgId, projectId, title: "Desain", position: 0 })
    .returning();
  milestoneId = m!.id;
  DP.middle[0]!.milestone_id = milestoneId;
});
afterEach(() => close());

describe("billing profile", () => {
  it("is null until saved, then returned", async () => {
    expect(await service.getProfile(pm)).toBeNull();
    await service.putProfile(pm, PROFILE);
    expect(await service.getProfile(pm)).toMatchObject({ issuer_name: "PT Monexa Digital" });
    await service.putProfile(pm, { ...PROFILE, bank_name: "Mandiri" });
    expect((await service.getProfile(pm))?.bank_name).toBe("Mandiri");
  });

  it("refuses a caller without billing permission", async () => {
    await expect(service.putProfile(clientCaller(), PROFILE)).rejects.toMatchObject({ code: 403 });
  });
});

describe("project billing", () => {
  it("applies the DP preset and reports totals", async () => {
    await service.putProjectBilling(pm, projectId, BILLING);
    const billing = await service.applyPreset(pm, projectId, DP);
    expect(billing.payment_scheme).toBe("dp_terms");
    expect(billing.terms.map((t) => [t.label, t.amount, t.status])).toEqual([
      ["DP", 15_000_000, "scheduled"],
      ["Termin 2", 20_000_000, "scheduled"],
      ["Pelunasan", 15_000_000, "scheduled"],
    ]);
    expect(billing.terms[1]?.milestone_id).toBe(milestoneId);
    expect(billing.sum_matches).toBe(true);
    expect(billing.totals).toEqual({
      contract: 50_000_000,
      billed: 0,
      received: 0,
      outstanding: 0,
    });
  });

  it("asks for the contract value before a preset", async () => {
    await expect(service.applyPreset(pm, projectId, DP)).rejects.toMatchObject({
      code: 422,
      message: "Isi nilai kontrak terlebih dahulu",
    });
  });

  it("turns the scheme custom and flags the sum when a term is edited", async () => {
    await service.putProjectBilling(pm, projectId, BILLING);
    const { terms } = await service.applyPreset(pm, projectId, DP);
    const billing = await service.updateTerm(pm, projectId, terms[0]!.id, { amount: 10_000_000 });
    expect(billing.payment_scheme).toBe("custom");
    expect(billing.sum_matches).toBe(false);
  });

  it("refuses to change or delete an invoiced term", async () => {
    await service.putProjectBilling(pm, projectId, BILLING);
    const { terms } = await service.applyPreset(pm, projectId, DP);
    await db.update(paymentTerms).set({ status: "invoiced" });
    const msg = { code: 422, message: "Termin yang sudah ditagih tidak dapat diubah" };
    await expect(
      service.updateTerm(pm, projectId, terms[0]!.id, { amount: 1 })
    ).rejects.toMatchObject(msg);
    await expect(service.deleteTerm(pm, projectId, terms[0]!.id)).rejects.toMatchObject(msg);
  });

  it("keeps invoiced terms when a preset is applied again", async () => {
    await service.putProjectBilling(pm, projectId, BILLING);
    const { terms } = await service.applyPreset(pm, projectId, DP);
    const { eq } = await import("drizzle-orm");
    await db
      .update(paymentTerms)
      .set({ status: "invoiced" })
      .where(eq(paymentTerms.id, terms[0]!.id));
    const billing = await service.applyPreset(pm, projectId, { scheme: "lump_sum", at: "end" });
    // The new scheme splits only what is not billed yet: 50 jt - 15 jt DP.
    expect(billing.terms.map((t) => [t.label, t.status, t.amount])).toEqual([
      ["DP", "invoiced", 15_000_000],
      ["Pembayaran penuh", "scheduled", 35_000_000],
    ]);
    expect(billing.sum_matches).toBe(true);
  });

  it("refuses a new scheme once the whole contract is billed", async () => {
    await service.putProjectBilling(pm, projectId, BILLING);
    await service.applyPreset(pm, projectId, { scheme: "lump_sum", at: "start" });
    await db.update(paymentTerms).set({ status: "paid" });
    await expect(
      service.applyPreset(pm, projectId, { scheme: "lump_sum", at: "end" })
    ).rejects.toMatchObject({ code: 422, message: "Seluruh nilai kontrak sudah ditagih" });
  });

  it("adds a manual term at the end", async () => {
    await service.putProjectBilling(pm, projectId, BILLING);
    const billing = await service.createTerm(pm, projectId, {
      label: "Tambahan",
      amount: 1_000_000,
      trigger: "manual",
      milestone_id: null,
      due_on: null,
    });
    expect(billing.terms.at(-1)).toMatchObject({ label: "Tambahan", trigger: "manual" });
    expect(billing.payment_scheme).toBe("custom");
  });

  it("answers 404 for another org's project and for a non-member client", async () => {
    await expect(
      service.getProjectBilling(callerFixture({ orgId: ORG_B }), projectId)
    ).rejects.toMatchObject({ code: 404 });
    await expect(service.getProjectBilling(clientCaller(), projectId)).rejects.toMatchObject({
      code: 404,
    });
    await addMember(db, projectId, "client-1");
    await expect(service.getProjectBilling(clientCaller(), projectId)).resolves.toBeDefined();
  });

  it("stores retainer settings with the retainer preset", async () => {
    await service.putProjectBilling(pm, projectId, { ...BILLING, contract_value: null });
    const billing = await service.applyPreset(pm, projectId, {
      scheme: "retainer",
      amount: 5_000_000,
      day: 5,
    });
    expect(billing).toMatchObject({
      payment_scheme: "retainer",
      retainer: { amount: 5_000_000, day: 5 },
      terms: [],
    });
  });
});
