import type { Caller } from "../../auth-context.js";
import type { ProjectNoteRow } from "../../db/schema/index.js";
import type { NoteItem } from "./schema.js";

export const EDIT_WINDOW_MS = 24 * 60 * 60_000;

export const canEditNote = (caller: Caller, row: ProjectNoteRow) =>
  row.authorId === caller.userId && Date.now() - row.createdAt.getTime() < EDIT_WINDOW_MS;

export const toNoteItem = (caller: Caller, row: ProjectNoteRow): NoteItem => ({
  id: row.id,
  author_name: row.authorName,
  author_role: row.authorRole,
  body: row.body,
  created_at: row.createdAt.toISOString(),
  updated_at: row.updatedAt.toISOString(),
  can_edit: canEditNote(caller, row),
});
