import { loadEnv } from "../../../env.js";
import {
  createEmailTransport,
  createLogTransport,
  createResendTransport,
  EmailSendError,
  type OutgoingEmail,
  withRedirect,
} from "../transport.js";

const email: OutgoingEmail = {
  from: "Acme via Project Tracker <notifikasi@mngroup.id>",
  to: ["a@client.id", "b@client.id"],
  replyTo: "pm@acme.id",
  subject: "Invoice INV-1",
  html: "<p>hi</p>",
  text: "hi",
  attachments: [{ filename: "INV-1.pdf", content: Buffer.from("%PDF") }],
  idempotencyKey: "outbox-1",
};

function fakeClient(result: unknown) {
  const send = vi.fn(async () => result);
  return { client: { emails: { send } } as never, send };
}

async function caught(promise: Promise<unknown>): Promise<EmailSendError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(EmailSendError);
  return error as EmailSendError;
}

describe("createResendTransport", () => {
  it("returns the provider id on success and passes the idempotency key", async () => {
    const { client, send } = fakeClient({ data: { id: "re_123" }, error: null });
    expect(await createResendTransport(client).send(email)).toEqual({ id: "re_123" });
    const [payload, options] = send.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(payload).toMatchObject({
      to: email.to,
      replyTo: "pm@acme.id",
      subject: "Invoice INV-1",
    });
    expect(options).toEqual({ idempotencyKey: "outbox-1" });
  });

  it("maps a Resend 429 or quota error to a deferred EmailSendError", async () => {
    for (const error of [
      { statusCode: 429, name: "rate_limit_exceeded", message: "slow down" },
      { statusCode: 429, name: "daily_quota_exceeded", message: "quota" },
      { statusCode: null, name: "monthly_quota_exceeded", message: "quota" },
    ]) {
      const { client } = fakeClient({ data: null, error });
      expect((await caught(createResendTransport(client).send(email))).deferred).toBe(true);
    }
  });

  it("maps other Resend errors to a non-deferred EmailSendError", async () => {
    const { client } = fakeClient({
      data: null,
      error: { statusCode: 422, name: "invalid_from_address", message: "bad from" },
    });
    const error = await caught(createResendTransport(client).send(email));
    expect(error.deferred).toBe(false);
    expect(error.message).toBe("invalid_from_address: bad from");
  });

  it("treats a thrown network error as retryable, not deferred", async () => {
    const send = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    const error = await caught(createResendTransport({ emails: { send } } as never).send(email));
    expect(error.deferred).toBe(false);
  });
});

describe("withRedirect", () => {
  it("sends only to the redirect address and keeps the originals in the subject", async () => {
    const inner = { send: vi.fn(async () => ({ id: "x" })) };
    await withRedirect(inner, "qa@mngroup.id").send(email);
    expect(inner.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["qa@mngroup.id"],
        subject: "[→ a@client.id, b@client.id] Invoice INV-1",
      })
    );
  });
});

describe("createLogTransport", () => {
  it("never logs recipients or bodies", async () => {
    const info = vi.fn();
    const { id } = await createLogTransport({ info }).send(email);
    expect(id).toMatch(/^log-/);
    const [logged] = info.mock.calls[0] as [Record<string, unknown>, string];
    expect(Object.keys(logged)).toEqual(["subject", "recipients"]);
    expect(logged.recipients).toBe(2);
  });
});

describe("createEmailTransport", () => {
  const base = {
    DATABASE_URL: "postgres://x@localhost/x",
    AUTH_MODE: "credentials",
    AUTH_ISSUER: "http://localhost:9000",
    AUTH_CLIENT_ID: "x",
    AUTH_CLIENT_SECRET: "x",
    CRON_SECRET: "x".repeat(20),
    S3_BUCKET: "b",
    S3_REGION: "r",
  };

  it("logs without a Resend key and wraps the redirect when set", async () => {
    const info = vi.fn();
    const transport = createEmailTransport(
      loadEnv({ ...base, EMAIL_REDIRECT_TO: "qa@mngroup.id" }),
      { info }
    );
    await transport.send(email);
    expect(info.mock.calls[0]?.[0]).toMatchObject({ recipients: 1 });
  });

  it("uses Resend when a key is set", () => {
    const transport = createEmailTransport(loadEnv({ ...base, RESEND_API_KEY: "re_test" }), {
      info: vi.fn(),
    });
    expect(transport.send).toBeTypeOf("function");
  });
});
