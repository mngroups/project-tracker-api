import { and, desc, eq, ilike, inArray, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  type IntakeLinkRow,
  type IntakeRow,
  intakeLinks,
  intakes,
  type LeadActivityRow,
  type LeadRow,
  leadActivities,
  leads,
  projects,
} from "../../db/schema/index.js";
import { phoneVariants } from "../intakes/repository.js";

export type NewLead = typeof leads.$inferInsert;
export type NewLeadActivity = typeof leadActivities.$inferInsert;
export type LeadPatch = Partial<
  Omit<typeof leads.$inferInsert, "id" | "orgId" | "createdBy" | "createdAt">
>;

export const CLOSED_STAGES = ["won", "lost"] as const;

/** Today on the business's clock (WIB), as `YYYY-MM-DD`: follow-ups are due by that date. */
const todayWib = sql`(now() at time zone 'Asia/Jakarta')::date`;

export type LeadListRow = LeadRow & { due: boolean };

export type LeadFilters = {
  stage?: LeadRow["stage"];
  ownerId?: string;
  due?: boolean;
  q?: string;
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Queries only. Every query filters by `org_id`. `db` may be a transaction. */
export function createLeadsRepository(db: Db) {
  const dueExpr = sql<boolean>`(${leads.nextFollowUpOn} is not null and ${leads.nextFollowUpOn} <= ${todayWib} and ${leads.stage} not in ('won', 'lost'))`;

  return {
    async insertLead(values: NewLead): Promise<LeadRow> {
      const [row] = await db.insert(leads).values(values).returning();
      return row as LeadRow;
    },

    /** `null` when the lead is not in this org. */
    async updateLead(orgId: string, id: string, patch: LeadPatch): Promise<LeadRow | null> {
      const [row] = await db
        .update(leads)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(leads.orgId, orgId), eq(leads.id, id)))
        .returning();
      return row ?? null;
    },

    async insertActivity(values: NewLeadActivity): Promise<LeadActivityRow> {
      const [row] = await db.insert(leadActivities).values(values).returning();
      return row as LeadActivityRow;
    },

    /**
     * The most recently updated lead still in the pipeline (not won or lost) with this email (any case) or this
     * WhatsApp number (any of `+62`/`62`/`0`). `null` when neither is given or nothing matches.
     */
    async findOpenLeadByContact(
      orgId: string,
      emailAddress: string,
      whatsapp: string
    ): Promise<LeadRow | null> {
      return findByContact(db, orgId, emailAddress, whatsapp, "open");
    },

    /** The most recently updated won or lost lead with this email or WhatsApp, for a returning person. */
    async findClosedLeadByContact(
      orgId: string,
      emailAddress: string,
      whatsapp: string
    ): Promise<LeadRow | null> {
      return findByContact(db, orgId, emailAddress, whatsapp, "closed");
    },

    /** An intake with the kind of its link, for the hooks. */
    async findIntake(
      orgId: string,
      id: string
    ): Promise<(IntakeRow & { linkKind: IntakeLinkRow["kind"] }) | null> {
      const [row] = await db
        .select({ intake: intakes, linkKind: intakeLinks.kind })
        .from(intakes)
        .innerJoin(intakeLinks, eq(intakeLinks.id, intakes.linkId))
        .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id)))
        .limit(1);
      return row ? { ...row.intake, linkKind: row.linkKind } : null;
    },

    async linkIntake(orgId: string, intakeId: string, leadId: string): Promise<void> {
      await db
        .update(intakes)
        .set({ leadId })
        .where(and(eq(intakes.orgId, orgId), eq(intakes.id, intakeId)));
    },

    async find(orgId: string, id: string): Promise<LeadListRow | null> {
      const [row] = await db
        .select({ lead: leads, due: dueExpr })
        .from(leads)
        .where(and(eq(leads.orgId, orgId), eq(leads.id, id)))
        .limit(1);
      return row ? { ...row.lead, due: Boolean(row.due) } : null;
    },

    /** Due leads first, then the most recently touched. */
    async list(orgId: string, f: LeadFilters, limit = 200): Promise<LeadListRow[]> {
      const like = f.q ? `%${escapeLike(f.q)}%` : null;
      const rows = await db
        .select({ lead: leads, due: dueExpr })
        .from(leads)
        .where(
          and(
            eq(leads.orgId, orgId),
            f.stage ? eq(leads.stage, f.stage) : undefined,
            f.ownerId ? eq(leads.ownerId, f.ownerId) : undefined,
            f.due ? dueExpr : undefined,
            like
              ? or(
                  ilike(leads.name, like),
                  ilike(leads.businessName, like),
                  ilike(leads.email, like),
                  ilike(leads.whatsapp, like)
                )
              : undefined
          )
        )
        .orderBy(desc(dueExpr), desc(leads.updatedAt), desc(leads.id))
        .limit(limit);
      return rows.map((r) => ({ ...r.lead, due: Boolean(r.due) }));
    },

    /** Newest first. */
    async activities(orgId: string, leadId: string): Promise<LeadActivityRow[]> {
      return db
        .select()
        .from(leadActivities)
        .where(and(eq(leadActivities.orgId, orgId), eq(leadActivities.leadId, leadId)))
        .orderBy(desc(leadActivities.createdAt), desc(leadActivities.id));
    },

    async intakesOf(orgId: string, leadId: string): Promise<IntakeRow[]> {
      return db
        .select()
        .from(intakes)
        .where(and(eq(intakes.orgId, orgId), eq(intakes.leadId, leadId)))
        .orderBy(desc(intakes.createdAt), desc(intakes.id));
    },

    async projectCode(orgId: string, projectId: string): Promise<string | null> {
      const [row] = await db
        .select({ code: projects.code })
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)))
        .limit(1);
      return row?.code ?? null;
    },
  };
}

export type LeadsRepository = ReturnType<typeof createLeadsRepository>;

/**
 * The most recently updated lead with this email (any case) or this WhatsApp number (any of `+62`/`62`/`0`),
 * either still in the pipeline ("open") or won/lost ("closed"). `null` when neither is given or nothing matches.
 */
async function findByContact(
  db: Db,
  orgId: string,
  emailAddress: string,
  whatsapp: string,
  state: "open" | "closed"
): Promise<LeadRow | null> {
  const mail = emailAddress.trim().toLowerCase();
  const digits = whatsapp.replace(/\D/g, "");
  const matches: SQL[] = [];
  if (mail) matches.push(sql`lower(${leads.email}) = ${mail}`);
  if (digits) {
    matches.push(
      inArray(sql<string>`regexp_replace(${leads.whatsapp}, '\\D', '', 'g')`, phoneVariants(digits))
    );
  }
  if (matches.length === 0) return null;
  const stage =
    state === "open"
      ? notInArray(leads.stage, [...CLOSED_STAGES])
      : inArray(leads.stage, [...CLOSED_STAGES]);
  const [row] = await db
    .select()
    .from(leads)
    .where(and(eq(leads.orgId, orgId), stage, or(...matches)))
    .orderBy(desc(leads.updatedAt), desc(leads.id))
    .limit(1);
  return row ?? null;
}
