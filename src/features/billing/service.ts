import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { BillingProfileRow, PaymentTermRow, ProjectRow } from "../../db/schema/index.js";
import { assertClientProject } from "../projects/kind.js";
import type { ProjectsRepository } from "../projects/repository.js";
import { buildTerms, checkSum, type PresetInput } from "./presets.js";
import type { BillingRepository, InvoiceWithSettled } from "./repository.js";
import type {
  BillingProfile,
  BillingProfileBody,
  CreateTermBody,
  InvoiceSummary,
  PaymentTerm,
  ProjectBilling,
  ProjectBillingBody,
  UpdateTermBody,
} from "./schema.js";

export const MESSAGES = {
  notFound: "Data tidak ditemukan",
  forbidden: "Anda tidak memiliki akses untuk mengatur penagihan",
  noContract: "Isi nilai kontrak terlebih dahulu",
  termLocked: "Termin yang sudah ditagih tidak dapat diubah",
  fullyBilled: "Seluruh nilai kontrak sudah ditagih",
  milestoneMissing: "Milestone tidak ditemukan",
} as const;

/** Invoice statuses that count as billed. */
const BILLED = new Set(["issued", "partially_paid", "paid"]);

export function requireBilling(caller: Caller): void {
  if (!caller.canManageBilling) throw new AppError(403, MESSAGES.forbidden);
}

export const toProfile = (r: BillingProfileRow): BillingProfile => ({
  issuer_name: r.issuerName,
  issuer_address: r.issuerAddress,
  issuer_npwp: r.issuerNpwp,
  issuer_phone: r.issuerPhone,
  issuer_email: r.issuerEmail,
  bank_name: r.bankName,
  bank_account: r.bankAccount,
  bank_holder: r.bankHolder,
  invoice_prefix: r.invoicePrefix,
  default_due_days: r.defaultDueDays,
  footer_note: r.footerNote,
});

export const toInvoiceSummary = (r: InvoiceWithSettled): InvoiceSummary => ({
  id: r.id,
  number: r.number,
  status: r.status,
  term_id: r.termId,
  issue_date: r.issueDate,
  due_date: r.dueDate,
  total: r.total,
  settled: r.settled,
});

