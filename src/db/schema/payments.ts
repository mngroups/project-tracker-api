import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { invoices } from "./billing.js";

export const GATEWAY_PROVIDERS = ["midtrans"] as const;
export const GATEWAY_MODES = ["sandbox", "production"] as const;
export const ATTEMPT_STATUSES = ["pending", "settled", "expired", "failed", "refunded"] as const;

export type GatewayMode = (typeof GATEWAY_MODES)[number];
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const id = () => uuid("id").primaryKey().defaultRandom();
const orgId = () => uuid("org_id").notNull();
/** Whole rupiah. */
const money = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** An org's own payment gateway account; money goes to its merchant account. */
export const orgPaymentGateways = pgTable(
  "org_payment_gateways",
  {
    id: id(),
    orgId: orgId().unique(),
    provider: text("provider", { enum: GATEWAY_PROVIDERS }).notNull().default("midtrans"),
    /** Opaque id in the webhook URL. */
    publicId: varchar("public_id", { length: 32 }).notNull().unique(),
    /** Sealed with PAYMENT_CREDENTIALS_KEY; never returned by the API. */
    serverKeyEnc: text("server_key_enc").notNull(),
    signatureKeyEnc: text("signature_key_enc").notNull(),
    clientKey: varchar("client_key", { length: 200 }).notNull(),
    mode: text("mode", { enum: GATEWAY_MODES }).notNull(),
    connectedBy: text("connected_by").notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set on disconnect. The row and keys stay so a late notification still verifies. */
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    /** The Signature Key replaced last, honoured until `previousKeyUntil`. */
    previousSignatureKeyEnc: text("previous_signature_key_enc"),
    previousKeyUntil: timestamp("previous_key_until", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "org_payment_gateways_provider_check",
      sql`${t.provider} in (${inList(GATEWAY_PROVIDERS)})`
    ),
    check("org_payment_gateways_mode_check", sql`${t.mode} in (${inList(GATEWAY_MODES)})`),
  ]
);

/** One Snap transaction created for an invoice. */
export const invoicePaymentAttempts = pgTable(
  "invoice_payment_attempts",
  {
    id: id(),
    orgId: orgId(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    orderId: varchar("order_id", { length: 50 }).notNull().unique(),
    grossAmount: money("gross_amount").notNull(),
    /** PPh 23 the client withholds on top of `grossAmount`. */
    pph23Portion: money("pph23_portion").notNull(),
    snapToken: text("snap_token").notNull(),
    redirectUrl: text("redirect_url").notNull(),
    mode: text("mode", { enum: GATEWAY_MODES }).notNull(),
    status: text("status", { enum: ATTEMPT_STATUSES }).notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** The recorded payment, once settled. */
    paymentId: uuid("payment_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("invoice_payment_attempts_invoice_status_idx").on(t.invoiceId, t.status),
    check("invoice_payment_attempts_mode_check", sql`${t.mode} in (${inList(GATEWAY_MODES)})`),
    check(
      "invoice_payment_attempts_status_check",
      sql`${t.status} in (${inList(ATTEMPT_STATUSES)})`
    ),
  ]
);

export type PaymentGatewayRow = typeof orgPaymentGateways.$inferSelect;
export type PaymentAttemptRow = typeof invoicePaymentAttempts.$inferSelect;
