import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { AttachmentsRepository } from "../attachments/repository.js";
import { INVOICE_MESSAGES, type InvoicesService } from "./invoices.js";
import type { BillingRepository } from "./repository.js";
import type { InvoiceDetail, InvoiceSnapshot, SlipBody, SlipList, SlipsQuery } from "./schema.js";
import { requireBilling } from "./service.js";

export const SLIP_MESSAGES = {
  noPph23: "Pembayaran ini tidak memotong PPh 23",
  wrongAttachment: "Lampiran harus berasal dari proyek invoice ini",
} as const;

const PAGE_SIZE = 50;

/** The first day of the month after `month` (`YYYY-MM`). */
function nextMonthStart(month: string): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

/** Bukti potong: the withholding slips the client owes for the PPh 23 they kept. */
export function createSlipsService(
  repo: BillingRepository,
  attachments: Pick<AttachmentsRepository, "findInProject">,
  invoices: Pick<InvoicesService, "getIncludingArchived">
) {
  /** A live payment of an invoice the caller may see, archived projects included. */
  async function mustFind(caller: Caller, invoiceId: string, paymentId: string) {
    requireBilling(caller);
    const invoice = await invoices.getIncludingArchived(caller, invoiceId);
    const payment = (await repo.paymentsOf(caller.orgId, invoiceId)).find(
      (p) => p.id === paymentId
    );
    if (!payment) throw new AppError(404, INVOICE_MESSAGES.notFound);
    return { invoice, payment };
  }

  return {
    async markReceived(
      caller: Caller,
      invoiceId: string,
      paymentId: string,
      body: SlipBody
    ): Promise<InvoiceDetail> {
      const { invoice, payment } = await mustFind(caller, invoiceId, paymentId);
      if (payment.pph23Withheld === 0) throw new AppError(422, SLIP_MESSAGES.noPph23);
      const file = body.attachment_id;
      if (file && !(await attachments.findInProject(caller.orgId, invoice.project_id, file))) {
        throw new AppError(422, SLIP_MESSAGES.wrongAttachment);
      }
      await repo.setPaymentSlip(caller.orgId, invoiceId, paymentId, {
        pph23SlipReceivedAt: payment.pph23SlipReceivedAt ?? new Date(),
        pph23SlipMarkedBy: caller.userId,
        // Marking again without a file keeps the one already there.
        pph23SlipAttachmentId: file ?? payment.pph23SlipAttachmentId,
      });
      return invoices.getIncludingArchived(caller, invoiceId);
    },

    async unmark(caller: Caller, invoiceId: string, paymentId: string): Promise<InvoiceDetail> {
      await mustFind(caller, invoiceId, paymentId);
      await repo.setPaymentSlip(caller.orgId, invoiceId, paymentId, {
        pph23SlipReceivedAt: null,
        pph23SlipMarkedBy: null,
        pph23SlipAttachmentId: null,
      });
      return invoices.getIncludingArchived(caller, invoiceId);
    },

    async list(caller: Caller, query: SlipsQuery): Promise<SlipList> {
      requireBilling(caller);
      const { rows, total } = await repo.listSlips(caller, {
        missingOnly: query.status === "missing",
        from: query.from && `${query.from}-01`,
        before: query.to && nextMonthStart(query.to),
        offset: (query.page - 1) * PAGE_SIZE,
        limit: PAGE_SIZE,
      });
      return {
        items: rows.map(({ payment, invoice, projectName, projectArchivedAt, billingName }) => ({
          payment_id: payment.id,
          invoice_id: invoice.id,
          invoice_number: invoice.number,
          project_id: invoice.projectId,
          project_name: projectName,
          project_archived: projectArchivedAt !== null,
          client_name:
            (invoice.snapshot as InvoiceSnapshot | null)?.client.name ?? billingName ?? "",
          pph23_withheld: payment.pph23Withheld,
          paid_on: payment.paidOn,
          source: payment.source,
          received: payment.pph23SlipReceivedAt !== null,
          attachment_id: payment.pph23SlipAttachmentId,
        })),
        total,
        page: query.page,
      };
    },
  };
}

export type SlipsService = ReturnType<typeof createSlipsService>;
