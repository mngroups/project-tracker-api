import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type EmailKind,
  type EmailOutboxRow,
  emailOutbox,
  emailPreferences,
} from "../../db/schema/index.js";
import type { EmailData } from "./templates.js";

/** What the outbox stores: the template input plus who it is from and which record it is about. */
export type OutboxData = EmailData & {
  fromName: string;
  replyTo: string | null;
  invoiceId?: string;
  milestoneId?: string;
};

export type NewEmail = {
  orgId: string;
  projectId: string;
  kind: EmailKind;
  dedupeKey: string;
  recipients: string[];
  data: OutboxData;
};

/** Outbox queries only. */
export function createEmailRepository(db: Db) {
  return {
    /** Ids actually inserted: a known dedupe key or an empty recipient list inserts nothing. */
    async enqueue(rows: NewEmail[]): Promise<string[]> {
      const values = rows.filter((r) => r.recipients.length > 0);
      if (values.length === 0) return [];
      const inserted = await db
        .insert(emailOutbox)
        .values(values)
        .onConflictDoNothing({ target: [emailOutbox.orgId, emailOutbox.dedupeKey] })
        .returning({ id: emailOutbox.id });
      return inserted.map((r) => r.id);
    },

    async pending(opts: { ids?: string[]; limit: number }): Promise<EmailOutboxRow[]> {
      if (opts.ids?.length === 0) return [];
      return db
        .select()
        .from(emailOutbox)
        .where(
          and(
            eq(emailOutbox.status, "pending"),
            opts.ids ? inArray(emailOutbox.id, opts.ids) : undefined
          )
        )
        .orderBy(emailOutbox.createdAt)
        .limit(opts.limit);
    },

    async markSent(id: string, providerId: string, at: Date): Promise<void> {
      await db
        .update(emailOutbox)
        .set({ status: "sent", providerId, sentAt: at, lastError: null })
        .where(eq(emailOutbox.id, id));
    },

    async markSkipped(id: string, reason: string): Promise<void> {
      await db
        .update(emailOutbox)
        .set({ status: "skipped", lastError: reason })
        .where(eq(emailOutbox.id, id));
    },

    /** One failed attempt; `failed` gives the row up. */
    async markAttempt(id: string, error: string, failed: boolean): Promise<void> {
      await db
        .update(emailOutbox)
        .set({
          attempts: sql`${emailOutbox.attempts} + 1`,
          lastError: error.slice(0, 500),
          ...(failed && { status: "failed" as const }),
        })
        .where(eq(emailOutbox.id, id));
    },

    /** Emails sent since `from`, across orgs: the provider's quota is per account. */
    async sentSince(from: Date): Promise<number> {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(emailOutbox)
        .where(and(eq(emailOutbox.status, "sent"), gte(emailOutbox.sentAt, from)));
      return row?.n ?? 0;
    },

    /** An address's weekly-summary choice; no row means it still gets the summary. */
    async weeklySummary(orgId: string, email: string): Promise<boolean> {
      const [row] = await db
        .select({ on: emailPreferences.weeklySummary })
        .from(emailPreferences)
        .where(and(eq(emailPreferences.orgId, orgId), eq(emailPreferences.email, email)))
        .limit(1);
      return row?.on ?? true;
    },

    async setWeeklySummary(orgId: string, email: string, on: boolean): Promise<void> {
      await db
        .insert(emailPreferences)
        .values({ orgId, email, weeklySummary: on })
        .onConflictDoUpdate({
          target: [emailPreferences.orgId, emailPreferences.email],
          set: { weeklySummary: on, updatedAt: new Date() },
        });
    },
  };
}

export type EmailRepository = ReturnType<typeof createEmailRepository>;
