import { AppError } from "@mono/server-kit";
import { z } from "zod";
import type { AttemptStatus, PaymentAttemptRow } from "../../db/schema/index.js";
import type { MidtransNotification } from "../../integrations/midtrans/client.js";
import { verifySignature } from "../../integrations/midtrans/signature.js";
import type { InvoicesService } from "../billing/invoices.js";
import { jakartaToday } from "../billing/invoices.js";
import type { OnlinePaymentNotice } from "../email/staff-notifier.js";
import type { GatewayService } from "./gateway-service.js";
import type { PaymentsRepository } from "./repository.js";

export const SETTLEMENT_MESSAGES = {
  notFound: "Tidak ditemukan",
  malformed: "Notifikasi tidak valid",
  badSignature: "Tanda tangan tidak valid",
} as const;

export const NOTIFICATION_RESULTS = ["recorded", "duplicate", "ignored", "updated"] as const;
export type NotificationResult = (typeof NOTIFICATION_RESULTS)[number];

/** The fields this app reads from a Midtrans notification or status answer. */
export const midtransStatusSchema = z.object({
  order_id: z.string().min(1),
  status_code: z.string(),
  gross_amount: z.string(),
  transaction_status: z.string(),
  fraud_status: z.string().optional(),
  payment_type: z.string().optional(),
  transaction_id: z.string().optional(),
  settlement_time: z.string().optional(),
  transaction_time: z.string().optional(),
});
/** A notification must carry its signature, checked before anything else is read. */
export const midtransNotificationSchema = midtransStatusSchema.extend({
  signature_key: z.string(),
});

/** Already counted: a later settlement for these is a retry. */
const FINAL: readonly AttemptStatus[] = ["settled", "refunded"];
/** A settlement still counts after a cancel or expiry: the money may arrive anyway. */
const UNSETTLED: readonly AttemptStatus[] = ["pending", "expired", "failed"];
const FAILED_STATUSES = new Set(["cancel", "deny", "failure"]);
const REFUND_STATUSES = new Set(["refund", "partial_refund", "chargeback", "partial_chargeback"]);
const REFERENCE_MAX = 200;

/** What the recording runs on, inside one transaction. */
export type SettlementTx = {
  repo: PaymentsRepository;
  invoices: Pick<InvoicesService, "refreshAfterPayment">;
  /** Queues the billing staff email; it goes out after commit. */
  notify: (notice: OnlinePaymentNotice) => Promise<void>;
};

export type SettlementDeps = {
  repo: PaymentsRepository;
  gateways: Pick<GatewayService, "openGateway">;
  /** Runs `fn` in one DB transaction, then sends the emails it queued. */
  atomic: <T>(fn: (tx: SettlementTx) => Promise<T>) => Promise<T>;
  log: { warn(obj: object, msg: string): void };
};

/** `2026-12-26 03:00:00` (Midtrans reports WIB) → `2026-12-26`. */
function paidOnOf(n: MidtransNotification): string {
  for (const time of [n.settlement_time, n.transaction_time]) {
    const day = time?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
    if (day) return day;
  }
  return jakartaToday();
}

const isPaid = (n: MidtransNotification) =>
  n.transaction_status === "settlement" ||
  (n.transaction_status === "capture" && n.fraud_status === "accept");

/**
 * Turns verified Midtrans news into invoice payments: each attempt is recorded at most once,
 * money that arrives late (cancelled attempt, paid or void invoice) is still recorded, and a
 * sandbox payment never touches an invoice.
 */
