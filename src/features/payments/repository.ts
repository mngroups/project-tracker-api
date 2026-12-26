import { and, desc, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type AttemptStatus,
  type GatewayMode,
  type InvoiceRow,
  invoicePaymentAttempts,
  invoicePayments,
  invoices,
  orgPaymentGateways,
  type PaymentAttemptRow,
  type PaymentGatewayRow,
} from "../../db/schema/index.js";

/** `publicId` is left out: once set it never changes (it is in the webhook URL). */
export type GatewayValues = Omit<
  typeof orgPaymentGateways.$inferInsert,
  "id" | "orgId" | "publicId" | "updatedAt"
>;

export type NewOnlinePayment = Omit<
  typeof invoicePayments.$inferInsert,
  "id" | "orgId" | "createdAt" | "attemptId" | "source"
> & { attemptId: string };

export type NewAttempt = Omit<
  typeof invoicePaymentAttempts.$inferInsert,
  "id" | "orgId" | "createdAt" | "updatedAt"
>;

/**
 * Queries only. Every query filters by `org_id`, except the two that resolve the org for a
 * public caller: by the gateway's `public_id` and by a pay token's hash.
 */
export function createPaymentsRepository(db: Db) {
  /** Attempts of one invoice that a client could still pay. */
  const openAttempts = (orgId: string, invoiceId: string) =>
    and(
      eq(invoicePaymentAttempts.orgId, orgId),
      eq(invoicePaymentAttempts.invoiceId, invoiceId),
      eq(invoicePaymentAttempts.status, "pending"),
      gt(invoicePaymentAttempts.expiresAt, new Date())
    );

  return {
    /** For the public pay page, which learns the org from here. */
    async invoiceByPayTokenHash(hash: string): Promise<InvoiceRow | null> {
      const [row] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.payTokenHash, hash))
        .limit(1);
      return row ?? null;
    },

    /** Only while the version is unchanged, so a concurrent rotate is never undone. */
    async setPayTokenHash(
      orgId: string,
      invoiceId: string,
      version: number,
      hash: string
    ): Promise<void> {
      await db
        .update(invoices)
        .set({ payTokenHash: hash })
        .where(
          and(
            eq(invoices.orgId, orgId),
            eq(invoices.id, invoiceId),
            eq(invoices.payLinkVersion, version)
          )
        );
    },

    async hasPendingAttempt(orgId: string, invoiceId: string): Promise<boolean> {
      const rows = await db
        .select({ id: invoicePaymentAttempts.id })
        .from(invoicePaymentAttempts)
        .where(openAttempts(orgId, invoiceId))
        .limit(1);
      return rows.length > 0;
    },

    /** An open attempt for exactly these amounts, made with keys of the same mode. */
    async reusableAttempt(
      orgId: string,
      invoiceId: string,
      match: { grossAmount: number; pph23Portion: number; mode: GatewayMode }
    ): Promise<PaymentAttemptRow | null> {
      const [row] = await db
        .select()
        .from(invoicePaymentAttempts)
        .where(
          and(
            openAttempts(orgId, invoiceId),
            eq(invoicePaymentAttempts.grossAmount, match.grossAmount),
            eq(invoicePaymentAttempts.pph23Portion, match.pph23Portion),
            eq(invoicePaymentAttempts.mode, match.mode)
          )
        )
        .orderBy(desc(invoicePaymentAttempts.createdAt))
        .limit(1);
      return row ?? null;
    },

    /** Every attempt of one invoice a client could still pay (concurrent checkouts make several). */
    openAttemptsOf(orgId: string, invoiceId: string): Promise<PaymentAttemptRow[]> {
      return db
        .select()
        .from(invoicePaymentAttempts)
        .where(openAttempts(orgId, invoiceId))
        .orderBy(invoicePaymentAttempts.createdAt);
    },

    async attemptByOrderId(orgId: string, orderId: string): Promise<PaymentAttemptRow | null> {
      const [row] = await db
        .select()
        .from(invoicePaymentAttempts)
        .where(
          and(eq(invoicePaymentAttempts.orgId, orgId), eq(invoicePaymentAttempts.orderId, orderId))
        )
        .limit(1);
      return row ?? null;
    },

    /**
     * Moves an attempt on only while its status is one of `from`. False when it had already
     * moved (a concurrent or earlier notification won), so callers act at most once.
     */
    async moveAttempt(
      orgId: string,
      id: string,
      from: readonly AttemptStatus[],
      values: { status: AttemptStatus; paymentId?: string }
    ): Promise<boolean> {
      const rows = await db
        .update(invoicePaymentAttempts)
        .set(values)
        .where(
          and(
            eq(invoicePaymentAttempts.orgId, orgId),
            eq(invoicePaymentAttempts.id, id),
            inArray(invoicePaymentAttempts.status, [...from])
          )
        )
        .returning({ id: invoicePaymentAttempts.id });
      return rows.length > 0;
    },

    /**
     * The payment an attempt produced. Null when that attempt is already recorded: the partial
     * unique index on `attempt_id` refuses a second row however the calls interleave.
     */
    async insertOnlinePayment(orgId: string, values: NewOnlinePayment): Promise<string | null> {
      const [row] = await db
        .insert(invoicePayments)
        .values({ ...values, orgId, source: "midtrans" })
        .onConflictDoNothing()
        .returning({ id: invoicePayments.id });
      return row?.id ?? null;
    },

    async insertAttempt(orgId: string, values: NewAttempt): Promise<void> {
      await db.insert(invoicePaymentAttempts).values({ ...values, orgId });
    },

    /** The org's row even when disconnected: callers check `disconnectedAt`. */
    async gatewayOf(orgId: string): Promise<PaymentGatewayRow | null> {
      const [row] = await db
        .select()
        .from(orgPaymentGateways)
        .where(eq(orgPaymentGateways.orgId, orgId));
      return row ?? null;
    },

    /** For the webhook, which learns the org from here. Includes disconnected gateways. */
    async gatewayByPublicId(publicId: string): Promise<PaymentGatewayRow | null> {
      const [row] = await db
        .select()
        .from(orgPaymentGateways)
        .where(eq(orgPaymentGateways.publicId, publicId));
      return row ?? null;
    },

    /** Inserts the org's gateway, or updates it keeping its `public_id`. */
    async saveGateway(
      orgId: string,
      publicId: string,
      values: GatewayValues
    ): Promise<PaymentGatewayRow> {
      const [row] = await db
        .insert(orgPaymentGateways)
        .values({ ...values, orgId, publicId })
        .onConflictDoUpdate({
          target: orgPaymentGateways.orgId,
          set: { ...values, updatedAt: new Date() },
        })
        .returning();
      return row as PaymentGatewayRow;
    },

    async markDisconnected(orgId: string, at: Date): Promise<void> {
      await db
        .update(orgPaymentGateways)
        .set({ disconnectedAt: at })
        .where(eq(orgPaymentGateways.orgId, orgId));
    },

    /** Attempts a client could still pay. */
    async pendingAttempts(orgId: string, now = new Date()): Promise<PaymentAttemptRow[]> {
      return db
        .select()
        .from(invoicePaymentAttempts)
        .where(
          and(
            eq(invoicePaymentAttempts.orgId, orgId),
            eq(invoicePaymentAttempts.status, "pending"),
            gt(invoicePaymentAttempts.expiresAt, now)
          )
        );
    },

    /** Only while still pending, so a settlement that arrived meanwhile is not overwritten. */
    async failAttempt(orgId: string, id: string): Promise<void> {
      await db
        .update(invoicePaymentAttempts)
        .set({ status: "failed" })
        .where(
          and(
            eq(invoicePaymentAttempts.orgId, orgId),
            eq(invoicePaymentAttempts.id, id),
            eq(invoicePaymentAttempts.status, "pending")
          )
        );
    },
  };
}
export type PaymentsRepository = ReturnType<typeof createPaymentsRepository>;
