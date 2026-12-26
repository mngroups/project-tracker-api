/**
 * The calls this app makes to one org's Midtrans account. The Server Key authenticates them
 * (Basic, key + ":") and its `SB-` prefix picks the sandbox hosts. Errors never carry the key or
 * Midtrans' body, so callers may log them.
 */
const TIMEOUT_MS = 8000;
const PAYMENT_HOURS = 24;
/** Midtrans takes an item name of 50 characters at most. */
const ITEM_NAME_MAX = 50;

export class MidtransError extends Error {
  /** `status` is Midtrans' status code; undefined when no readable answer arrived. */
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "MidtransError";
  }
}

export type MidtransNotification = {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key?: string;
  transaction_status: string;
  fraud_status?: string;
  payment_type?: string;
  transaction_id?: string;
  settlement_time?: string;
  transaction_time?: string;
};

export type SnapInput = {
  orderId: string;
  grossAmount: number;
  notificationUrl: string;
  customer?: { name: string; email?: string | null };
  itemName: string;
  /** When the payment window opens; our attempt's expiry is counted from the same instant. */
  startTime: Date;
  /** Where Midtrans' own page sends the client afterwards. */
  finishUrl: string;
};

/** Midtrans' time format, in WIB (a fixed +07:00), whatever this machine's zone is. */
const wibTime = (at: Date) =>
  `${new Date(at.getTime() + 7 * 3_600_000).toISOString().slice(0, 19).replace("T", " ")} +0700`;

export function modeOfKey(key: string): "sandbox" | "production" {
  return key.startsWith("SB-") ? "sandbox" : "production";
}

export function createMidtransClient(opts: { serverKey: string; fetch?: typeof fetch }) {
  const doFetch = opts.fetch ?? fetch;
  const sandbox = modeOfKey(opts.serverKey) === "sandbox" ? ".sandbox" : "";
  const snapUrl = `https://app${sandbox}.midtrans.com/snap/v1/transactions`;
  const orderUrl = (orderId: string, action: "status" | "cancel") =>
    `https://api${sandbox}.midtrans.com/v2/${encodeURIComponent(orderId)}/${action}`;

  /**
   * `code` is the body's `status_code` when the HTTP status says OK: the Core API reports some
   * failures only there.
   */
  async function call(
    method: "GET" | "POST",
    url: string,
    extra: { headers?: Record<string, string>; body?: unknown } = {}
  ): Promise<{ code: number; json: Record<string, unknown> }> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          authorization: `Basic ${Buffer.from(`${opts.serverKey}:`).toString("base64")}`,
          ...extra.headers,
        },
        body: extra.body === undefined ? undefined : JSON.stringify(extra.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new MidtransError("Midtrans tidak dapat dihubungi");
    }
    const json = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const code = res.ok ? Number(json.status_code ?? res.status) : res.status;
    return { code, json };
  }

  const failed = (code: number) => new MidtransError(`Midtrans error ${code}`, code);
  const isOk = (code: number) => code >= 200 && code < 300;

  return {
    async createSnap(input: SnapInput): Promise<{ token: string; redirectUrl: string }> {
      const { customer } = input;
      const { code, json } = await call("POST", snapUrl, {
        headers: { "X-Override-Notification": input.notificationUrl },
        body: {
          transaction_details: { order_id: input.orderId, gross_amount: input.grossAmount },
          item_details: [
            {
              id: "invoice",
              price: input.grossAmount,
              quantity: 1,
              name: input.itemName.slice(0, ITEM_NAME_MAX),
            },
          ],
          ...(customer && {
            customer_details: {
              first_name: customer.name,
              ...(customer.email && { email: customer.email }),
            },
          }),
          // Without start_time Midtrans may count from when a payment method is picked.
          expiry: {
            start_time: wibTime(input.startTime),
            unit: "hour",
            duration: PAYMENT_HOURS,
          },
          callbacks: { finish: input.finishUrl },
        },
      });
      const { token, redirect_url: redirectUrl } = json;
      if (!isOk(code) || typeof token !== "string" || typeof redirectUrl !== "string") {
        throw failed(code);
      }
      return { token, redirectUrl };
    },

    /**
     * A transaction's own `status_code` is not always 2xx (expired is 407), so any answer that
     * names a transaction is one. Throws with status 404 when nobody has opened the order yet.
     */
    async status(orderId: string): Promise<MidtransNotification> {
      const { code, json } = await call("GET", orderUrl(orderId, "status"));
      if (typeof json.transaction_status !== "string") throw failed(code);
      return json as MidtransNotification;
    },

    /** 404 means there is no transaction to cancel. */
    async cancel(orderId: string): Promise<void> {
      const { code } = await call("POST", orderUrl(orderId, "cancel"));
      if (code !== 404 && !isOk(code)) throw failed(code);
    },
  };
}
