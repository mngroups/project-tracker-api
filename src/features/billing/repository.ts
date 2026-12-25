import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  isNull,
  lt,
  lte,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type BillingProfileRow,
  type InvoiceItemRow,
  type InvoicePaymentRow,
  type InvoiceRow,
  invoiceItems,
  invoicePayments,
  invoices,
  milestones,
  orgBillingProfiles,
  type PaymentTermRow,
  type ProjectRow,
  paymentTerms,
  projects,
} from "../../db/schema/index.js";
import { nextNumber } from "../documents/numbering.js";
import { isUniqueViolation } from "../projects/repository.js";
import { type ScopeCaller, visibleProjects } from "../projects/scope.js";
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
    | "pph23Enabled"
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
export type NewInvoice = Omit<
  typeof invoices.$inferInsert,
  "id" | "orgId" | "createdAt" | "updatedAt"
>;
export type NewItem = { description: string; qty: number; unitPrice: number; amount: number };
export type NewPayment = Omit<
  typeof invoicePayments.$inferInsert,
  "id" | "orgId" | "invoiceId" | "createdAt"
>;

export type PaymentSlip = Pick<
  InvoicePaymentRow,
  "pph23SlipReceivedAt" | "pph23SlipMarkedBy" | "pph23SlipAttachmentId"
>;
export type SlipFilter = {
  missingOnly: boolean;
  /** `paid_on` range: `from` included, `before` excluded. */
  from?: string;
  before?: string;
  offset: number;
  limit: number;
};

// Fully qualified: in a single-table select Drizzle prints `${invoices.id}` as a bare "id",
// which inside this subquery would bind to invoice_payments.id.
const settledSql =
  sql<number>`coalesce((select sum(p.amount_received + p.pph23_withheld) from invoice_payments p where p.invoice_id = "invoices"."id" and p.deleted_at is null), 0)::bigint`.mapWith(
    Number
  );

