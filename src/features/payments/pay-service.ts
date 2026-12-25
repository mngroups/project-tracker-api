import { randomInt } from "node:crypto";
import { AppError } from "@mono/server-kit";
import { type Caller, systemCaller } from "../../auth-context.js";
import type { InvoiceRow } from "../../db/schema/index.js";
import { createMidtransClient, MidtransError } from "../../integrations/midtrans/client.js";
import type { InvoicesService } from "../billing/invoices.js";
import { amountDue } from "../billing/money.js";
import type { BillingRepository } from "../billing/repository.js";
import type { InvoiceDetail } from "../billing/schema.js";
import type { DocumentsService } from "../documents/service.js";
import { type GatewayService, webhookUrlOf } from "./gateway-service.js";
import { payTokenOf, payUrlOf, tokenHash } from "./pay-token.js";
import type { PaymentsRepository } from "./repository.js";
import type { CheckoutView, PayView } from "./schema.js";
import { midtransStatusSchema, type Settlement } from "./settlement.js";

export const PAY_MESSAGES = {
  linkNotFound: "Link tidak ditemukan",
  nothingDue: "Tidak ada tagihan yang perlu dibayar",
  unreachable: "Pembayaran online sedang bermasalah, coba lagi nanti",
} as const;

/** Matches the expiry the Snap transaction is created with. */
const ATTEMPT_MS = 24 * 3_600_000;
const PAYABLE = new Set(["issued", "partially_paid"]);

export type PayLinksOptions = { secret: string; appUrl: string };

/** Hands out pay links. */
export function createPayLinks(repo: PaymentsRepository, opts: PayLinksOptions) {
  /** The invoice's current token, storing its hash when missing or stale. */
  async function ensurePayToken(
    orgId: string,
    invoice: Pick<InvoiceRow, "id" | "payLinkVersion" | "payTokenHash">
  ): Promise<string> {
    const token = payTokenOf(invoice.id, invoice.payLinkVersion, opts.secret);
    const hash = tokenHash(token);
    if (invoice.payTokenHash !== hash) {
      await repo.setPayTokenHash(orgId, invoice.id, invoice.payLinkVersion, hash);
    }
    return token;
  }

  /** Null when there is nothing to pay online. A sandbox gateway's links are for the team only. */
  async function linkFor(row: InvoiceRow, due: number, team: boolean): Promise<string | null> {
    if (!PAYABLE.has(row.status) || due <= 0) return null;
    const gateway = await repo.gatewayOf(row.orgId);
    if (!gateway || gateway.disconnectedAt) return null;
    if (!team && gateway.mode !== "production") return null;
    return payUrlOf(opts.appUrl, await ensurePayToken(row.orgId, row));
  }

  return {
    ensurePayToken,

    /** The link this caller may be shown. */
    urlFor: (caller: Caller, row: InvoiceRow, due: number) =>
      linkFor(row, due, caller.canManageBilling),

    /** The link that may go to the client, e.g. in an email. */
    urlForClient: (row: InvoiceRow, due: number) => linkFor(row, due, false),
  };
}
export type PayLinks = ReturnType<typeof createPayLinks>;

export type PayDeps = {
  repo: PaymentsRepository;
  billing: Pick<BillingRepository, "getProfile">;
  invoices: Pick<InvoicesService, "get">;
  documents: Pick<DocumentsService, "renderIssuedInvoicePdf">;
  gateways: Pick<GatewayService, "openGateway">;
  /** Unset when online payments are not configured. */
  config?: { publicApiUrl: string; appUrl: string };
  /** Where org logos are served from (central auth). */
  authIssuer: string;
  /** Applies what Midtrans says about a pending attempt (missed or late webhooks). */
  settlement?: Pick<Settlement, "applyNotification">;
  fetch?: typeof fetch;
  log?: { error(obj: object, msg: string): void };
};

