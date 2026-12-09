import { randomUUID } from "node:crypto";
import { Resend } from "resend";
import type { Env } from "../../env.js";

export type OutgoingEmail = {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  /** `contentId` makes an attachment inline, referenced from the HTML as `cid:<contentId>`. */
  attachments?: { filename: string; content: Buffer; contentId?: string }[];
  /** The outbox row id: a provider-side guard against a double send after a lost reply. */
  idempotencyKey?: string;
};

export interface EmailTransport {
  send(email: OutgoingEmail): Promise<{ id: string }>;
}

/** `deferred`: the provider is throttling us (rate limit or quota). Retry later, no attempt. */
export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly deferred: boolean
  ) {
    super(message);
    this.name = "EmailSendError";
  }
}

const DEFERRED = new Set(["rate_limit_exceeded", "daily_quota_exceeded", "monthly_quota_exceeded"]);

type ResendLike = Pick<Resend, "emails">;

export function createResendTransport(client: ResendLike): EmailTransport {
  return {
    async send(email) {
      const { idempotencyKey, ...payload } = email;
      let result: Awaited<ReturnType<ResendLike["emails"]["send"]>>;
      try {
        result = await client.emails.send(payload, idempotencyKey ? { idempotencyKey } : undefined);
      } catch (error) {
        throw new EmailSendError((error as Error).message, false);
      }
      if (result.error) {
        const { name, message, statusCode } = result.error;
        throw new EmailSendError(`${name}: ${message}`, statusCode === 429 || DEFERRED.has(name));
      }
      return { id: result.data.id };
    },
  };
}

type InfoLog = { info(obj: object, msg: string): void };

/** Local dev and tests: nothing leaves the machine, and no address or body is logged. */
export function createLogTransport(log: InfoLog): EmailTransport {
  return {
    async send(email) {
      log.info({ subject: email.subject, recipients: email.to.length }, "email (log transport)");
      return { id: `log-${randomUUID()}` };
    },
  };
}

/** Non-production safety net: everything goes to one inbox, originals kept in the subject. */
export function withRedirect(inner: EmailTransport, to: string): EmailTransport {
  return {
    send: (email) =>
      inner.send({ ...email, to: [to], subject: `[→ ${email.to.join(", ")}] ${email.subject}` }),
  };
}

export function createEmailTransport(env: Env, log: InfoLog): EmailTransport {
  const base = env.RESEND_API_KEY
    ? createResendTransport(new Resend(env.RESEND_API_KEY))
    : createLogTransport(log);
  return env.EMAIL_REDIRECT_TO ? withRedirect(base, env.EMAIL_REDIRECT_TO) : base;
}
