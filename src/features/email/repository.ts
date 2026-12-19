import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type EmailKind,
  type EmailOutboxRow,
  emailOutbox,
  emailPreferences,
  invoices,
  orgBillingProfiles,
} from "../../db/schema/index.js";
import type { EmailData } from "./templates.js";

/** What the outbox stores: the template input plus who it is from and which record it is about. */
export type OutboxData = EmailData & {
  fromName: string;
  replyTo: string | null;
  invoiceId?: string;
  milestoneId?: string;
  intakeId?: string;
  projectId?: string;
  /** The sender's org slug (from the caller's token), so the dispatcher can fetch its logo. */
  orgSlug?: string | null;
};

export type NewEmail = {
  orgId: string;
  /** Null for an email about a calon project. */
  projectId: string | null;
  intakeId?: string | null;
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

    /**
     * What the email header and footer show for an org. The slug lives only in tokens, so it is
     * read back from the newest outbox row that recorded one, else from an issued invoice's snapshot.
     */
    async brand(orgId: string): Promise<{ slug: string | null; address: string | null }> {
      const [fromOutbox] = await db
        .select({ slug: sql<string>`${emailOutbox.data}->>'orgSlug'` })
        .from(emailOutbox)
        .where(
          and(
            eq(emailOutbox.orgId, orgId),
            sql`coalesce(${emailOutbox.data}->>'orgSlug', '') <> ''`
          )
        )
        .orderBy(desc(emailOutbox.createdAt))
        .limit(1);
      const fromInvoice = fromOutbox
        ? undefined
        : (
            await db
              .select({ slug: sql<string>`${invoices.snapshot}->'org'->>'slug'` })
              .from(invoices)
              .where(
                and(
                  eq(invoices.orgId, orgId),
                  sql`coalesce(${invoices.snapshot}->'org'->>'slug', '') <> ''`
                )
              )
              .orderBy(desc(invoices.updatedAt))
              .limit(1)
          )[0];
      const [profile] = await db
        .select({ address: orgBillingProfiles.issuerAddress })
        .from(orgBillingProfiles)
        .where(eq(orgBillingProfiles.orgId, orgId))
        .limit(1);
      return {
        slug: fromOutbox?.slug ?? fromInvoice?.slug ?? null,
        address: profile?.address || null,
      };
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
