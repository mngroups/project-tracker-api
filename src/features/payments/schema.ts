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