/** Business logic: no Fastify, no SQL. */
export function createBillingService(repo: BillingRepository, projects: ProjectsRepository) {
  async function mustFindProject(caller: Caller, projectId: string): Promise<ProjectRow> {
    const row = await projects.findProject(caller, projectId);
    if (!row) throw new AppError(404, MESSAGES.notFound);
    return row;
  }

  async function mustFindTerm(
    caller: Caller,
    projectId: string,
    id: string
  ): Promise<PaymentTermRow> {
    const term = await repo.findTerm(caller.orgId, projectId, id);
    if (!term) throw new AppError(404, MESSAGES.notFound);
    if (term.status !== "scheduled") throw new AppError(422, MESSAGES.termLocked);
    return term;
  }

  async function mustOwnMilestone(
    caller: Caller,
    projectId: string,
    id: string | null | undefined
  ) {
    if (!id) return;
    const ms = await repo.milestonesOf(caller.orgId, projectId);
    if (!ms.some((m) => m.id === id)) throw new AppError(422, MESSAGES.milestoneMissing);
  }

  async function present(caller: Caller, projectId: string): Promise<ProjectBilling> {
    const project = await repo.findProject(caller.orgId, projectId);
    if (!project) throw new AppError(404, MESSAGES.notFound);
    const withDrafts = caller.canManageBilling;
    const [terms, invoices] = await Promise.all([
      repo.termsOf(caller.orgId, projectId),
      repo.invoicesOf(caller.orgId, projectId, withDrafts),
    ]);
    const visible = new Map(
      invoices.filter((i) => i.status !== "void" && i.termId).map((i) => [i.termId as string, i.id])
    );
    const billed = invoices.filter((i) => BILLED.has(i.status));
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const billedTotal = sum(billed.map((i) => i.total));
    const received = sum(billed.map((i) => i.settled));
    return {
      contract_value: project.contractValue,
      ppn_enabled: project.ppnEnabled,
      pph23_enabled: project.pph23Enabled,
      payment_scheme: project.paymentScheme,
      billing: {
        name: project.billingName,
        address: project.billingAddress,
        npwp: project.billingNpwp,
        email: project.billingEmail,
      },
      retainer: { amount: project.retainerAmount, day: project.retainerDay },
      terms: terms.map(
        (t): PaymentTerm => ({
          id: t.id,
          position: t.position,
          label: t.label,
          amount: t.amount,
          percent: t.percent,
          trigger: t.trigger,
          milestone_id: t.milestoneId,
          due_on: t.dueOn,
          period: t.period,
          status: t.status,
          invoice_id: visible.get(t.id) ?? null,
        })
      ),
      invoices: invoices.map(toInvoiceSummary),
      totals: {
        contract: project.contractValue ?? 0,
        billed: billedTotal,
        received,
        outstanding: billedTotal - received,
      },
      sum_matches: checkSum(project.contractValue, terms).matches,
    };
  }

  /** A hand edit makes a preset schedule custom; a retainer stays a retainer. */
  async function markCustom(caller: Caller, project: ProjectRow): Promise<void> {
    if (project.paymentScheme !== "retainer") {
      await repo.updateProject(caller.orgId, project.id, { paymentScheme: "custom" });
    }
  }

  return {
    present,

    async getProfile(caller: Caller): Promise<BillingProfile | null> {
      const row = await repo.getProfile(caller.orgId);
      return row ? toProfile(row) : null;
    },

    async putProfile(caller: Caller, body: BillingProfileBody): Promise<BillingProfile> {
      requireBilling(caller);
      const row = await repo.upsertProfile(caller.orgId, {
        issuerName: body.issuer_name,
        issuerAddress: body.issuer_address,
        issuerNpwp: body.issuer_npwp,
        issuerPhone: body.issuer_phone,
        issuerEmail: body.issuer_email,
        bankName: body.bank_name,
        bankAccount: body.bank_account,
        bankHolder: body.bank_holder,
        invoicePrefix: body.invoice_prefix,
        defaultDueDays: body.default_due_days,
        footerNote: body.footer_note,
        updatedBy: caller.userId,
      });
      return toProfile(row);
    },

    async getProjectBilling(caller: Caller, projectId: string): Promise<ProjectBilling> {
      await mustFindProject(caller, projectId);
      return present(caller, projectId);
    },

    async putProjectBilling(caller: Caller, projectId: string, body: ProjectBillingBody) {
      requireBilling(caller);
      assertClientProject(await mustFindProject(caller, projectId));
      await repo.updateProject(caller.orgId, projectId, {
        contractValue: body.contract_value,
        ppnEnabled: body.ppn_enabled,
        ...(body.pph23_enabled !== undefined && { pph23Enabled: body.pph23_enabled }),
        billingName: body.billing_name,
        billingAddress: body.billing_address,
        billingNpwp: body.billing_npwp,
        billingEmail: body.billing_email,
      });
      await projects.touch(caller.orgId, projectId);
      return present(caller, projectId);
    },

    async applyPreset(caller: Caller, projectId: string, input: PresetInput) {
      requireBilling(caller);
      const project = await mustFindProject(caller, projectId);
      assertClientProject(project);
      if (input.scheme === "retainer") {
        await repo.replaceScheduledTerms(caller.orgId, projectId, []);
        await repo.updateProject(caller.orgId, projectId, {
          paymentScheme: "retainer",
          retainerAmount: input.amount,
          retainerDay: input.day,
        });
        return present(caller, projectId);
      }
      if (project.contractValue === null) throw new AppError(422, MESSAGES.noContract);
      // Billed terms stay; the new scheme splits only the rest, so the contract is never
      // scheduled twice.
      const billed = (await repo.termsOf(caller.orgId, projectId))
        .filter((t) => t.status === "invoiced" || t.status === "paid")
        .reduce((sum, t) => sum + t.amount, 0);
      const remaining = project.contractValue - billed;
      if (remaining <= 0) throw new AppError(422, MESSAGES.fullyBilled);
      const drafts = buildTerms(remaining, input, await repo.milestonesOf(caller.orgId, projectId));
      await repo.replaceScheduledTerms(caller.orgId, projectId, drafts);
      await repo.updateProject(caller.orgId, projectId, {
        paymentScheme: input.scheme,
        retainerAmount: null,
        retainerDay: null,
      });
      return present(caller, projectId);
    },

    async createTerm(caller: Caller, projectId: string, body: CreateTermBody) {
      requireBilling(caller);
      const project = await mustFindProject(caller, projectId);
      assertClientProject(project);
      await mustOwnMilestone(caller, projectId, body.milestone_id);
      await repo.insertTerms(caller.orgId, projectId, [
        {
          label: body.label,
          amount: body.amount,
          percent: null,
          trigger: body.trigger,
          milestoneId: body.milestone_id,
          dueOn: body.due_on,
        },
      ]);
      await markCustom(caller, project);
      return present(caller, projectId);
    },

    async updateTerm(caller: Caller, projectId: string, id: string, body: UpdateTermBody) {
      requireBilling(caller);
      const project = await mustFindProject(caller, projectId);
      assertClientProject(project);
      await mustFindTerm(caller, projectId, id);
      await mustOwnMilestone(caller, projectId, body.milestone_id);
      await repo.updateTerm(caller.orgId, projectId, id, {
        ...(body.label !== undefined && { label: body.label }),
        ...(body.amount !== undefined && { amount: body.amount, percent: null }),
        ...(body.trigger !== undefined && { trigger: body.trigger }),
        ...(body.milestone_id !== undefined && { milestoneId: body.milestone_id }),
        ...(body.due_on !== undefined && { dueOn: body.due_on }),
      });
      await markCustom(caller, project);
      return present(caller, projectId);
    },

    async deleteTerm(caller: Caller, projectId: string, id: string) {
      requireBilling(caller);
      const project = await mustFindProject(caller, projectId);
      await mustFindTerm(caller, projectId, id);
      await repo.deleteTerm(caller.orgId, projectId, id);
      await markCustom(caller, project);
      return present(caller, projectId);
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
