import { and, eq } from "drizzle-orm";
import type { Caller } from "../../auth-context.js";
import type { Db } from "../../db/client.js";
import { orgBillingProfiles, projectMembers, projects } from "../../db/schema/index.js";
import { jakartaToday } from "../billing/invoices.js";
import { createEmailRepository, type NewEmail } from "./repository.js";

type Log = { error(obj: object, msg: string): void };

export type EmailNotifierDeps = {
  /** The connection to enqueue on: a transaction's, when the action runs in one. */
  db: Db;
  appUrl: string;
  log: Log;
  /**
   * Sends what was just enqueued. Omit it when `db` is an open transaction: the rows are not
   * visible to the dispatcher until commit, so the caller flushes after committing.
   */
  flush?: (ids: string[]) => Promise<unknown>;
};

/** Project members' emails (minus one user), plus the project's billing email when asked. */
export async function recipientsFor(
  db: Db,
  orgId: string,
  projectId: string,
  opts: { excludeUserId?: string; billingEmail: boolean }
): Promise<string[]> {
  const members = await db
    .select({ userId: projectMembers.userId, email: projectMembers.userEmail })
    .from(projectMembers)
    .where(and(eq(projectMembers.orgId, orgId), eq(projectMembers.projectId, projectId)));
  const emails = members.filter((m) => m.userId !== opts.excludeUserId).map((m) => m.email);
  if (opts.billingEmail) {
    const [p] = await db
      .select({ email: projects.billingEmail })
      .from(projects)
      .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)))
      .limit(1);
    if (p?.email) emails.push(p.email);
  }
  return [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].sort();
}

/** Queues (and, outside a transaction, sends) the emails an action owes the client. Never throws. */
export function createEmailNotifier(deps: EmailNotifierDeps) {
  async function context(db: Db, caller: Caller, projectId: string) {
    const [p] = await db
      .select({ name: projects.name, pmEmail: projects.pmEmail })
      .from(projects)
      .where(and(eq(projects.orgId, caller.orgId), eq(projects.id, projectId)))
      .limit(1);
    const [profile] = await db
      .select()
      .from(orgBillingProfiles)
      .where(eq(orgBillingProfiles.orgId, caller.orgId))
      .limit(1);
    return {
      projectName: p?.name ?? "",
      fromName: profile?.issuerName || caller.orgName || "Project Tracker",
      replyTo: p?.pmEmail || profile?.issuerEmail || null,
      profile,
    };
  }

  /** Enqueues in a savepoint so a failure here never aborts the caller's transaction. */
  async function run(ids: Record<string, string>, build: (db: Db) => Promise<NewEmail | null>) {
    try {
      const inserted = await deps.db.transaction(async (sp) => {
        const tx = sp as unknown as Db;
        const row = await build(tx);
        return row ? createEmailRepository(tx).enqueue([row]) : [];
      });
      if (deps.flush && inserted.length > 0) await deps.flush(inserted);
    } catch (err) {
      deps.log.error({ ...ids, err: (err as Error).name }, "email enqueue failed");
    }
  }

  return {
    milestoneSubmitted(
      caller: Caller,
      m: { projectId: string; milestoneId: string; title: string; activityId: string }
    ): Promise<void> {
      return run({ milestoneId: m.milestoneId }, async (db) => {
        const c = await context(db, caller, m.projectId);
        return {
          orgId: caller.orgId,
          projectId: m.projectId,
          kind: "approval_request",
          dedupeKey: `approval:${m.activityId}`,
          recipients: await recipientsFor(db, caller.orgId, m.projectId, {
            excludeUserId: caller.userId,
            billingEmail: false,
          }),
          data: {
            kind: "approval_request",
            projectName: c.projectName,
            milestoneTitle: m.title,
            submittedOn: jakartaToday(),
            href: `${deps.appUrl}/projects/${m.projectId}?tab=milestone&modal=approval&target=${m.milestoneId}`,
            fromName: c.fromName,
            replyTo: c.replyTo,
            milestoneId: m.milestoneId,
          },
        };
      });
    },

    invoiceIssued(
      caller: Caller,
      inv: { id: string; projectId: string; number: string; total: number; dueDate: string }
    ): Promise<void> {
      return run({ invoiceId: inv.id }, async (db) => {
        const c = await context(db, caller, inv.projectId);
        const p = c.profile;
        return {
          orgId: caller.orgId,
          projectId: inv.projectId,
          kind: "invoice_issued",
          dedupeKey: `invoice:${inv.id}:issued`,
          recipients: await recipientsFor(db, caller.orgId, inv.projectId, {
            excludeUserId: caller.userId,
            billingEmail: true,
          }),
          data: {
            kind: "invoice_issued",
            projectName: c.projectName,
            invoiceNumber: inv.number,
            total: inv.total,
            outstanding: inv.total,
            dueDate: inv.dueDate,
            bank:
              p?.bankName && p.bankAccount
                ? { name: p.bankName, account: p.bankAccount, holder: p.bankHolder ?? "" }
                : null,
            href: `${deps.appUrl}/projects/${inv.projectId}?tab=pembayaran&modal=invoice&target=${inv.id}`,
            fromName: c.fromName,
            replyTo: c.replyTo,
            invoiceId: inv.id,
          },
        };
      });
    },
  };
}

export type EmailNotifier = ReturnType<typeof createEmailNotifier>;
