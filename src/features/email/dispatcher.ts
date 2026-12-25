import type { EmailKind, EmailOutboxRow } from "../../db/schema/index.js";
import {
  EmailSendError,
  type EmailTransport,
  type OutgoingEmail,
} from "../../integrations/email/transport.js";
import type { EmailRepository, OutboxData } from "./repository.js";
import { type EmailData, ORG_LOGO_CID, PT_LOGO_CID, renderEmail } from "./templates.js";

export const MAX_ATTEMPTS = 5;
const DAY_MS = 86_400_000;

/** A row older than this is skipped, not sent: switching email on never floods stale mail. */
export const MAX_AGE_MS: Record<EmailKind, number> = {
  approval_request: 3 * DAY_MS,
  invoice_issued: 3 * DAY_MS,
  approval_reminder: DAY_MS,
  invoice_reminder: DAY_MS,
  weekly_summary: 2 * DAY_MS,
  intake_submitted: 3 * DAY_MS,
  project_created: 3 * DAY_MS,
  online_payment_received: 3 * DAY_MS,
  online_payment_alert: 3 * DAY_MS,
};

/** Send order: money and decisions first, the weekly summary last. */
export const PRIORITY: EmailKind[] = [
  "online_payment_alert",
  "online_payment_received",
  "invoice_issued",
  "approval_request",
  "intake_submitted",
  "project_created",
  "invoice_reminder",
  "approval_reminder",
  "weekly_summary",
];

/** Is this row still worth sending? `data` patches the stored template input (live values). */
export type Relevance = (
  row: EmailOutboxRow
) => Promise<{ send: false } | { send: true; data?: Partial<EmailData> }>;

export type FlushResult = { sent: number; skipped: number; deferred: number; failed: number };

type Log = { info(obj: object, msg: string): void; error(obj: object, msg: string): void };

export type EmailDispatcherDeps = {
  enabled: boolean;
  repo: EmailRepository;
  transport: EmailTransport;
  relevance: Relevance;
  invoicePdf: (
    orgId: string,
    invoiceId: string
  ) => Promise<{ filename: string; pdf: Buffer } | null>;
  /** The org's logo from monexa-auth by slug; null when it has none or the service is down. */
  orgLogo: (slug: string) => Promise<Buffer | null>;
  /** The "Didukung oleh" Project Tracker logo (PNG), attached inline to every email. */
  poweredByLogo: Buffer;
  from: string;
  dailyBudget: number;
  now?: () => Date;
  log: Log;
};

const INVOICE_KINDS = new Set<EmailKind>(["invoice_issued", "invoice_reminder"]);
/** Emails to the org's own staff: Reply-To (if any) reaches the client, not "us". */
const STAFF_KINDS = new Set<EmailKind>([
  "intake_submitted",
  "project_created",
  "online_payment_received",
  "online_payment_alert",
]);

/** Midnight in Asia/Jakarta (UTC+7, no DST) of the day `now` falls on. */
export function jakartaDayStart(now: Date): Date {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
  return new Date(`${day}T00:00:00+07:00`);
}

const isPng = (b: Buffer) => b[0] === 0x89 && b[1] === 0x50;

