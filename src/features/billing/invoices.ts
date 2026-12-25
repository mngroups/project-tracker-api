import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { InvoiceRow } from "../../db/schema/index.js";
import type { ActivityRecorder } from "../activities/recorder.js";
import type { EmailNotifier } from "../email/notifier.js";
import type { PayLinks } from "../payments/pay-service.js";
import { isUniqueViolation, type ProjectsRepository } from "../projects/repository.js";
import { amountDue, computeTotals, paymentStatus, pph23Expected } from "./money.js";
import type { BillingRepository, NewItem } from "./repository.js";
import type {
  InvoiceDetail,
  InvoiceSnapshot,
  IssueBody,
  LetterheadSnapshot,
  PaymentBody,
  UpdateInvoiceBody,
} from "./schema.js";
import { requireBilling, toProfile } from "./service.js";

export const INVOICE_MESSAGES = {
  notFound: "Invoice tidak ditemukan",
  notDraft: "Hanya draft invoice yang dapat diubah",
  noProfile: "Lengkapi profil penagihan terlebih dahulu",
  noClient: "Lengkapi data penagihan klien",
  notPayable: "Pembayaran hanya untuk invoice yang sudah diterbitkan",
  hasPayments: "Hapus pembayaran terlebih dahulu",
  alreadyVoid: "Invoice sudah dibatalkan",
  reasonRequired: "Alasan wajib diisi",
  pph23Locked: "PPh 23 tidak bisa diubah setelah ada pembayaran",
  pph23NotIssued: "PPh 23 hanya bisa diubah pada invoice yang sudah diterbitkan",
} as const;

const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

/** `"2026-12"` → `"Desember 2026"`. */
export const periodLabel = (period: string): string => {
  const [y, m] = period.split("-");
  return `${MONTHS[Number(m) - 1]} ${y}`;
};

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Today in Indonesia (WIB): due dates and retainer days are local dates. */
export const jakartaToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());

const PAYABLE = new Set(["issued", "partially_paid", "paid"]);

export type InvoicesDeps = {
  /** The org's letterhead for invoices (default or invoice-specific); none until Task 9 wires it. */
  letterheadFor?: (orgId: string) => Promise<LetterheadSnapshot | null>;
  /** Emails the client once an invoice is issued; never throws. */
  email?: EmailNotifier;
  /** Online pay links; unset when online payments are not configured. */
  payLinks?: Pick<PayLinks, "urlFor">;
};

