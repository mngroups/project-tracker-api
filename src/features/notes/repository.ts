import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { type ProjectNoteRow, projectNotes } from "../../db/schema/index.js";

export function createNotesRepository(db: Db) {
  const scope = (orgId: string, projectId: string) =>
    and(eq(projectNotes.orgId, orgId), eq(projectNotes.projectId, projectId));

  return {
    /** Newest first. */
    async list(orgId: string, projectId: string, limit: number): Promise<ProjectNoteRow[]> {
      return db
        .select()
        .from(projectNotes)
        .where(scope(orgId, projectId))
        .orderBy(desc(projectNotes.createdAt), desc(projectNotes.id))
        .limit(limit);
    },

    async find(orgId: string, projectId: string, id: string): Promise<ProjectNoteRow | undefined> {
      const [row] = await db
        .select()
        .from(projectNotes)
        .where(and(scope(orgId, projectId), eq(projectNotes.id, id)));
      return row;
    },

    async insert(values: typeof projectNotes.$inferInsert): Promise<ProjectNoteRow> {
      const [row] = await db.insert(projectNotes).values(values).returning();
      return row as ProjectNoteRow;
    },

    async updateBody(orgId: string, id: string, body: string): Promise<ProjectNoteRow> {
      const [row] = await db
        .update(projectNotes)
        .set({ body })
        .where(and(eq(projectNotes.orgId, orgId), eq(projectNotes.id, id)))
        .returning();
      return row as ProjectNoteRow;
    },

    async remove(orgId: string, id: string): Promise<void> {
      await db
        .delete(projectNotes)
        .where(and(eq(projectNotes.orgId, orgId), eq(projectNotes.id, id)));
    },
  };
}

export type NotesRepository = ReturnType<typeof createNotesRepository>;
