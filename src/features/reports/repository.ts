import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { intakes, invoicePayments, invoices, projects } from "../../db/schema/index.js";

/** Invoices that were really sent: never a draft or a void one. */
const BILLED = ["issued", "partially_paid", "paid"] as const;
const DECIDABLE = ["submitted", "approved", "rejected"] as const;

/** Queries for the business report: named columns only, every one filtered by `org_id`. */
export function createReportsRepository(db: Db) {
  return {
    /** Every project, archived ones included: their past revenue still counts. */
    projects(orgId: string) {
      return db
        .select({
          id: projects.id,
          code: projects.code,
          name: projects.name,
          kind: projects.kind,
          status: projects.status,
          health: projects.health,
          startDate: projects.startDate,
          targetDate: projects.targetDate,
          completedAt: projects.completedAt,
          archivedAt: projects.archivedAt,
          contractValue: projects.contractValue,
          paymentScheme: projects.paymentScheme,
          retainerAmount: projects.retainerAmount,
          retainerDay: projects.retainerDay,
        })
        .from(projects)
        .where(eq(projects.orgId, orgId))
        .orderBy(asc(projects.createdAt), asc(projects.id));
    },

    async invoices(orgId: string) {
      const rows = await db
        .select({
          id: invoices.id,
          project_id: invoices.projectId,
          number: invoices.number,
          status: invoices.status,
          issue_date: invoices.issueDate,
          due_date: invoices.dueDate,
          subtotal: invoices.subtotal,
          ppn: invoices.ppn,
          total: invoices.total,
        })
        .from(invoices)
        .where(and(eq(invoices.orgId, orgId), inArray(invoices.status, [...BILLED])))
        .orderBy(asc(invoices.issueDate), asc(invoices.id));
      return rows as (Omit<(typeof rows)[number], "status"> & {
        status: (typeof BILLED)[number];
      })[];
    },

    /** Payments of billed invoices, in the order they were received. */
    payments(orgId: string) {
      return db
        .select({
          invoice_id: invoicePayments.invoiceId,
          paid_on: invoicePayments.paidOn,
          amount_received: invoicePayments.amountReceived,
          pph23_withheld: invoicePayments.pph23Withheld,
        })
        .from(invoicePayments)
        .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
        .where(
          and(
            eq(invoicePayments.orgId, orgId),
            inArray(invoices.status, [...BILLED]),
            isNull(invoicePayments.deletedAt)
          )
        )
        .orderBy(
          asc(invoicePayments.paidOn),
          asc(invoicePayments.createdAt),
          asc(invoicePayments.id)
        );
    },

    async intakes(orgId: string) {
      const rows = await db
        .select({
          id: intakes.id,
          status: intakes.status,
          projectTitle: intakes.projectTitle,
          companyName: intakes.companyName,
          submittedAt: intakes.submittedAt,
          decidedAt: intakes.decidedAt,
          projectId: intakes.projectId,
        })
        .from(intakes)
        .where(and(eq(intakes.orgId, orgId), inArray(intakes.status, [...DECIDABLE])))
        .orderBy(asc(intakes.createdAt), asc(intakes.id));
      return rows as (Omit<(typeof rows)[number], "status"> & {
        status: (typeof DECIDABLE)[number];
      })[];
    },
  };
}

export type ReportsRepository = ReturnType<typeof createReportsRepository>;