const orderIdOf = (number: string) =>
  // Midtrans takes 50 characters: "PT-" + 40 of the number + "-" + 6.
  `PT-${number.replaceAll("/", "").slice(0, 40)}-${randomInt(36 ** 6)
    .toString(36)
    .padStart(6, "0")}`;

/**
 * The client's side of a pay link: no login, the token is the credential. The invoice and its
 * org come ONLY from the token's hash, and nothing returned reaches beyond that invoice.
 */
export function createPayService(d: PayDeps) {
  async function resolve(token: string) {
    const row = await d.repo.invoiceByPayTokenHash(tokenHash(token));
    if (!row) throw new AppError(404, PAY_MESSAGES.linkNotFound);
    // Also 404s an invoice the org no longer shows (archived project).
    const invoice = await d.invoices.get(systemCaller(row.orgId), row.id);
    const due = amountDue(
      { total: invoice.total, subtotal: invoice.subtotal, pph23Enabled: invoice.pph23_enabled },
      invoice.payments
        .filter((p) => !p.deleted)
        .map((p) => ({ amountReceived: p.amount_received, pph23Withheld: p.pph23_withheld }))
    );
    const gateway = await d.repo.gatewayOf(row.orgId);
    return { orgId: row.orgId, invoice, due, gateway, state: stateOf(invoice, due, gateway) };
  }

  function stateOf(
    invoice: InvoiceDetail,
    due: { amountDue: number },
    gateway: { disconnectedAt: Date | null } | null
  ): PayView["state"] {
    if (invoice.status === "void") return "void";
    // Nothing left for the client to transfer, even if a PPh 23 slip is still to be recorded.
    if (invoice.status === "paid" || due.amountDue <= 0) return "paid";
    if (!d.config || !gateway || gateway.disconnectedAt) return "unavailable";
    return "payable";
  }

  /**
   * Asks Midtrans about the invoice's open attempts and applies the answers, within the request
   * (no background job). True when something changed. Never throws: the page must still render.
   */
  async function reconcile(
    orgId: string,
    invoiceId: string,
    gateway: Awaited<ReturnType<typeof resolve>>["gateway"]
  ): Promise<boolean> {
    if (!d.settlement || !d.config || !gateway || gateway.disconnectedAt) return false;
    const settlement = d.settlement;
    const attempts = await d.repo.openAttemptsOf(orgId, invoiceId);
    if (attempts.length === 0) return false;
    let keys: ReturnType<GatewayService["openGateway"]>;
    try {
      keys = d.gateways.openGateway(gateway);
    } catch (error) {
      d.log?.error({ orgId, err: (error as Error).name }, "payment reconcile failed");
      return false;
    }
    const midtrans = createMidtransClient({ serverKey: keys.serverKey, fetch: d.fetch });
    let changed = false;
    for (const attempt of attempts) {
      // Made with keys of the other mode: these keys cannot ask about it.
      if (attempt.mode !== keys.mode) continue;
      try {
        const answer = midtransStatusSchema.safeParse(await midtrans.status(attempt.orderId));
        // Only the order we asked about: a mismatched answer is not applied to anything.
        if (!answer.success || answer.data.order_id !== attempt.orderId) continue;
        const result = await settlement.applyNotification(orgId, answer.data);
        changed ||= result === "recorded" || result === "updated";
      } catch (error) {
        // 404: nobody has opened the Snap page yet.
        if (error instanceof MidtransError && error.status === 404) continue;
        d.log?.error(
          { orderId: attempt.orderId, err: (error as Error).name },
          "payment reconcile failed"
        );
      }
    }
    return changed;
  }

  return {
    async view(token: string): Promise<PayView> {
      let resolved = await resolve(token);
      if (resolved.state === "payable") {
        const changed = await reconcile(resolved.orgId, resolved.invoice.id, resolved.gateway);
        if (changed) resolved = await resolve(token);
      }
      const { orgId, invoice, due, gateway, state } = resolved;
      const snapshot = invoice.snapshot;
      if (!snapshot) throw new AppError(404, PAY_MESSAGES.linkNotFound);
      // Today's account, not the one printed at issue: it is where money should go now.
      const profile = await d.billing.getProfile(orgId);
      // Only a live gateway can take a payment, test or not.
      const sandbox = !!gateway && !gateway.disconnectedAt && gateway.mode === "sandbox";
      return {
        state,
        org_name: snapshot.org.name || snapshot.issuer.issuer_name,
        logo_url: snapshot.org.slug
          ? new URL(`/branding/orgs/${encodeURIComponent(snapshot.org.slug)}/logo`, d.authIssuer)
              .href
          : null,
        invoice_number: invoice.number as string,
        project_name: snapshot.project.name,
        issue_date: invoice.issue_date as string,
        due_date: invoice.due_date as string,
        total: invoice.total,
        settled: invoice.settled,
        pph23: {
          enabled: invoice.pph23_enabled,
          // What is still to be withheld, so total - settled - amount = amount_due.
          amount: due.pph23Remaining,
          base: invoice.subtotal,
        },
        amount_due: due.amountDue,
        bank: profile
          ? {
              name: profile.bankName,
              account: profile.bankAccount,
              holder: profile.bankHolder,
            }
          : null,
        sandbox,
        popup: state === "payable" && gateway ? { client_key: gateway.clientKey, sandbox } : null,
        waiting: state === "payable" && (await d.repo.hasPendingAttempt(orgId, invoice.id)),
      };
    },

    /** A Snap transaction for what is due now, reusing one the client can still pay. */
    async checkout(token: string): Promise<CheckoutView> {
      const { orgId, invoice, due, gateway, state } = await resolve(token);
      if (state !== "payable" || !gateway || !d.config) {
        throw new AppError(409, PAY_MESSAGES.nothingDue);
      }
      const keys = d.gateways.openGateway(gateway);
      const amounts = { grossAmount: due.amountDue, pph23Portion: due.pph23Remaining };
      const popup = { client_key: keys.clientKey, sandbox: keys.mode === "sandbox" };
      const open = await d.repo.reusableAttempt(orgId, invoice.id, {
        ...amounts,
        mode: keys.mode,
      });
      if (open) return { token: open.snapToken, redirect_url: open.redirectUrl, ...popup };

      const orderId = orderIdOf(invoice.number as string);
      // Whole seconds, as Midtrans takes it: its expiry and ours are then the same instant.
      const startTime = new Date(Math.floor(Date.now() / 1000) * 1000);
      const expiresAt = new Date(startTime.getTime() + ATTEMPT_MS);
      const client = invoice.snapshot?.client;
      const midtrans = createMidtransClient({ serverKey: keys.serverKey, fetch: d.fetch });
      const snap = await midtrans
        .createSnap({
          orderId,
          grossAmount: amounts.grossAmount,
          notificationUrl: webhookUrlOf(d.config.publicApiUrl, gateway.publicId),
          ...(client && { customer: { name: client.name, email: client.email } }),
          itemName: `Invoice ${invoice.number}`,
          startTime,
          finishUrl: payUrlOf(d.config.appUrl, token),
        })
        .catch((error: unknown) => {
          if (!(error instanceof MidtransError)) throw error;
          d.log?.error({ orderId, status: error.status }, "Midtrans checkout failed");
          throw new AppError(502, PAY_MESSAGES.unreachable);
        });
      await d.repo.insertAttempt(orgId, {
        invoiceId: invoice.id,
        orderId,
        ...amounts,
        snapToken: snap.token,
        redirectUrl: snap.redirectUrl,
        mode: keys.mode,
        expiresAt,
      });
      return { token: snap.token, redirect_url: snap.redirectUrl, ...popup };
    },

    async pdf(token: string): Promise<{ filename: string; pdf: Buffer }> {
      const { orgId, invoice } = await resolve(token);
      const file = await d.documents.renderIssuedInvoicePdf(orgId, invoice.id);
      if (!file) throw new AppError(404, PAY_MESSAGES.linkNotFound);
      return file;
    },
  };
}

export type PayService = ReturnType<typeof createPayService>;
