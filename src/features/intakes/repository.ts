import { createHash, randomBytes } from "node:crypto";
import { AppError } from "@mono/server-kit";
import { and, count, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import {
  activities,
  attachments,
  type IntakeAttachmentRow,
  type IntakeLinkRow,
  type IntakeRow,
  intakeAttachments,
  intakeLinks,
  intakes,
  leads,
  type ProjectRow,
} from "../../db/schema/index.js";
import { insertProjectTree, isUniqueViolation, type NewProject } from "../projects/repository.js";
import type { TemplateMilestone } from "../projects/templates.js";

/** 32 random bytes, base64url. Only the hash is stored. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const SLOT_TAKEN = "Jadwal ini baru saja terisi, pilih jadwal lain";

/** Only the slot index can be violated by an intake write; the loser of a race gets this. */
function slotTakenOnConflict(err: unknown, values: IntakeValues): never {
  if (values.meetingStart && isUniqueViolation(err)) throw new AppError(409, SLOT_TAKEN);
  throw err;
}

/** `+62812…`, `62812…` and `0812…` are the same number: match on both national spellings. */
export function phoneVariants(digits: string): string[] {
  const national = digits.replace(/^(62|0)/, "");
  return [`0${national}`, `62${national}`];
}

type IntakeValues = Partial<typeof intakes.$inferInsert>;

export type IntakeListRow = IntakeRow & {
  linkKind: IntakeLinkRow["kind"];
  linkLabel: string;
  filesCount: number;
};

export type AddFileResult =
  | { ok: true; file: IntakeAttachmentRow }
  | { ok: false; reason: "not_draft" | "too_many" };

export type ApproveInput = {
  orgId: string;
  intakeId: string;
  caller: { userId: string; userName: string; roleLabel: string };
  project: NewProject;
  plan: readonly TemplateMilestone[];
  /** Runs inside the approve transaction, after the project exists. */
  afterApprove?: (tx: Db, result: { project: ProjectRow; intake: IntakeRow }) => Promise<void>;
};

/** Kinds an org has at most one live link of. Invites are unlimited. */
export type OrgLinkKind = Exclude<IntakeLinkRow["kind"], "invite">;

/** Queries only. Every query filters by `org_id` (public lookups start from the token's hash). */
export function createIntakesRepository(db: Db) {
  const filesCount = sql<number>`(select count(*) from ${intakeAttachments} where ${intakeAttachments.intakeId} = ${intakes.id})`;

  return {
    // ---- links ------------------------------------------------------------------------------

    /** The ONLY way into the public flow: the org comes from the link, never from the caller. */
    async findLinkByHash(hash: string): Promise<IntakeLinkRow | null> {
      const [row] = await db
        .select()
        .from(intakeLinks)
        .where(eq(intakeLinks.tokenHash, hash))
        .limit(1);
      return row ?? null;
    },

    async findIntakeOfLink(orgId: string, linkId: string): Promise<IntakeRow | null> {
      const [row] = await db
        .select()
        .from(intakes)
        .where(and(eq(intakes.orgId, orgId), eq(intakes.linkId, linkId)))
        .orderBy(desc(intakes.createdAt))
        .limit(1);
      return row ?? null;
    },

    async createInvite(
      orgId: string,
      createdBy: string,
      label: string,
      prefill: IntakeValues,
      leadId: string | null = null
    ): Promise<{ link: IntakeLinkRow; intake: IntakeRow; token: string }> {
      const { token, hash } = newToken();
      return db.transaction(async (tx) => {
        const [link] = await tx
          .insert(intakeLinks)
          .values({ orgId, kind: "invite", tokenHash: hash, label, createdBy, leadId })
          .returning();
        const [intake] = await tx
          .insert(intakes)
          .values({
            ...prefill,
            orgId,
            linkId: (link as IntakeLinkRow).id,
            status: "draft",
            leadId,
          })
          .returning();
        return { link: link as IntakeLinkRow, intake: intake as IntakeRow, token };
      });
    },

    /** Revokes the org's live link of this kind (if any) and creates a new one, atomically. */
    async rotateLink(
      orgId: string,
      kind: OrgLinkKind,
      createdBy: string,
      /** Seals the raw token for showing it again; null keeps only the hash. */
      seal: (token: string) => string | null = () => null
    ): Promise<{ link: IntakeLinkRow; token: string }> {
      const { token, hash } = newToken();
      const tokenSealed = seal(token);
      return db.transaction(async (tx) => {
        await tx
          .update(intakeLinks)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(intakeLinks.orgId, orgId),
              eq(intakeLinks.kind, kind),
              isNull(intakeLinks.revokedAt)
            )
          );
        const [link] = await tx
          .insert(intakeLinks)
          .values({ orgId, kind, tokenHash: hash, tokenSealed, createdBy })
          .returning();
        return { link: link as IntakeLinkRow, token };
      });
    },

    async revokeLink(orgId: string, id: string): Promise<boolean> {
      const [row] = await db
        .select({ id: intakeLinks.id })
        .from(intakeLinks)
        .where(and(eq(intakeLinks.orgId, orgId), eq(intakeLinks.id, id)))
        .limit(1);
      if (!row) return false;
      await db
        .update(intakeLinks)
        .set({ revokedAt: new Date() })
        .where(
          and(eq(intakeLinks.orgId, orgId), eq(intakeLinks.id, id), isNull(intakeLinks.revokedAt))
        );
      return true;
    },

    async listLinks(orgId: string): Promise<{ link: IntakeLinkRow; intake: IntakeRow | null }[]> {
      const rows = await db
        .select({ link: intakeLinks, intake: intakes })
        .from(intakeLinks)
        .leftJoin(intakes, and(eq(intakes.linkId, intakeLinks.id), eq(intakes.orgId, orgId)))
        .where(and(eq(intakeLinks.orgId, orgId), eq(intakeLinks.kind, "invite")))
        .orderBy(desc(intakeLinks.createdAt), desc(intakeLinks.id))
        .limit(200);
      return rows;
    },

    async activeLink(orgId: string, kind: OrgLinkKind): Promise<IntakeLinkRow | null> {
      const [row] = await db
        .select()
        .from(intakeLinks)
        .where(
          and(
            eq(intakeLinks.orgId, orgId),
            eq(intakeLinks.kind, kind),
            isNull(intakeLinks.revokedAt)
          )
        )
        .limit(1);
      return row ?? null;
    },

    // ---- public intake writes ---------------------------------------------------------------

    /**
     * Draft save, only while still a draft; `null` when it was already submitted. The row is
     * locked so concurrent autosaves merge instead of overwriting each other: `derive` gets the
     * stored answers and returns the new values (the merged answers and the promoted columns).
     */
    async saveDraft(
      orgId: string,
      id: string,
      derive: (current: Record<string, unknown>) => IntakeValues
    ): Promise<IntakeRow | null> {
      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ answers: intakes.answers })
          .from(intakes)
          .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id), eq(intakes.status, "draft")))
          .for("update");
        if (!locked) return null;
        const [row] = await tx
          .update(intakes)
          .set({ ...derive(locked.answers), updatedAt: new Date() })
          .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id)))
          .returning();
        return row ?? null;
      });
    },

    /** draft -> submitted, once. `null` when it was not a draft. */
    async submitDraft(orgId: string, id: string, values: IntakeValues): Promise<IntakeRow | null> {
      try {
        const [row] = await db
          .update(intakes)
          .set({ ...values, status: "submitted", submittedAt: new Date() })
          .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id), eq(intakes.status, "draft")))
          .returning();
        return row ?? null;
      } catch (err) {
        return slotTakenOnConflict(err, values);
      }
    },

    async insertSubmitted(orgId: string, linkId: string, values: IntakeValues): Promise<IntakeRow> {
      try {
        const [row] = await db
          .insert(intakes)
          .values({ ...values, orgId, linkId, status: "submitted", submittedAt: new Date() })
          .returning();
        return row as IntakeRow;
      } catch (err) {
        return slotTakenOnConflict(err, values);
      }
    },

    /** A live (not rejected) intake of the org with a discovery slot still ahead, for this person. */
    async findFutureBooking(
      orgId: string,
      email: string,
      phoneDigits: string,
      now: Date
    ): Promise<IntakeRow | null> {
      const who = [
        email ? eq(intakes.contactEmail, email.toLowerCase()) : undefined,
        phoneDigits
          ? inArray(
              sql`regexp_replace(${intakes.contactPhone}, '[^0-9]', '', 'g')`,
              phoneVariants(phoneDigits)
            )
          : undefined,
      ].filter((c) => c !== undefined);
      if (who.length === 0) return null;
      const [row] = await db
        .select()
        .from(intakes)
        .where(
          and(
            eq(intakes.orgId, orgId),
            inArray(intakes.status, ["submitted", "approved"]),
            gt(intakes.meetingStart, now),
            or(...who)
          )
        )
        .orderBy(intakes.meetingStart)
        .limit(1);
      return row ?? null;
    },

    async setBooking(
      orgId: string,
      id: string,
      values: { status: "booked" | "failed"; eventId: string | null }
    ): Promise<void> {
      await db
        .update(intakes)
        .set({ bookingStatus: values.status, calendarEventId: values.eventId })
        .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id)));
    },

    /** Start times already held by submitted intakes in a window (these slots are not offered). */
    async takenSlots(orgId: string, from: Date, to: Date): Promise<Date[]> {
      const rows = await db
        .select({ at: intakes.meetingStart })
        .from(intakes)
        .where(
          and(
            eq(intakes.orgId, orgId),
            inArray(intakes.status, ["submitted", "approved"]),
            gte(intakes.meetingStart, from),
            lt(intakes.meetingStart, to)
          )
        );
      return rows.flatMap((r) => (r.at ? [r.at] : []));
    },

    // ---- files ------------------------------------------------------------------------------

    async filesOf(orgId: string, intakeId: string): Promise<IntakeAttachmentRow[]> {
      return db
        .select()
        .from(intakeAttachments)
        .where(and(eq(intakeAttachments.orgId, orgId), eq(intakeAttachments.intakeId, intakeId)))
        .orderBy(intakeAttachments.createdAt, intakeAttachments.id);
    },

    async countFiles(orgId: string, intakeId: string): Promise<number> {
      const [row] = await db
        .select({ n: count() })
        .from(intakeAttachments)
        .where(and(eq(intakeAttachments.orgId, orgId), eq(intakeAttachments.intakeId, intakeId)));
      return (row as { n: number }).n;
    },

    /** Locks the intake row so the draft check and the file cap hold under concurrent commits. */
    async addFile(
      orgId: string,
      intakeId: string,
      max: number,
      values: Omit<typeof intakeAttachments.$inferInsert, "orgId" | "intakeId">
    ): Promise<AddFileResult> {
      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ status: intakes.status })
          .from(intakes)
          .where(and(eq(intakes.orgId, orgId), eq(intakes.id, intakeId)))
          .for("update");
        if (locked?.status !== "draft") return { ok: false, reason: "not_draft" } as const;
        const [n] = await tx
          .select({ n: count() })
          .from(intakeAttachments)
          .where(eq(intakeAttachments.intakeId, intakeId));
        if ((n as { n: number }).n >= max) return { ok: false, reason: "too_many" } as const;
        const [file] = await tx
          .insert(intakeAttachments)
          .values({ ...values, orgId, intakeId })
          .returning();
        return { ok: true, file: file as IntakeAttachmentRow } as const;
      });
    },

    async findFile(
      orgId: string,
      intakeId: string,
      fileId: string
    ): Promise<IntakeAttachmentRow | null> {
      const [row] = await db
        .select()
        .from(intakeAttachments)
        .where(
          and(
            eq(intakeAttachments.orgId, orgId),
            eq(intakeAttachments.intakeId, intakeId),
            eq(intakeAttachments.id, fileId)
          )
        )
        .limit(1);
      return row ?? null;
    },

    // ---- manage reads -----------------------------------------------------------------------

    async find(
      orgId: string,
      id: string
    ): Promise<(IntakeListRow & { leadPlatform: string | null }) | null> {
      const [row] = await db
        .select({
          intake: intakes,
          linkKind: intakeLinks.kind,
          linkLabel: intakeLinks.label,
          n: filesCount,
          leadPlatform: leads.platform,
        })
        .from(intakes)
        .innerJoin(intakeLinks, eq(intakeLinks.id, intakes.linkId))
        .leftJoin(leads, and(eq(leads.id, intakes.leadId), eq(leads.orgId, intakes.orgId)))
        .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id)))
        .limit(1);
      return row
        ? {
            ...row.intake,
            linkKind: row.linkKind,
            linkLabel: row.linkLabel,
            filesCount: Number(row.n),
            leadPlatform: row.leadPlatform,
          }
        : null;
    },

    /**
     * Newest first. A draft whose link was revoked is a dead invite, so it is not listed or
     * counted; submitted/approved/rejected rows stay whatever happens to their link.
     */
    async list(
      orgId: string,
      status?: IntakeRow["status"]
    ): Promise<{ rows: IntakeListRow[]; counts: Record<IntakeRow["status"], number> }> {
      const live = sql`(${intakes.status} <> 'draft' or ${intakeLinks.revokedAt} is null)`;
      // Bookings are not discovery forms: they live on the lead, not in the Calon project list.
      const base = and(eq(intakes.orgId, orgId), live, ne(intakes.formVersion, "booking-v1"));
      const [rows, grouped] = await Promise.all([
        db
          .select({
            intake: intakes,
            linkKind: intakeLinks.kind,
            linkLabel: intakeLinks.label,
            n: filesCount,
          })
          .from(intakes)
          .innerJoin(intakeLinks, eq(intakeLinks.id, intakes.linkId))
          .where(and(base, status ? eq(intakes.status, status) : undefined))
          .orderBy(
            desc(sql`coalesce(${intakes.submittedAt}, ${intakes.createdAt})`),
            desc(intakes.id)
          )
          .limit(500),
        db
          .select({ status: intakes.status, n: count() })
          .from(intakes)
          .innerJoin(intakeLinks, eq(intakeLinks.id, intakes.linkId))
          .where(base)
          .groupBy(intakes.status),
      ]);
      const counts = { draft: 0, submitted: 0, approved: 0, rejected: 0 };
      for (const g of grouped) counts[g.status] = g.n;
      return {
        rows: rows.map((r) => ({
          ...r.intake,
          linkKind: r.linkKind,
          linkLabel: r.linkLabel,
          filesCount: Number(r.n),
        })),
        counts,
      };
    },

    async pending(orgId: string, limit: number): Promise<IntakeRow[]> {
      return db
        .select()
        .from(intakes)
        .where(and(eq(intakes.orgId, orgId), eq(intakes.status, "submitted")))
        .orderBy(desc(intakes.submittedAt), desc(intakes.id))
        .limit(limit);
    },

    // ---- decisions --------------------------------------------------------------------------

    /** submitted -> rejected. `null` when it was not submitted. */
    async reject(
      orgId: string,
      id: string,
      by: { userId: string; userName: string },
      reason: string
    ): Promise<IntakeRow | null> {
      const [row] = await db
        .update(intakes)
        .set({
          status: "rejected",
          rejectReason: reason,
          decidedBy: by.userId,
          decidedByName: by.userName,
          decidedAt: new Date(),
        })
        .where(and(eq(intakes.orgId, orgId), eq(intakes.id, id), eq(intakes.status, "submitted")))
        .returning();
      return row ?? null;
    },

    /**
     * One transaction: claim the intake (submitted -> approved), create the project with its
     * template and its generated code, copy the intake's files onto it, link the intake and record
     * the activity. Any failure rolls everything back, the intake included. `null` when the intake was not (or no longer) submitted.
     */
    async approve(input: ApproveInput): Promise<{ project: ProjectRow; intake: IntakeRow } | null> {
      const { orgId, intakeId, caller } = input;
      return db.transaction(async (tx) => {
        const [claimed] = await tx
          .update(intakes)
          .set({
            status: "approved",
            decidedBy: caller.userId,
            decidedByName: caller.userName,
            decidedAt: new Date(),
          })
          .where(
            and(eq(intakes.orgId, orgId), eq(intakes.id, intakeId), eq(intakes.status, "submitted"))
          )
          .returning();
        if (!claimed) return null;

        const project = await insertProjectTree(tx, input.project, input.plan);

        const files = await tx
          .select()
          .from(intakeAttachments)
          .where(and(eq(intakeAttachments.orgId, orgId), eq(intakeAttachments.intakeId, intakeId)));
        if (files.length > 0) {
          await tx.insert(attachments).values(
            files.map((f) => ({
              orgId,
              projectId: project.id,
              fileName: f.fileName,
              contentType: f.contentType,
              size: f.size,
              s3Key: f.s3Key,
              uploadedBy: `intake:${intakeId}`,
              uploadedByName: claimed.contactName || claimed.companyName,
              isInternal: false,
            }))
          );
        }

        const [intake] = await tx
          .update(intakes)
          .set({ projectId: project.id })
          .where(eq(intakes.id, intakeId))
          .returning();
        await tx.insert(activities).values({
          orgId,
          projectId: project.id,
          type: "project_created_from_intake",
          actorId: caller.userId,
          actorName: caller.userName,
          actorRole: caller.roleLabel,
          // Staff context: a client who is later added does not need to see where it came from.
          isInternal: true,
          payload: { intake_id: intakeId, company_name: claimed.companyName },
        });
        const result = { project, intake: intake as IntakeRow };
        await input.afterApprove?.(tx as unknown as Db, result);
        return result;
      });
    },
  };
}

export type IntakesRepository = ReturnType<typeof createIntakesRepository>;
