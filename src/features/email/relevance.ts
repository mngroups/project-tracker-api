import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { intakes, invoicePayments, invoices, milestones, projects } from "../../db/schema/index.js";
import { amountDue } from "../billing/money.js";
import type { PayLinks } from "../payments/pay-service.js";
import type { Relevance } from "./dispatcher.js";
import type { OutboxData } from "./repository.js";

const OPEN_INVOICE = new Set(["issued", "partially_paid"]);

/**
 * Re-checks a queued email against live data right before it is sent. The pay link is added here
 * and never queued: it holds the secret token. `payLinks` is unset when online payments are off.
 */
export function createRelevance(db: Db, payLinks?: Pick<PayLinks, "urlForClient">): Relevance {
  return async (row) => {
    const data = row.data as OutboxData;
    // A calon project is worth announcing while it still waits for a decision.
    if (row.kind === "intake_submitted") {
      if (!row.intakeId) return { send: false };
      const [intake] = await db
        .select({ status: intakes.status })
        .from(intakes)
        .where(and(eq(intakes.orgId, row.orgId), eq(intakes.id, row.intakeId)))
        .limit(1);
      return intake?.status === "submitted" ? { send: true } : { send: false };
    }
    // Money already moved: staff hear of it whatever the invoice or project became since.
    if (row.kind === "online_payment_received" || row.kind === "online_payment_alert") {
      return { send: true };
    }
    if (!row.projectId) return { send: false };
    // Internal projects never email anyone, also for rows queued before a switch to internal.
    const [project] = await db
      .select({ kind: projects.kind, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.orgId, row.orgId), eq(projects.id, row.projectId)))
      .limit(1);
    if (project?.kind === "internal") return { send: false };
    if (row.kind === "project_created") {
      return project && !project.archivedAt ? { send: true } : { send: false };
    }
    if (row.kind === "weekly_summary") return { send: true };
    if (row.kind === "approval_request" || row.kind === "approval_reminder") {
      if (!data.milestoneId) return { send: false };
      const [m] = await db
        .select({ status: milestones.status })
        .from(milestones)
        .where(and(eq(milestones.orgId, row.orgId), eq(milestones.id, data.milestoneId)))
        .limit(1);
      return m?.status === "awaiting_approval" ? { send: true } : { send: false };
    }
    if (!data.invoiceId) return { send: false };
    const [inv] = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.orgId, row.orgId), eq(invoices.id, data.invoiceId)))
      .limit(1);
    if (!inv || !OPEN_INVOICE.has(inv.status)) return { send: false };
    const payments = await db
      .select({
        amountReceived: invoicePayments.amountReceived,
        pph23Withheld: invoicePayments.pph23Withheld,
      })
      .from(invoicePayments)
      .where(
        and(
          eq(invoicePayments.orgId, row.orgId),
          eq(invoicePayments.invoiceId, data.invoiceId),
          isNull(invoicePayments.deletedAt)
        )
      );
    const due = amountDue(inv, payments);
    const payHref = await payLinks?.urlForClient(inv, due.amountDue);
    return {
      send: true,
      data: {
        outstanding: due.outstanding,
        ...(payHref && { payHref, amountDue: due.amountDue }),
      },
    };
  };
}
