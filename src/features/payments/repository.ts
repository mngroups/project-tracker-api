import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  invoicePaymentAttempts,
  orgPaymentGateways,
  type PaymentAttemptRow,
  type PaymentGatewayRow,
} from "../../db/schema/index.js";

/** `publicId` is left out: once set it never changes (it is in the webhook URL). */
export type GatewayValues = Omit<
  typeof orgPaymentGateways.$inferInsert,
  "id" | "orgId" | "publicId" | "updatedAt"
>;

/** Queries only. Every query filters by `org_id`, except the lookup by `public_id`. */
export function createPaymentsRepository(db: Db) {
  return {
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
