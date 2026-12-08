import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { type DocType, documentLetterheads, type LetterheadRow } from "../../db/schema/index.js";
import type { LetterheadLayout } from "../billing/schema.js";

const forType = (docType: DocType | null) =>
  docType === null ? isNull(documentLetterheads.docType) : eq(documentLetterheads.docType, docType);

/** Queries only; every query filters by `org_id`. */
export function createLetterheadRepository(db: Db) {
  return {
    list(orgId: string): Promise<LetterheadRow[]> {
      return db.select().from(documentLetterheads).where(eq(documentLetterheads.orgId, orgId));
    },

    async find(orgId: string, id: string): Promise<LetterheadRow | null> {
      const [row] = await db
        .select()
        .from(documentLetterheads)
        .where(and(eq(documentLetterheads.orgId, orgId), eq(documentLetterheads.id, id)))
        .limit(1);
      return row ?? null;
    },

    /** The type's own letterhead, else the org default. */
    async forDocument(orgId: string, docType: DocType): Promise<LetterheadRow | null> {
      const rows = await this.list(orgId);
      return (
        rows.find((r) => r.docType === docType) ?? rows.find((r) => r.docType === null) ?? null
      );
    },

    /** One letterhead per org and type: a new upload replaces the row (the old object stays). */
    async upsert(
      orgId: string,
      values: {
        docType: DocType | null;
        s3Key: string;
        width: number;
        height: number;
        layout: LetterheadLayout;
        updatedBy: string;
      }
    ): Promise<LetterheadRow> {
      return db.transaction(async (tx) => {
        await tx
          .delete(documentLetterheads)
          .where(and(eq(documentLetterheads.orgId, orgId), forType(values.docType)));
        const [row] = await tx
          .insert(documentLetterheads)
          .values({ ...values, orgId })
          .returning();
        return row as LetterheadRow;
      });
    },

    async setLayout(orgId: string, id: string, layout: LetterheadLayout, updatedBy: string) {
      const [row] = await db
        .update(documentLetterheads)
        .set({ layout, updatedBy })
        .where(and(eq(documentLetterheads.orgId, orgId), eq(documentLetterheads.id, id)))
        .returning();
      return row ?? null;
    },

    async remove(orgId: string, id: string): Promise<boolean> {
      const rows = await db
        .delete(documentLetterheads)
        .where(and(eq(documentLetterheads.orgId, orgId), eq(documentLetterheads.id, id)))
        .returning();
      return rows.length > 0;
    },
  };
}

export type LetterheadRepository = ReturnType<typeof createLetterheadRepository>;
