import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createMidtransClient, MidtransError, modeOfKey } from "../client.js";
import { verifySignature } from "../signature.js";

const res = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(response: Response | Error, serverKey = "SB-Mid-server-abc") {
  const f = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const client = createMidtransClient({ serverKey, fetch: f as unknown as typeof fetch });
  const request = () => f.mock.calls[0] as unknown as [string, RequestInit];
  return { client, request };
}

const snapInput = {
  orderId: "PT-INV1-abc123",
  grossAmount: 1_500_000,
  notificationUrl: "https://api.test/v1/webhooks/midtrans/pub1",
  customer: { name: "PT Klien", email: "klien@x.id" },
  itemName: "Invoice INV/1",
  // 01:02:03 on 1 January in Jakarta, still the old year in UTC.
  startTime: new Date("2026-12-31T18:02:03.000Z"),
  finishUrl: "https://app.test/bayar/tok",
};
const created = () => res(201, { token: "tok", redirect_url: "https://pay.test/tok" });

const transaction = {
  status_code: "200",
  order_id: "PT-INV1-abc123",
  gross_amount: "1500000.00",
  transaction_status: "settlement",
};

describe("modeOfKey", () => {
  it("reads the mode from the SB- prefix", () => {
    expect(modeOfKey("SB-Mid-server-x")).toBe("sandbox");
    expect(modeOfKey("Mid-server-x")).toBe("production");
  });
});

describe("createSnap", () => {
  it("createSnap posts to the sandbox host for SB- keys with Basic auth, expiry and X-Override-Notification", async () => {
    const { client, request } = setup(created());
    const out = await client.createSnap(snapInput);
    expect(out).toEqual({ token: "tok", redirectUrl: "https://pay.test/tok" });
    const [url, init] = request();
    expect(url).toBe("https://app.sandbox.midtrans.com/snap/v1/transactions");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Basic ${Buffer.from("SB-Mid-server-abc:").toString("base64")}`,
      "X-Override-Notification": "https://api.test/v1/webhooks/midtrans/pub1",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      transaction_details: { order_id: "PT-INV1-abc123", gross_amount: 1_500_000 },
      item_details: [{ id: "invoice", price: 1_500_000, quantity: 1, name: "Invoice INV/1" }],
      customer_details: { first_name: "PT Klien", email: "klien@x.id" },
      expiry: { start_time: "2027-01-01 01:02:03 +0700", unit: "hour", duration: 24 },
      callbacks: { finish: "https://app.test/bayar/tok" },
    });
  });

  it("createSnap uses app.midtrans.com for production keys", async () => {
    const { client, request } = setup(created(), "Mid-server-abc");
    await client.createSnap(snapInput);
    expect(request()[0]).toBe("https://app.midtrans.com/snap/v1/transactions");
  });

  it("cuts the item name to 50 characters and leaves out missing customer data", async () => {
    const { client, request } = setup(created());
    await client.createSnap({ ...snapInput, customer: undefined, itemName: "x".repeat(60) });
    const body = JSON.parse(request()[1].body as string);
    expect(body.item_details[0].name).toBe("x".repeat(50));
    expect(body).not.toHaveProperty("customer_details");
  });

  it("omits a null email", async () => {
    const { client, request } = setup(created());
    await client.createSnap({ ...snapInput, customer: { name: "A", email: null } });
    expect(JSON.parse(request()[1].body as string).customer_details).toEqual({ first_name: "A" });
  });

  it.each([
    ["a refused request", res(401, { error_messages: ["nope"] })],
    ["a response without a token", res(201, {})],
    ["a non-JSON response", new Response("<html>", { status: 201 })],
    ["a network failure", new Error("boom")],
  ])("throws MidtransError on %s without leaking the key", async (_name, response) => {
    const { client } = setup(response);
    const error = await client.createSnap(snapInput).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MidtransError);
    expect((error as Error).message).not.toContain("SB-Mid-server-abc");
  });
});

describe("status", () => {
  it("status reads /v2/{order}/status", async () => {
    const { client, request } = setup(res(200, transaction));
    await expect(client.status("PT-INV1-abc123")).resolves.toEqual(transaction);
    const [url, init] = request();
    expect(url).toBe("https://api.sandbox.midtrans.com/v2/PT-INV1-abc123/status");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
  });

  it("returns an expired transaction although its status_code is 407", async () => {
    const expired = { ...transaction, status_code: "407", transaction_status: "expire" };
    const { client } = setup(res(200, expired));
    await expect(client.status("o")).resolves.toEqual(expired);
  });

  it("uses the production API host for production keys", async () => {
    const { client, request } = setup(res(200, transaction), "Mid-server-abc");
    await client.status("o");
    expect(request()[0]).toBe("https://api.midtrans.com/v2/o/status");
  });

  it("throws with the body's code when there is no transaction", async () => {
    const { client } = setup(res(200, { status_code: "404", status_message: "not found" }));
    await expect(client.status("o")).rejects.toMatchObject({
      name: "MidtransError",
      status: 404,
    });
  });
});

describe("cancel", () => {
  it("posts to /v2/{order}/cancel", async () => {
    const { client, request } = setup(res(200, { status_code: "200" }));
    await client.cancel("PT-INV1-abc123");
    const [url, init] = request();
    expect(url).toBe("https://api.sandbox.midtrans.com/v2/PT-INV1-abc123/cancel");
    expect(init.method).toBe("POST");
  });

  it.each([
    ["HTTP 404", res(404, {})],
    ["body status_code 404", res(200, { status_code: "404" })],
  ])("cancel treats 404 as done (%s)", async (_name, response) => {
    await expect(setup(response).client.cancel("o")).resolves.toBeUndefined();
  });

  it.each([
    ["HTTP 500", res(500, {}), 500],
    ["body status_code 412", res(200, { status_code: "412" }), 412],
  ])("throws MidtransError on %s", async (_name, response, status) => {
    const error = await setup(response)
      .client.cancel("o")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MidtransError);
    expect(error).toMatchObject({ status });
  });
});

describe("verifySignature", () => {
  const key = "signature-key";
  const signed = {
    order_id: "PT-INV1-abc123",
    status_code: "200",
    gross_amount: "1500000.00",
    signature_key: createHash("sha512").update(`PT-INV1-abc1232001500000.00${key}`).digest("hex"),
  };

  it("verifySignature accepts a correct sha512 and rejects a changed amount", () => {
    expect(verifySignature(signed, key)).toBe(true);
    expect(verifySignature({ ...signed, gross_amount: "1.00" }, key)).toBe(false);
  });

  it("rejects another key and a signature of the wrong length", () => {
    expect(verifySignature(signed, "other")).toBe(false);
    expect(verifySignature({ ...signed, signature_key: "abc" }, key)).toBe(false);
  });
});
