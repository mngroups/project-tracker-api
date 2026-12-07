import { and, asc, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type BillingProfileRow,
  type InvoiceRow,
  invoicePayments,
  invoices,
  milestones,
  orgBillingProfiles,
  type PaymentTermRow,
  type ProjectRow,
  paymentTerms,
  projects,
} from "../../db/schema/index.js";
import type { TermDraft } from "./presets.js";

export type NewProfile = Omit<
  typeof orgBillingProfiles.$inferInsert,
  "id" | "orgId" | "createdAt" | "updatedAt"
>;
export type ProjectBillingValues = Partial<
  Pick<
    ProjectRow,
    | "contractValue"
    | "ppnEnabled"
    | "paymentScheme"
    | "billingName"
    | "billingAddress"
    | "billingNpwp"
    | "billingEmail"
    | "retainerAmount"
    | "retainerDay"
  >
>;
export type InvoiceWithSettled = InvoiceRow & { settled: number };

const settledSql =
  sql<number>`coalesce((select sum(${invoicePayments.amountReceived} + ${invoicePayments.pph23Withheld}) from ${invoicePayments} where ${invoicePayments.invoiceId} = ${invoices.id}), 0)::bigint`.mapWith(
    Number
  );

/** Queries only. Every query filters by `org_id`; callers check project scope first. */
export function createBillingRepository(db: Db) {
  const termWhere = (orgId: string, projectId: string, id: string) =>
    and(
      eq(paymentTerms.orgId, orgId),
      eq(paymentTerms.projectId, projectId),
      eq(paymentTerms.id, id)
    );

  const insertTerms = async (
    d: Db,
    orgId: string,
    projectId: string,
    drafts: readonly (TermDraft & { period?: string | null })[]
  ): Promise<PaymentTermRow[]> => {
    if (drafts.length === 0) return [];
    const [{ next } = { next: 0 }] = await d
      .select({
        next: sql<number>`coalesce(max(${paymentTerms.position}), -1) + 1`.mapWith(Number),
      })
      .from(paymentTerms)
      .where(and(eq(paymentTerms.orgId, orgId), eq(paymentTerms.projectId, projectId)));
    return d
      .insert(paymentTerms)
      .values(drafts.map((t, i) => ({ ...t, orgId, projectId, position: next + i })))
      .returning();
  };

  return {
    async getProfile(orgId: string): Promise<BillingProfileRow | null> {
      const [row] = await db
        .select()
        .from(orgBillingProfiles)
        .where(eq(orgBillingProfiles.orgId, orgId))
        .limit(1);
      return row ?? null;
    },

    async upsertProfile(orgId: string, values: NewProfile): Promise<BillingProfileRow> {
      const [row] = await db
        .insert(orgBillingProfiles)
        .values({ ...values, orgId })
        .onConflictDoUpdate({
          target: orgBillingProfiles.orgId,
          set: { ...values, updatedAt: new Date() },
        })
        .returning();
      return row as BillingProfileRow;
    },

    async updateProject(
      orgId: string,
      projectId: string,
      values: ProjectBillingValues
    ): Promise<void> {
      await db
        .update(projects)
        .set(values)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)));
    },

    async findProject(orgId: string, projectId: string): Promise<ProjectRow | null> {
      const [row] = await db
        .select()
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)))
        .limit(1);
      return row ?? null;
    },

    milestonesOf(orgId: string, projectId: string): Promise<{ id: string; title: string }[]> {
      return db
        .select({ id: milestones.id, title: milestones.title })
        .from(milestones)
        .where(and(eq(milestones.orgId, orgId), eq(milestones.projectId, projectId)))
        .orderBy(asc(milestones.position));
    },

    termsOf(orgId: string, projectId: string): Promise<PaymentTermRow[]> {
      return db
        .select()
        .from(paymentTerms)
        .where(and(eq(paymentTerms.orgId, orgId), eq(paymentTerms.projectId, projectId)))
        .orderBy(asc(paymentTerms.position), asc(paymentTerms.createdAt));
    },

    async findTerm(orgId: string, projectId: string, id: string): Promise<PaymentTermRow | null> {
      const [row] = await db
        .select()
        .from(paymentTerms)
        .where(termWhere(orgId, projectId, id))
        .limit(1);
      return row ?? null;
    },

    /** Any term of the org by id (triggers know only the org). */
    async findTermById(orgId: string, id: string): Promise<PaymentTermRow | null> {
      const [row] = await db
        .select()
        .from(paymentTerms)
        .where(and(eq(paymentTerms.orgId, orgId), eq(paymentTerms.id, id)))
        .limit(1);
      return row ?? null;
    },

    insertTerms: (
      orgId: string,
      projectId: string,
      drafts: readonly (TermDraft & { period?: string | null })[]
    ) => insertTerms(db, orgId, projectId, drafts),

    /** Swaps the still-scheduled terms for `drafts`, in one transaction. */
    replaceScheduledTerms(
      orgId: string,
      projectId: string,
      drafts: readonly TermDraft[]
    ): Promise<void> {
      return db.transaction(async (tx) => {
        await tx
          .delete(paymentTerms)
          .where(
            and(
              eq(paymentTerms.orgId, orgId),
              eq(paymentTerms.projectId, projectId),
              eq(paymentTerms.status, "scheduled")
            )
          );
        await insertTerms(tx as unknown as Db, orgId, projectId, drafts);
      });
    },

    async updateTerm(
      orgId: string,
      projectId: string,
      id: string,
      values: Partial<typeof paymentTerms.$inferInsert>
    ): Promise<PaymentTermRow | null> {
      const [row] = await db
        .update(paymentTerms)
        .set(values)
        .where(termWhere(orgId, projectId, id))
        .returning();
      return row ?? null;
    },

    async setTermStatus(
      orgId: string,
      id: string,
      status: PaymentTermRow["status"]
    ): Promise<void> {
      await db
        .update(paymentTerms)
        .set({ status })
        .where(and(eq(paymentTerms.orgId, orgId), eq(paymentTerms.id, id)));
    },

    async deleteTerm(orgId: string, projectId: string, id: string): Promise<boolean> {
      const rows = await db
        .delete(paymentTerms)
        .where(termWhere(orgId, projectId, id))
        .returning();
      return rows.length > 0;
    },

    /** Invoices of a project with what was settled on each; drafts only when asked. */
    invoicesOf(
      orgId: string,
      projectId: string,
      withDrafts: boolean
    ): Promise<InvoiceWithSettled[]> {
      return db
        .select({ ...getTableColumns(invoices), settled: settledSql })
        .from(invoices)
        .where(
          and(
            eq(invoices.orgId, orgId),
            eq(invoices.projectId, projectId),
            withDrafts ? undefined : ne(invoices.status, "draft")
          )
        )
        .orderBy(asc(invoices.createdAt));
    },

    async liveInvoiceIdsByTerm(orgId: string, termIds: string[]): Promise<Map<string, InvoiceRow>> {
      if (termIds.length === 0) return new Map();
      const rows = await db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.orgId, orgId),
            inArray(invoices.termId, termIds),
            ne(invoices.status, "void")
          )
        );
      return new Map(rows.map((r) => [r.termId as string, r]));
    },
  };
}

export type BillingRepository = ReturnType<typeof createBillingRepository>;
