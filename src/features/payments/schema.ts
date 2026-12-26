import { z } from "zod";
import { GATEWAY_MODES } from "../../db/schema/index.js";

const key = (label: string) =>
  z
    .string({ error: `${label} wajib diisi` })
    .trim()
    .min(1, `${label} wajib diisi`)
    .max(200, `${label} maksimal 200 karakter`);

export const gatewayBodySchema = z.object({
  server_key: key("Server Key"),
  signature_key: key("Signature Key"),
  client_key: key("Client Key"),
});
export type GatewayBody = z.output<typeof gatewayBodySchema>;

/** Never carries the Server Key or Signature Key. */
export const gatewaySchema = z.object({
  connected: z.boolean(),
  /** This deployment has online payments configured. */
  enabled: z.boolean(),
  mode: z.enum(GATEWAY_MODES).nullable(),
  client_key: z.string().nullable(),
  connected_at: z.string().nullable(),
  webhook_url: z.string().nullable(),
});
export type GatewayView = z.infer<typeof gatewaySchema>;

export const payTokenParamsSchema = z.object({ token: z.string().min(1).max(200) });

/** All a pay link shows: one invoice, never an internal id. */
export const payViewSchema = z.object({
  state: z.enum(["payable", "paid", "void", "unavailable"]),
  org_name: z.string(),
  logo_url: z.string().nullable(),
  invoice_number: z.string(),
  project_name: z.string(),
  issue_date: z.string(),
  due_date: z.string(),
  total: z.number(),
  /** Received plus withheld PPh 23. */
  settled: z.number(),
  /** `amount` is what is still to be withheld; `base` the subtotal it is 2% of. */
  pph23: z.object({ enabled: z.boolean(), amount: z.number(), base: z.number() }),
  amount_due: z.number(),
  bank: z.object({ name: z.string(), account: z.string(), holder: z.string() }).nullable(),
  sandbox: z.boolean(),
  popup: z.object({ client_key: z.string(), sandbox: z.boolean() }).nullable(),
  /** A transaction is open and not yet confirmed. */
  waiting: z.boolean(),
});
export type PayView = z.infer<typeof payViewSchema>;

/** `token` is Midtrans' Snap token, not the pay link's. */
export const checkoutSchema = z.object({
  token: z.string(),
  redirect_url: z.string(),
  client_key: z.string(),
  sandbox: z.boolean(),
});
export type CheckoutView = z.infer<typeof checkoutSchema>;