async function insertItems(
  d: Db,
  orgId: string,
  invoiceId: string,
  items: NewItem[]
): Promise<void> {
  if (items.length === 0) return;
  await d
    .insert(invoiceItems)
    .values(items.map((it, position) => ({ ...it, orgId, invoiceId, position })));
}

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

  const selectPayments = (
    orgId: string,
    invoiceId: string,
    extra?: SQL
  ): Promise<InvoicePaymentRow[]> =>
    db
      .select()
      .from(invoicePayments)
      .where(and(eq(invoicePayments.orgId, orgId), eq(invoicePayments.invoiceId, invoiceId), extra))
      .orderBy(asc(invoicePayments.paidOn), asc(invoicePayments.createdAt));

  const paymentWhere = (orgId: string, invoiceId: string, id: string) =>
    and(
      eq(invoicePayments.orgId, orgId),
      eq(invoicePayments.invoiceId, invoiceId),
      eq(invoicePayments.id, id)
    );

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

    /** Like the projects repository's `findProject`, but archived projects are found too. */
    async findProjectWithArchived(
      caller: ScopeCaller & { orgId: string },
      projectId: string
    ): Promise<ProjectRow | null> {
      const [row] = await db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.orgId, caller.orgId),
            eq(projects.id, projectId),
            visibleProjects(caller, projects.id)
          )
        )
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

    /**
     * Inserts a draft with its items and marks its term invoiced, atomically. Null when the term
     * already has a live invoice (the partial unique index refuses it).
     */
    async insertDraft(
      orgId: string,
      values: NewInvoice,
      items: NewItem[]
    ): Promise<InvoiceRow | null> {
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(invoices)
            .values({ ...values, orgId })
            .returning();
          const inv = row as InvoiceRow;
          await insertItems(tx as unknown as Db, orgId, inv.id, items);
          if (values.termId) {
            await tx
              .update(paymentTerms)
              .set({ status: "invoiced" })
              .where(and(eq(paymentTerms.orgId, orgId), eq(paymentTerms.id, values.termId)));
          }
          return inv;
        });
      } catch (err) {
        if (isUniqueViolation(err)) return null;
        throw err;
      }
    },

    async findInvoice(orgId: string, id: string): Promise<InvoiceRow | null> {
      const [row] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.orgId, orgId), eq(invoices.id, id)))
        .limit(1);
      return row ?? null;
    },

    itemsOf(orgId: string, invoiceId: string): Promise<InvoiceItemRow[]> {
      return db
        .select()
        .from(invoiceItems)
        .where(and(eq(invoiceItems.orgId, orgId), eq(invoiceItems.invoiceId, invoiceId)))
        .orderBy(asc(invoiceItems.position));
    },

    /** The payments that count: soft-deleted rows are left out. */
    paymentsOf: (orgId: string, invoiceId: string): Promise<InvoicePaymentRow[]> =>
      selectPayments(orgId, invoiceId, isNull(invoicePayments.deletedAt)),

    /** Every payment row, soft-deleted ones included, for display. */
    allPaymentsOf: (orgId: string, invoiceId: string): Promise<InvoicePaymentRow[]> =>
      selectPayments(orgId, invoiceId),

    /** Updates an invoice only while it still has status `from` (guards concurrent edits). */
    async updateInvoice(
      orgId: string,
      id: string,
      from: InvoiceRow["status"],
      values: Partial<NewInvoice>,
      items?: NewItem[]
    ): Promise<InvoiceRow | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(invoices)
          .set(values)
          .where(and(eq(invoices.orgId, orgId), eq(invoices.id, id), eq(invoices.status, from)))
          .returning();
        if (row && items) {
          await tx
            .delete(invoiceItems)
            .where(and(eq(invoiceItems.orgId, orgId), eq(invoiceItems.invoiceId, id)));
          await insertItems(tx as unknown as Db, orgId, id, items);
        }
        return row ?? null;
      });
    },

    /** Numbers and issues a draft in one transaction; null when it is no longer a draft. */
    issueInvoice(
      orgId: string,
      id: string,
      prefix: string,
      values: Partial<NewInvoice> & { issueDate: string }
    ): Promise<InvoiceRow | null> {
      return db.transaction(async (tx) => {
        const draft = and(
          eq(invoices.orgId, orgId),
          eq(invoices.id, id),
          eq(invoices.status, "draft")
        );
        // Lock the draft first: a concurrent issue then waits and finds it no longer a draft.
        const [locked] = await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(draft)
          .for("update");
        if (!locked) return null;
        const number = await nextNumber(
          tx as unknown as Db,
          orgId,
          "invoice",
          prefix,
          values.issueDate
        );
        const [row] = await tx
          .update(invoices)
          .set({ ...values, number, status: "issued" })
          .where(draft)
          .returning();
        return row ?? null;
      });
    },

    /** Scheduled terms of a project with one trigger, or linked to one milestone. */
    scheduledTerms(
      orgId: string,
      where: { projectId: string; trigger: PaymentTermRow["trigger"] } | { milestoneId: string }
    ): Promise<PaymentTermRow[]> {
      return db
        .select()
        .from(paymentTerms)
        .where(
          and(
            eq(paymentTerms.orgId, orgId),
            eq(paymentTerms.status, "scheduled"),
            "milestoneId" in where
              ? eq(paymentTerms.milestoneId, where.milestoneId)
              : and(
                  eq(paymentTerms.projectId, where.projectId),
                  eq(paymentTerms.trigger, where.trigger)
                )
          )
        );
    },

    /** Every org's scheduled `date` terms due on or before `today` (cron). */
    dueDateTerms(today: string): Promise<{ orgId: string; id: string }[]> {
      return db
        .select({ orgId: paymentTerms.orgId, id: paymentTerms.id })
        .from(paymentTerms)
        .innerJoin(projects, eq(projects.id, paymentTerms.projectId))
        .where(
          and(
            eq(paymentTerms.status, "scheduled"),
            eq(paymentTerms.trigger, "date"),
            lte(paymentTerms.dueOn, today),
            isNull(projects.archivedAt)
          )
        );
    },

    /** Running retainer projects whose billing day has come this month (cron). */
    retainerProjectsDue(dayOfMonth: number): Promise<{ orgId: string; id: string }[]> {
      return db
        .select({ orgId: projects.orgId, id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.paymentScheme, "retainer"),
            eq(projects.status, "in_progress"),
            lte(projects.retainerDay, dayOfMonth),
            isNull(projects.archivedAt)
          )
        );
    },

    async insertPayment(orgId: string, invoiceId: string, values: NewPayment): Promise<void> {
      await db.insert(invoicePayments).values({ ...values, orgId, invoiceId });
    },

    /** Hard delete, for manual payments only: an online payment's row is never removed. */
    async deletePayment(orgId: string, invoiceId: string, id: string): Promise<boolean> {
      const rows = await db
        .delete(invoicePayments)
        .where(and(paymentWhere(orgId, invoiceId, id), eq(invoicePayments.source, "manual")))
        .returning();
      return rows.length > 0;
    },

    /** False when the payment is already soft-deleted. */
    async softDeletePayment(
      orgId: string,
      invoiceId: string,
      id: string,
      deletion: { deletedBy: string; deleteReason: string }
    ): Promise<boolean> {
      const rows = await db
        .update(invoicePayments)
        .set({ ...deletion, deletedAt: new Date() })
        .where(and(paymentWhere(orgId, invoiceId, id), isNull(invoicePayments.deletedAt)))
        .returning();
      return rows.length > 0;
    },

    async setPaymentSlip(
      orgId: string,
      invoiceId: string,
      id: string,
      slip: PaymentSlip
    ): Promise<void> {
      await db
        .update(invoicePayments)
        .set(slip)
        .where(paymentWhere(orgId, invoiceId, id));
    },

    /**
     * Payments that withheld PPh 23, newest first, soft-deleted ones left out. Archived projects
     * are included: every withholding is still to be claimed as tax credit.
     */
    async listSlips(caller: ScopeCaller & { orgId: string }, f: SlipFilter) {
      const where = and(
        eq(invoicePayments.orgId, caller.orgId),
        gt(invoicePayments.pph23Withheld, 0),
        isNull(invoicePayments.deletedAt),
        f.missingOnly ? isNull(invoicePayments.pph23SlipReceivedAt) : undefined,
        f.from ? gte(invoicePayments.paidOn, f.from) : undefined,
        f.before ? lt(invoicePayments.paidOn, f.before) : undefined,
        visibleProjects(caller, projects.id)
      );
      const [rows, [total]] = await Promise.all([
        db
          .select({
            payment: invoicePayments,
            invoice: invoices,
            projectName: projects.name,
            projectArchivedAt: projects.archivedAt,
            billingName: projects.billingName,
          })
          .from(invoicePayments)
          .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
          .innerJoin(projects, eq(projects.id, invoices.projectId))
          .where(where)
          .orderBy(
            desc(invoicePayments.paidOn),
            desc(invoicePayments.createdAt),
            desc(invoicePayments.id)
          )
          .offset(f.offset)
          .limit(f.limit),
        db
          .select({ n: count() })
          .from(invoicePayments)
          .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
          .innerJoin(projects, eq(projects.id, invoices.projectId))
          .where(where),
      ]);
      return { rows, total: total?.n ?? 0 };
    },

    /** Revokes the pay link: the token derives from the version, so its hash goes too. */
    async bumpPayLinkVersion(orgId: string, id: string): Promise<InvoiceRow | null> {
      const [row] = await db
        .update(invoices)
        .set({ payLinkVersion: sql`${invoices.payLinkVersion} + 1`, payTokenHash: null })
        .where(and(eq(invoices.orgId, orgId), eq(invoices.id, id)))
        .returning();
      return row ?? null;
    },

    /**
     * A payment status, only while the invoice is not void: a void committed meanwhile wins.
     * Null when it is void (or not this org's).
     */
    async setPaymentStatus(
      orgId: string,
      id: string,
      status: "issued" | "partially_paid" | "paid"
    ): Promise<InvoiceRow | null> {
      const [row] = await db
        .update(invoices)
        .set({ status })
        .where(and(eq(invoices.orgId, orgId), eq(invoices.id, id), ne(invoices.status, "void")))
        .returning();
      return row ?? null;
    },

    async setInvoiceStatus(
      orgId: string,
      id: string,
      values: Partial<NewInvoice>
    ): Promise<InvoiceRow | null> {
      const [row] = await db
        .update(invoices)
        .set(values)
        .where(and(eq(invoices.orgId, orgId), eq(invoices.id, id)))
        .returning();
      return row ?? null;
    },
  };
}

export type BillingRepository = ReturnType<typeof createBillingRepository>;