export function createSettlement(d: SettlementDeps) {
  async function record(
    orgId: string,
    attempt: PaymentAttemptRow,
    n: MidtransNotification
  ): Promise<NotificationResult> {
    const paidOn = paidOnOf(n);
    const paymentType = n.payment_type ?? "";
    const base = {
      orgId,
      invoiceId: attempt.invoiceId,
      orderId: attempt.orderId,
      amount: attempt.grossAmount,
      paymentType,
      transactionStatus: n.transaction_status,
      paidOn,
    };
    return d.atomic(async (tx) => {
      // The guarded move is the first write: a concurrent retry waits on this row, then finds
      // it settled and stops here.
      if (!(await tx.repo.moveAttempt(orgId, attempt.id, UNSETTLED, { status: "settled" }))) {
        return "duplicate";
      }
      if (attempt.mode === "sandbox") {
        await tx.notify({ ...base, kind: "online_payment_received", variant: "sandbox" });
        return "recorded";
      }
      const paymentId = await tx.repo.insertOnlinePayment(orgId, {
        invoiceId: attempt.invoiceId,
        attemptId: attempt.id,
        paidOn,
        amountReceived: attempt.grossAmount,
        pph23Withheld: attempt.pph23Portion,
        reference: `Midtrans ${paymentType} ${n.transaction_id ?? ""}`
          .trim()
          .slice(0, REFERENCE_MAX),
        recordedBy: "midtrans",
        recordedByName: "Midtrans",
      });
      if (!paymentId) return "duplicate";
      await tx.repo.moveAttempt(orgId, attempt.id, ["settled"], { status: "settled", paymentId });
      const after = await tx.invoices.refreshAfterPayment(orgId, attempt.invoiceId);
      if (after?.row.status === "void") {
        await tx.notify({ ...base, kind: "online_payment_alert", variant: "void" });
      } else if (after && after.settled > after.row.total) {
        await tx.notify({ ...base, kind: "online_payment_alert", variant: "overpaid" });
      } else {
        await tx.notify({ ...base, kind: "online_payment_received", variant: "normal" });
      }
      return "recorded";
    });
  }

  /** Changes nothing on the invoice: staff decide, and remove the payment with a reason. */
  async function refund(
    orgId: string,
    attempt: PaymentAttemptRow,
    n: MidtransNotification
  ): Promise<NotificationResult> {
    return d.atomic(async (tx) => {
      const from = ["pending", "expired", "failed", "settled"] as const;
      if (!(await tx.repo.moveAttempt(orgId, attempt.id, from, { status: "refunded" }))) {
        return "duplicate";
      }
      await tx.notify({
        orgId,
        invoiceId: attempt.invoiceId,
        orderId: attempt.orderId,
        amount: attempt.grossAmount,
        paymentType: n.payment_type ?? "",
        transactionStatus: n.transaction_status,
        paidOn: paidOnOf(n),
        kind: "online_payment_alert",
        variant: "refunded",
      });
      return "updated";
    });
  }

  /**
   * Applies a notification (or a status answer) whose authenticity is settled: the webhook
   * checked its signature, or this app asked Midtrans itself.
   */
  async function applyNotification(
    orgId: string,
    n: MidtransNotification
  ): Promise<NotificationResult> {
    const attempt = await d.repo.attemptByOrderId(orgId, n.order_id);
    if (!attempt) {
      // Another app's order on the same merchant account, or a Snap order never stored.
      d.log.warn({ orgId, orderId: n.order_id }, "payment notification for unknown order");
      return "ignored";
    }
    if (Number(n.gross_amount) !== attempt.grossAmount) {
      d.log.warn(
        { orgId, orderId: n.order_id, reason: "gross_amount_mismatch" },
        "payment notification refused"
      );
      return "ignored";
    }
    const status = n.transaction_status;
    if (isPaid(n)) return record(orgId, attempt, n);
    if (REFUND_STATUSES.has(status)) return refund(orgId, attempt, n);
    if (status === "expire" || FAILED_STATUSES.has(status)) {
      const to = status === "expire" ? "expired" : "failed";
      const moved = await d.repo.moveAttempt(orgId, attempt.id, ["pending"], { status: to });
      return moved ? "updated" : "ignored";
    }
    // pending, a capture under review (challenge), authorize: nothing to do yet.
    if (FINAL.includes(attempt.status)) return "duplicate";
    return "ignored";
  }

  return {
    applyNotification,

    /**
     * `POST /v1/webhooks/midtrans/:publicId`. The org comes only from the gateway's public id;
     * a disconnected gateway, or one whose keys were replaced, still verifies.
     */
    async receive(publicId: string, body: unknown): Promise<NotificationResult> {
      const parsed = midtransNotificationSchema.safeParse(body);
      // The body is not logged: it is not ours to keep.
      if (!parsed.success) throw new AppError(400, SETTLEMENT_MESSAGES.malformed);
      const n = parsed.data;
      const gateway = await d.repo.gatewayByPublicId(publicId);
      if (!gateway) throw new AppError(404, SETTLEMENT_MESSAGES.notFound);
      const keys = d.gateways.openGateway(gateway);
      const valid =
        verifySignature(n, keys.signatureKey) ||
        (keys.previousSignatureKey !== null && verifySignature(n, keys.previousSignatureKey));
      if (!valid) {
        d.log.warn(
          { publicId, orderId: n.order_id, reason: "bad_signature" },
          "payment webhook refused"
        );
        throw new AppError(401, SETTLEMENT_MESSAGES.badSignature);
      }
      return applyNotification(gateway.orgId, n);
    },
  };
}

export type Settlement = ReturnType<typeof createSettlement>;