/** Business logic of invoices: no Fastify, no SQL. */
export function createInvoicesService(
  repo: BillingRepository,
  projects: ProjectsRepository,
  activity: ActivityRecorder,
  deps: InvoicesDeps = {}
) {
  /** An invoice the caller may see: in scope, and not a draft unless they manage billing. */
  async function mustFind(caller: Caller, id: string): Promise<InvoiceRow> {
    const row = await repo.findInvoice(caller.orgId, id);
    const visible =
      row &&
      (caller.canManageBilling || row.status !== "draft") &&
      (await projects.findProject(caller, row.projectId));
    if (!row || !visible) throw new AppError(404, INVOICE_MESSAGES.notFound);
    return row;
  }

  async function present(
    caller: Caller,
    row: InvoiceRow,
    { payLink = true } = {}
  ): Promise<InvoiceDetail> {
    const [items, payments] = await Promise.all([
      repo.itemsOf(row.orgId, row.id),
      repo.allPaymentsOf(row.orgId, row.id),
    ]);
    const live = payments.filter((p) => !p.deletedAt);
    const full = caller.canManageBilling;
    const due = amountDue(row, live).amountDue;
    return {
      id: row.id,
      project_id: row.projectId,
      number: row.number,
      status: row.status,
      term_id: row.termId,
      issue_date: row.issueDate,
      due_date: row.dueDate,
      subtotal: row.subtotal,
      dpp: row.dpp,
      ppn: row.ppn,
      total: row.total,
      ppn_enabled: row.ppnEnabled,
      pph23_enabled: row.pph23Enabled,
      pph23_expected: pph23Expected(row.subtotal, row.pph23Enabled),
      amount_due: due,
      pay_url: (payLink && (await deps.payLinks?.urlFor(caller, row, due))) || null,
      notes: row.notes,
      settled: live.reduce((s, p) => s + p.amountReceived + p.pph23Withheld, 0),
      items: items.map((i) => ({
        id: i.id,
        description: i.description,
        qty: i.qty,
        unit_price: i.unitPrice,
        amount: i.amount,
      })),
      payments: payments.map((p) => ({
        id: p.id,
        paid_on: p.paidOn,
        amount_received: p.amountReceived,
        pph23_withheld: p.pph23Withheld,
        reference: full ? p.reference : null,
        recorded_by_name: full ? p.recordedByName : null,
        source: p.source,
        deleted: p.deletedAt !== null,
        delete_reason: full ? p.deleteReason : null,
        pph23_slip_received: p.pph23SlipReceivedAt !== null,
        pph23_slip_attachment_id: p.pph23SlipAttachmentId,
      })),
      snapshot: (row.snapshot as InvoiceSnapshot | null) ?? null,
    };
  }

  /**
   * Recomputes the status from payments and keeps the term in step. A void invoice stays void,
   * also one voided after `row` was read (a late online payment is still recorded on it), and
   * its term is left alone: the term is scheduled again or belongs to the invoice re-issued for
   * it (one live invoice per term).
   */
  async function refreshStatus(row: InvoiceRow): Promise<{ row: InvoiceRow; settled: number }> {
    const payments = await repo.paymentsOf(row.orgId, row.id);
    const settled = payments.reduce((s, p) => s + p.amountReceived + p.pph23Withheld, 0);
    if (row.status === "void") return { row, settled };
    const status = paymentStatus(row.total, payments);
    // Guarded: `row` may be stale, and a void committed since must not be overwritten.
    const updated = await repo.setPaymentStatus(row.orgId, row.id, status);
    if (!updated) {
      return { row: (await repo.findInvoice(row.orgId, row.id)) ?? row, settled };
    }
    if (row.termId) {
      await repo.setTermStatus(row.orgId, row.termId, status === "paid" ? "paid" : "invoiced");
    }
    return { row: updated, settled };
  }

  async function settle(caller: Caller, row: InvoiceRow): Promise<InvoiceDetail> {
    return present(caller, (await refreshStatus(row)).row);
  }

  async function draftFromTerm(
    orgId: string,
    termId: string,
    actor: { id: string; name: string } | null
  ): Promise<InvoiceRow | null> {
    const term = await repo.findTermById(orgId, termId);
    if (term?.status !== "scheduled") return null;
    const project = await repo.findProject(orgId, term.projectId);
    if (!project) return null;
    const totals = computeTotals(term.amount, project.ppnEnabled);
    return repo.insertDraft(
      orgId,
      {
        projectId: term.projectId,
        termId: term.id,
        ...totals,
        ppnEnabled: project.ppnEnabled,
        createdBy: actor?.id ?? "system",
      },
      [{ description: term.label, qty: 1, unitPrice: term.amount, amount: term.amount }]
    );
  }

  return {
    draftFromTerm,

    /** The retainer term and draft of one month; null when that month is already billed. */
    async draftForRetainer(orgId: string, projectId: string, period: string) {
      const project = await repo.findProject(orgId, projectId);
      if (!project?.retainerAmount) return null;
      let termId: string;
      try {
        const [term] = await repo.insertTerms(orgId, projectId, [
          {
            label: `Retainer ${periodLabel(period)}`,
            amount: project.retainerAmount,
            percent: null,
            trigger: "manual",
            milestoneId: null,
            dueOn: null,
            period,
          },
        ]);
        termId = (term as { id: string }).id;
      } catch (err) {
        if (isUniqueViolation(err)) return null;
        throw err;
      }
      return draftFromTerm(orgId, termId, null);
    },

    /** A manual "Buat invoice" on a scheduled term. */
    async draftManually(caller: Caller, projectId: string, termId: string) {
      requireBilling(caller);
      if (!(await projects.findProject(caller, projectId))) {
        throw new AppError(404, INVOICE_MESSAGES.notFound);
      }
      const term = await repo.findTerm(caller.orgId, projectId, termId);
      if (!term) throw new AppError(404, INVOICE_MESSAGES.notFound);
      const row = await draftFromTerm(caller.orgId, termId, {
        id: caller.userId,
        name: caller.userName,
      });
      return row ? present(caller, row) : null;
    },

    async get(caller: Caller, id: string): Promise<InvoiceDetail> {
      return present(caller, await mustFind(caller, id));
    },

    /**
     * For bukti potong, which outlives its project: billing managers also reach invoices of
     * archived projects. No pay link there, as the public pay page does not open them.
     */
    async getIncludingArchived(caller: Caller, id: string): Promise<InvoiceDetail> {
      requireBilling(caller);
      const row = await repo.findInvoice(caller.orgId, id);
      const project = row && (await repo.findProjectWithArchived(caller, row.projectId));
      if (!row || !project) throw new AppError(404, INVOICE_MESSAGES.notFound);
      return present(caller, row, { payLink: !project.archivedAt });
    },

    async update(caller: Caller, id: string, body: UpdateInvoiceBody): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      if (current.status !== "draft") throw new AppError(422, INVOICE_MESSAGES.notDraft);
      const items: NewItem[] | undefined = body.items?.map((i) => ({
        description: i.description,
        qty: i.qty,
        unitPrice: i.unit_price,
        amount: i.qty * i.unit_price,
      }));
      const totals = items
        ? computeTotals(
            items.reduce((s, i) => s + i.amount, 0),
            current.ppnEnabled
          )
        : {};
      const row = await repo.updateInvoice(
        caller.orgId,
        id,
        "draft",
        {
          ...totals,
          ...(body.notes !== undefined && { notes: body.notes }),
          ...(body.issue_date !== undefined && { issueDate: body.issue_date }),
          ...(body.due_date !== undefined && { dueDate: body.due_date }),
        },
        items
      );
      if (!row) throw new AppError(422, INVOICE_MESSAGES.notDraft);
      return present(caller, row);
    },

    async issue(caller: Caller, id: string, body: IssueBody): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      if (current.status !== "draft") throw new AppError(422, INVOICE_MESSAGES.notDraft);
      const profile = await repo.getProfile(caller.orgId);
      if (!profile) throw new AppError(422, INVOICE_MESSAGES.noProfile);
      const project = await repo.findProject(caller.orgId, current.projectId);
      if (!project?.billingName) throw new AppError(422, INVOICE_MESSAGES.noClient);
      const issueDate = body.issue_date ?? current.issueDate ?? jakartaToday();
      const snapshot: InvoiceSnapshot = {
        issuer: toProfile(profile),
        client: {
          name: project.billingName,
          address: project.billingAddress,
          npwp: project.billingNpwp,
          email: project.billingEmail,
        },
        project: { code: project.code, name: project.name },
        org: { slug: caller.orgSlug, name: caller.orgName },
        letterhead: (await deps.letterheadFor?.(caller.orgId)) ?? null,
      };
      const row = await repo.issueInvoice(caller.orgId, id, profile.invoicePrefix, {
        issueDate,
        dueDate: current.dueDate ?? addDays(issueDate, profile.defaultDueDays),
        snapshot,
        pph23Enabled: project.pph23Enabled,
        issuedBy: caller.userId,
      });
      if (!row) throw new AppError(422, INVOICE_MESSAGES.notDraft);
      await activity.record(caller, {
        projectId: row.projectId,
        type: "invoice_issued",
        payload: { number: row.number, total: row.total },
      });
      if (deps.email && row.number && row.dueDate) {
        await deps.email.invoiceIssued(caller, {
          id: row.id,
          projectId: row.projectId,
          number: row.number,
          total: row.total,
          dueDate: row.dueDate,
        });
      }
      return present(caller, row);
    },

    /** Turns PPh 23 on or off on an issued invoice nobody has paid yet. */
    async setPph23(caller: Caller, id: string, enabled: boolean): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      if (!PAYABLE.has(current.status)) throw new AppError(422, INVOICE_MESSAGES.pph23NotIssued);
      if ((await repo.paymentsOf(caller.orgId, id)).length > 0) {
        throw new AppError(422, INVOICE_MESSAGES.pph23Locked);
      }
      const row = await repo.updateInvoice(caller.orgId, id, current.status, {
        pph23Enabled: enabled,
      });
      if (!row) throw new AppError(422, INVOICE_MESSAGES.pph23NotIssued);
      return present(caller, row);
    },

    /** "Buat ulang link": the old pay link stops working at once. */
    async rotatePayLink(caller: Caller, id: string): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      const row = await repo.bumpPayLinkVersion(caller.orgId, id);
      return present(caller, row ?? current);
    },

    async void(caller: Caller, id: string): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      if (current.status === "void") throw new AppError(422, INVOICE_MESSAGES.alreadyVoid);
      if ((await repo.paymentsOf(caller.orgId, id)).length > 0) {
        throw new AppError(422, INVOICE_MESSAGES.hasPayments);
      }
      const row = await repo.setInvoiceStatus(caller.orgId, id, {
        status: "void",
        voidedAt: new Date(),
      });
      if (current.termId) await repo.setTermStatus(caller.orgId, current.termId, "scheduled");
      if (current.status !== "draft") {
        await activity.record(caller, {
          projectId: current.projectId,
          type: "invoice_voided",
          payload: { number: current.number },
        });
      }
      return present(caller, row ?? current);
    },

    async addPayment(caller: Caller, id: string, body: PaymentBody): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      if (!PAYABLE.has(current.status)) throw new AppError(422, INVOICE_MESSAGES.notPayable);
      await repo.insertPayment(caller.orgId, id, {
        paidOn: body.paid_on,
        amountReceived: body.amount_received,
        pph23Withheld: body.pph23_withheld,
        reference: body.reference,
        recordedBy: caller.userId,
        recordedByName: caller.userName,
      });
      await activity.record(caller, {
        projectId: current.projectId,
        type: "invoice_payment_recorded",
        isInternal: true,
        payload: { number: current.number, amount: body.amount_received + body.pph23_withheld },
      });
      return settle(caller, current);
    },

    /**
     * After an online payment was recorded: the invoice's status and term, and what it now has
     * settled. Null for an invoice of another org.
     */
    async refreshAfterPayment(
      orgId: string,
      id: string
    ): Promise<{ row: InvoiceRow; settled: number } | null> {
      const row = await repo.findInvoice(orgId, id);
      return row ? refreshStatus(row) : null;
    },

    /**
     * A manual payment is deleted. An online one is kept, marked as deleted with who and why.
     */
    async removePayment(
      caller: Caller,
      id: string,
      paymentId: string,
      reason?: string
    ): Promise<InvoiceDetail> {
      requireBilling(caller);
      const current = await mustFind(caller, id);
      // Already soft-deleted rows are not listed here: they are gone for this purpose.
      const payment = (await repo.paymentsOf(caller.orgId, id)).find((p) => p.id === paymentId);
      if (!payment) throw new AppError(404, INVOICE_MESSAGES.notFound);
      let removed: boolean;
      if (payment.source === "manual") {
        removed = await repo.deletePayment(caller.orgId, id, paymentId);
      } else {
        if (!reason) throw new AppError(422, INVOICE_MESSAGES.reasonRequired);
        removed = await repo.softDeletePayment(caller.orgId, id, paymentId, {
          deletedBy: caller.userId,
          deleteReason: reason,
        });
      }
      if (!removed) throw new AppError(404, INVOICE_MESSAGES.notFound);
      return settle(caller, current);
    },
  };
}

export type InvoicesService = ReturnType<typeof createInvoicesService>;