/** Sends pending outbox rows: priority order, daily budget, max age, relevance re-check. */
export function createEmailDispatcher(d: EmailDispatcherDeps) {
  const now = d.now ?? (() => new Date());

  type Brand = { logo: Buffer | null; address: string | null };

  /** Per flush: each org's brand is looked up once, however many rows it has. */
  function brandCache() {
    const cache = new Map<string, Promise<Brand>>();
    return (orgId: string): Promise<Brand> => {
      let hit = cache.get(orgId);
      if (!hit) {
        hit = d.repo.brand(orgId).then(async (b) => ({
          address: b.address,
          logo: b.slug ? await d.orgLogo(b.slug).catch(() => null) : null,
        }));
        cache.set(orgId, hit);
      }
      return hit;
    };
  }

  async function build(
    row: EmailOutboxRow,
    data: OutboxData,
    brandOf: (orgId: string) => Promise<Brand>
  ): Promise<OutgoingEmail | null> {
    const brand = await brandOf(row.orgId);
    const rendered = renderEmail(data, {
      orgName: data.fromName,
      hasLogo: brand.logo !== null,
      address: brand.address,
      canReply: Boolean(data.replyTo) && !STAFF_KINDS.has(row.kind),
    });
    const email: OutgoingEmail = {
      from: `"${data.fromName.replaceAll('"', "")} via Project Tracker" <${d.from}>`,
      to: row.recipients,
      ...(data.replyTo && { replyTo: data.replyTo }),
      ...rendered,
      idempotencyKey: row.id,
    };
    if (data.kind === "weekly_summary") {
      email.headers = {
        "List-Unsubscribe": `<${data.oneClickHref ?? data.unsubscribeHref}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      };
    }
    if (INVOICE_KINDS.has(row.kind)) {
      const pdf = data.invoiceId ? await d.invoicePdf(row.orgId, data.invoiceId) : null;
      if (!pdf) return null;
      email.attachments = [{ filename: pdf.filename, content: pdf.pdf }];
    }
    email.attachments = [
      ...(email.attachments ?? []),
      ...(brand.logo
        ? [
            {
              filename: `logo.${isPng(brand.logo) ? "png" : "jpg"}`,
              content: brand.logo,
              contentId: ORG_LOGO_CID,
            },
          ]
        : []),
      { filename: "project-tracker.png", content: d.poweredByLogo, contentId: PT_LOGO_CID },
    ];
    return email;
  }

  return {
    async flush(opts: { ids?: string[]; deadlineMs?: number } = {}): Promise<FlushResult> {
      const result: FlushResult = { sent: 0, skipped: 0, deferred: 0, failed: 0 };
      if (!d.enabled) return result;
      const started = Date.now();
      const rows = (await d.repo.pending({ ids: opts.ids, limit: 200 })).sort(
        (a, b) =>
          PRIORITY.indexOf(a.kind) - PRIORITY.indexOf(b.kind) ||
          a.createdAt.getTime() - b.createdAt.getTime()
      );
      const brandOf = brandCache();
      let remaining = d.dailyBudget - (await d.repo.sentSince(jakartaDayStart(now())));

      for (const row of rows) {
        if (opts.deadlineMs !== undefined && Date.now() - started >= opts.deadlineMs) break;
        if (now().getTime() - row.createdAt.getTime() > MAX_AGE_MS[row.kind]) {
          await d.repo.markSkipped(row.id, "stale");
          result.skipped++;
          continue;
        }
        const relevance = await d.relevance(row);
        if (!relevance.send) {
          await d.repo.markSkipped(row.id, "irrelevant");
          result.skipped++;
          continue;
        }
        if (remaining <= 0) {
          result.deferred++;
          continue;
        }
        const data = { ...(row.data as OutboxData), ...relevance.data } as OutboxData;
        const email = await build(row, data, brandOf);
        if (!email) {
          await d.repo.markSkipped(row.id, "no_pdf");
          result.skipped++;
          continue;
        }
        try {
          const { id } = await d.transport.send(email);
          await d.repo.markSent(row.id, id, now());
          remaining--;
          result.sent++;
        } catch (error) {
          if (error instanceof EmailSendError && error.deferred) {
            result.deferred++;
            continue;
          }
          const failed = row.attempts + 1 >= MAX_ATTEMPTS;
          await d.repo.markAttempt(row.id, (error as Error).message, failed);
          if (failed) {
            d.log.error({ outboxId: row.id }, "email failed");
            result.failed++;
          }
        }
      }
      if (result.sent + result.failed > 0) d.log.info({ ...result }, "email flush");
      return result;
    },
  };
}

export type EmailDispatcher = ReturnType<typeof createEmailDispatcher>;
