import { randomBytes } from "node:crypto";
import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { GatewayMode, PaymentGatewayRow } from "../../db/schema/index.js";
import {
  createMidtransClient,
  MidtransError,
  modeOfKey,
} from "../../integrations/midtrans/client.js";
import { openCredential, sealCredential } from "./credentials.js";
import type { PaymentsRepository } from "./repository.js";
import type { GatewayBody, GatewayView } from "./schema.js";

export const GATEWAY_MESSAGES = {
  disabled: "Pembayaran online belum diaktifkan",
  modeMismatch: "Client Key harus dari mode yang sama dengan Server Key",
  running: "Masih ada pembayaran yang berjalan, coba lagi nanti",
} as const;

/** A notification signed with a replaced key stays valid this long (a payment lives 24 hours). */
const PREVIOUS_KEY_MS = 25 * 3_600_000;
/** Cancel answers meaning the order can no longer be paid: unknown, or already final. */
const ALREADY_DONE = new Set([404, 412]);

/** Where Midtrans sends this gateway's notifications. */
export const webhookUrlOf = (publicApiUrl: string, publicId: string) =>
  `${publicApiUrl.replace(/\/+$/, "")}/v1/webhooks/midtrans/${publicId}`;

export type OpenGateway = {
  serverKey: string;
  signatureKey: string;
  previousSignatureKey: string | null;
  clientKey: string;
  mode: GatewayMode;
  connected: boolean;
};

export type GatewayServiceOptions = {
  /** Unset when online payments are not configured. */
  config?: { key: Buffer; publicApiUrl: string };
  fetch?: typeof fetch;
  log?: { warn(obj: object, msg: string): void };
};

export function createGatewayService(repo: PaymentsRepository, opts: GatewayServiceOptions) {
  const required = () => {
    if (!opts.config) throw new AppError(503, GATEWAY_MESSAGES.disabled);
    return opts.config;
  };

  function openGateway(row: PaymentGatewayRow, now = new Date()): OpenGateway {
    const { key } = required();
    const previous =
      row.previousKeyUntil && row.previousKeyUntil > now ? row.previousSignatureKeyEnc : null;
    return {
      serverKey: openCredential(row.serverKeyEnc, key),
      signatureKey: openCredential(row.signatureKeyEnc, key),
      previousSignatureKey: previous ? openCredential(previous, key) : null,
      clientKey: row.clientKey,
      mode: row.mode,
      connected: row.disconnectedAt === null,
    };
  }

  function view(row: PaymentGatewayRow | null): GatewayView {
    const live = row && !row.disconnectedAt ? row : null;
    const base = opts.config?.publicApiUrl;
    return {
      connected: live !== null,
      enabled: opts.config !== undefined,
      mode: live?.mode ?? null,
      client_key: live?.clientKey ?? null,
      connected_at: live?.connectedAt.toISOString() ?? null,
      webhook_url: live && base ? webhookUrlOf(base, live.publicId) : null,
    };
  }

  /**
   * Cancels what clients could still pay, with the keys that created it, before those keys go
   * away. Any failure refuses the change, except keys Midtrans no longer accepts (401): they can
   * never cancel, and a late settlement is still verified with the kept Signature Key.
   */
  async function cancelPending(orgId: string, serverKey: string): Promise<void> {
    const midtrans = createMidtransClient({ serverKey, fetch: opts.fetch });
    const results = await Promise.allSettled(
      (await repo.pendingAttempts(orgId)).map(async (attempt) => {
        try {
          await midtrans.cancel(attempt.orderId);
        } catch (err) {
          const status = err instanceof MidtransError ? (err.status ?? 0) : 0;
          if (status === 401) {
            opts.log?.warn(
              { orgId, orderId: attempt.orderId },
              "Midtrans refused the old keys, attempt marked failed without cancelling"
            );
          } else if (!ALREADY_DONE.has(status)) throw err;
        }
        await repo.failAttempt(orgId, attempt.id);
      })
    );
    if (results.some((r) => r.status === "rejected")) {
      throw new AppError(409, GATEWAY_MESSAGES.running);
    }
  }

  return {
    openGateway,

    async get(caller: Caller): Promise<GatewayView> {
      return view(await repo.gatewayOf(caller.orgId));
    },

    /** Connects, replaces the keys, or reconnects. */
    async put(caller: Caller, body: GatewayBody): Promise<GatewayView> {
      const { key } = required();
      const mode = modeOfKey(body.server_key);
      if (modeOfKey(body.client_key) !== mode) {
        throw new AppError(422, GATEWAY_MESSAGES.modeMismatch);
      }
      const row = await repo.gatewayOf(caller.orgId);
      const old = row && openGateway(row);
      if (old?.connected) await cancelPending(caller.orgId, old.serverKey);
      const now = new Date();
      const saved = await repo.saveGateway(caller.orgId, randomBytes(16).toString("hex"), {
        serverKeyEnc: sealCredential(body.server_key, key),
        signatureKeyEnc: sealCredential(body.signature_key, key),
        clientKey: body.client_key,
        mode,
        connectedBy: caller.userId,
        connectedAt: now,
        disconnectedAt: null,
        // Re-saving the same Signature Key must not push out the one still being honoured.
        ...(row &&
          old?.signatureKey !== body.signature_key && {
            previousSignatureKeyEnc: row.signatureKeyEnc,
            previousKeyUntil: new Date(now.getTime() + PREVIOUS_KEY_MS),
          }),
      });
      return view(saved);
    },

    /** Soft: the row and sealed keys stay, so a late notification can still be verified. */
    async disconnect(caller: Caller): Promise<GatewayView> {
      const row = await repo.gatewayOf(caller.orgId);
      if (row && !row.disconnectedAt) {
        await cancelPending(caller.orgId, openGateway(row).serverKey);
        await repo.markDisconnected(caller.orgId, new Date());
      }
      return view(await repo.gatewayOf(caller.orgId));
    },
  };
}
export type GatewayService = ReturnType<typeof createGatewayService>;
