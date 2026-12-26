import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  activities,
  emailOutbox,
  emailPreferences,
  invoicePayments,
  invoices,
  milestones,
  weeklyUpdates,
} from "../../db/schema/index.js";
import { addDays } from "../billing/invoices.js";
import type { WeeklySummary } from "../updates/schema.js";
import { approvalHref, invoiceHref, recipientsFor, senderFor } from "./notifier.js";
import type { EmailRepository, NewEmail } from "./repository.js";
import { signPreferenceToken } from "./token.js";

export type JobsContext = { appUrl: string; linkSecret?: string };

const OPEN = ["issued", "partially_paid"] as const;
const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (ISO dates). */
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const jakartaDate = (at: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(at);

type Submission = {
  orgId: string;
  projectId: string;
  milestoneId: string;
  title: string;
  activityId: string;
  actorId: string;
  submittedOn: string;
};

/** Each milestone awaiting approval with its latest `milestone_submitted` activity. */
async function awaitingApprovals(db: Db): Promise<Submission[]> {
  const rows = await db
    .select({
      orgId: milestones.orgId,
      projectId: milestones.projectId,
      milestoneId: milestones.id,
      title: milestones.title,
      activityId: activities.id,
      actorId: activities.actorId,
      at: activities.createdAt,
    })
    .from(milestones)
    .innerJoin(
      activities,
      and(
        eq(activities.orgId, milestones.orgId),
        eq(activities.milestoneId, milestones.id),
        eq(activities.type, "milestone_submitted")
      )
    )
    .where(eq(milestones.status, "awaiting_approval"))
    .orderBy(desc(activities.createdAt));
  const latest = new Map<string, Submission>();
  for (const r of rows) {
    if (latest.has(r.milestoneId)) continue;
    latest.set(r.milestoneId, { ...r, submittedOn: jakartaDate(r.at) });
  }
  return [...latest.values()];
}

type OpenInvoice = {
  id: string;
  orgId: string;
  projectId: string;
  number: string;
  total: number;
  dueDate: string | null;
  issueDate: string | null;
};

async function openInvoices(db: Db, where = sql`true`): Promise<OpenInvoice[]> {
  const rows = await db
    .select({
      id: invoices.id,
      orgId: invoices.orgId,
      projectId: invoices.projectId,
      number: invoices.number,
      total: invoices.total,
      dueDate: invoices.dueDate,
      issueDate: invoices.issueDate,
    })
    .from(invoices)
    .where(and(inArray(invoices.status, [...OPEN]), isNotNull(invoices.number), where));
  return rows.map((r) => ({ ...r, number: r.number ?? "" }));
}

/** Total minus received minus PPh 23 withheld, per invoice. */
async function outstandingOf(db: Db, list: OpenInvoice[]): Promise<Map<string, number>> {
  const out = new Map(list.map((i) => [i.id, i.total]));
  if (list.length === 0) return out;
  const paid = await db
    .select({
      invoiceId: invoicePayments.invoiceId,
      sum: sql<number>`sum(${invoicePayments.amountReceived} + ${invoicePayments.pph23Withheld})`.mapWith(
        Number
      ),
    })
    .from(invoicePayments)
    .where(
      and(
        inArray(
          invoicePayments.invoiceId,
          list.map((i) => i.id)
        ),
        isNull(invoicePayments.deletedAt)
      )
    )
    .groupBy(invoicePayments.invoiceId);
  for (const p of paid) out.set(p.invoiceId, Math.max(0, (out.get(p.invoiceId) ?? 0) - p.sum));
  return out;
}

async function approvalEmail(
  db: Db,
  ctx: JobsContext,
  s: Submission,
  kind: "approval_request" | "approval_reminder",
  dedupeKey: string,
  excludeUserId?: string
): Promise<NewEmail> {
  const c = await senderFor(db, s.orgId, s.projectId);
  return {
    orgId: s.orgId,
    projectId: s.projectId,
    kind,
    dedupeKey,
    recipients: await recipientsFor(db, s.orgId, s.projectId, {
      ...(excludeUserId && { excludeUserId }),
      billingEmail: false,
    }),
    data: {
      kind,
      projectName: c.projectName,
      milestoneTitle: s.title,
      submittedOn: s.submittedOn,
      href: approvalHref(ctx.appUrl, s.projectId, s.milestoneId),
      fromName: c.fromName,
      replyTo: c.replyTo,
      milestoneId: s.milestoneId,
    },
  };
}

async function invoiceEmail(
  db: Db,
  ctx: JobsContext,
  inv: OpenInvoice,
  outstanding: number,
  dedupeKey: string,
  stage?: "due_soon" | "due_today" | "overdue"
): Promise<NewEmail> {
  const c = await senderFor(db, inv.orgId, inv.projectId);
  const kind = stage ? "invoice_reminder" : "invoice_issued";
  return {
    orgId: inv.orgId,
    projectId: inv.projectId,
    kind,
    dedupeKey,
    recipients: await recipientsFor(db, inv.orgId, inv.projectId, { billingEmail: true }),
    data: {
      kind,
      projectName: c.projectName,
      invoiceNumber: inv.number,
      total: inv.total,
      outstanding,
      dueDate: inv.dueDate ?? "",
      ...(stage && { stage }),
      bank: c.bank,
      href: invoiceHref(ctx.appUrl, inv.projectId, inv.id),
      fromName: c.fromName,
      replyTo: c.replyTo,
      invoiceId: inv.id,
    },
  };
}

function invoiceStage(dueDate: string, today: string) {
  const d = daysBetween(today, dueDate);
  if (d === 3) return { stage: "due_soon" as const, suffix: "due_soon" };
  if (d === 0) return { stage: "due_today" as const, suffix: "due_today" };
  if (d < 0 && (-d - 1) % 7 === 0) return { stage: "overdue" as const, suffix: `overdue:${today}` };
  return null;
}

/** Approval and invoice reminders due on `today` (Asia/Jakarta). Returns rows enqueued. */
export async function enqueueReminders(
  db: Db,
  repo: EmailRepository,
  today: string,
  ctx: JobsContext
): Promise<number> {
  const rows: NewEmail[] = [];
  for (const s of await awaitingApprovals(db)) {
    const n = daysBetween(s.submittedOn, today);
    if (n < 3 || n % 3 !== 0) continue;
    const key = `approval:${s.activityId}:remind:${today}`;
    rows.push(await approvalEmail(db, ctx, s, "approval_reminder", key, s.actorId));
  }
  const due = (await openInvoices(db)).filter((i) => i.dueDate);
  const outstanding = await outstandingOf(db, due);
  for (const inv of due) {
    const hit = invoiceStage(inv.dueDate as string, today);
    if (!hit) continue;
    const key = `invoice:${inv.id}:${hit.suffix}`;
    rows.push(
      await invoiceEmail(db, ctx, inv, outstanding.get(inv.id) ?? inv.total, key, hit.stage)
    );
  }
  return (await repo.enqueue(rows)).length;
}

async function existingKeys(db: Db, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db
    .select({ orgId: emailOutbox.orgId, key: emailOutbox.dedupeKey })
    .from(emailOutbox)
    .where(inArray(emailOutbox.dedupeKey, keys));
  return new Set(rows.map((r) => `${r.orgId}|${r.key}`));
}

/**
 * Action emails a crash may have lost between the commit and the enqueue: invoices issued in the
 * last 7 days and milestones still awaiting approval. Returns rows enqueued.
 */
export async function reconcileActionEmails(
  db: Db,
  repo: EmailRepository,
  today: string,
  ctx: JobsContext
): Promise<number> {
  const approvals = await awaitingApprovals(db);
  const issued = await openInvoices(db, gte(invoices.issueDate, addDays(today, -7)));
  const have = await existingKeys(db, [
    ...approvals.map((s) => `approval:${s.activityId}`),
    ...issued.map((i) => `invoice:${i.id}:issued`),
  ]);
  const rows: NewEmail[] = [];
  for (const s of approvals) {
    const key = `approval:${s.activityId}`;
    if (!have.has(`${s.orgId}|${key}`)) {
      rows.push(await approvalEmail(db, ctx, s, "approval_request", key));
    }
  }
  const missing = issued.filter((i) => !have.has(`${i.orgId}|invoice:${i.id}:issued`));
  const outstanding = await outstandingOf(db, missing);
  for (const inv of missing) {
    const key = `invoice:${inv.id}:issued`;
    rows.push(await invoiceEmail(db, ctx, inv, outstanding.get(inv.id) ?? inv.total, key));
  }
  return (await repo.enqueue(rows)).length;
}

/**
 * One weekly summary per recipient of each project with a `weekly_updates` row for `weekStart`:
 * every address gets its own unsubscribe link. Returns rows enqueued.
 */
export async function enqueueWeeklySummaries(
  db: Db,
  repo: EmailRepository,
  weekStart: string,
  ctx: JobsContext
): Promise<number> {
  if (!ctx.linkSecret) return 0;
  const updates = await db
    .select()
    .from(weeklyUpdates)
    .where(eq(weeklyUpdates.weekStart, weekStart));
  const rows: NewEmail[] = [];
  for (const u of updates) {
    const optedOut = new Set(
      (
        await db
          .select({ email: emailPreferences.email })
          .from(emailPreferences)
          .where(
            and(eq(emailPreferences.orgId, u.orgId), eq(emailPreferences.weeklySummary, false))
          )
      ).map((p) => p.email.toLowerCase())
    );
    const to = (await recipientsFor(db, u.orgId, u.projectId, { billingEmail: false })).filter(
      (e) => !optedOut.has(e)
    );
    if (to.length === 0) continue;
    const c = await senderFor(db, u.orgId, u.projectId);
    const open = (
      await openInvoices(db, and(eq(invoices.orgId, u.orgId), eq(invoices.projectId, u.projectId)))
    ).sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
    const outstanding = await outstandingOf(db, open);
    const openList = open.map((i) => ({
      number: i.number,
      outstanding: outstanding.get(i.id) ?? i.total,
      dueDate: i.dueDate ?? "",
    }));
    for (const email of to) {
      const token = signPreferenceToken(ctx.linkSecret, u.orgId, email);
      rows.push({
        orgId: u.orgId,
        projectId: u.projectId,
        kind: "weekly_summary",
        // Hashed: an address can be 254 characters, the key column is 200.
        dedupeKey: `weekly:${u.projectId}:${weekStart}:${createHash("sha256").update(email).digest("hex").slice(0, 16)}`,
        recipients: [email],
        data: {
          kind: "weekly_summary",
          projectName: c.projectName,
          weekStart,
          weekEnd: addDays(weekStart, 6),
          summary: u.summaryClient as WeeklySummary,
          openInvoices: openList,
          href: `${ctx.appUrl}/projects/${u.projectId}`,
          unsubscribeHref: `${ctx.appUrl}/email/berhenti?t=${encodeURIComponent(token)}`,
          oneClickHref: `${ctx.appUrl}/email/unsubscribe?t=${encodeURIComponent(token)}`,
          fromName: c.fromName,
          replyTo: c.replyTo,
        },
      });
    }
  }
  return (await repo.enqueue(rows)).length;
}
