import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { ProjectNoteRow } from "../../db/schema/index.js";
import type { ActivityRecorder } from "../activities/recorder.js";
import type { ProjectsRepository } from "../projects/repository.js";
import { MESSAGES as PROJECT_MESSAGES } from "../projects/service.js";
import type { NotesRepository } from "./repository.js";
import type { NoteItem } from "./schema.js";

export const MESSAGES = {
  notFound: PROJECT_MESSAGES.notFound,
  locked: "Catatan hanya dapat diubah oleh penulisnya dalam 24 jam",
} as const;

export const EDIT_WINDOW_MS = 24 * 60 * 60_000;

/** Business logic: no Fastify, no SQL. */
export function createNotesService(
  repo: NotesRepository,
  projects: ProjectsRepository,
  activity: ActivityRecorder
) {
  const canEdit = (caller: Caller, row: ProjectNoteRow) =>
    row.authorId === caller.userId && Date.now() - row.createdAt.getTime() < EDIT_WINDOW_MS;

  const toItem = (caller: Caller, row: ProjectNoteRow): NoteItem => ({
    id: row.id,
    author_name: row.authorName,
    author_role: row.authorRole,
    body: row.body,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    can_edit: canEdit(caller, row),
  });

  async function mustFindProject(caller: Caller, projectId: string): Promise<void> {
    if (!(await projects.findProject(caller.orgId, projectId))) {
      throw new AppError(404, MESSAGES.notFound);
    }
  }

  async function mustEditable(caller: Caller, projectId: string, id: string) {
    await mustFindProject(caller, projectId);
    const row = await repo.find(caller.orgId, projectId, id);
    if (!row) throw new AppError(404, MESSAGES.notFound);
    if (!canEdit(caller, row)) throw new AppError(422, MESSAGES.locked);
    return row;
  }

  return {
    async list(caller: Caller, projectId: string, limit: number): Promise<{ items: NoteItem[] }> {
      await mustFindProject(caller, projectId);
      const rows = await repo.list(caller.orgId, projectId, limit);
      return { items: rows.map((r) => toItem(caller, r)) };
    },

    async create(caller: Caller, projectId: string, body: string): Promise<NoteItem> {
      await mustFindProject(caller, projectId);
      const row = await repo.insert({
        orgId: caller.orgId,
        projectId,
        authorId: caller.userId,
        authorName: caller.userName,
        authorRole: caller.roleLabel,
        body,
      });
      await projects.touch(caller.orgId, projectId);
      await activity.record(caller, { projectId, type: "note_posted", isInternal: false });
      return toItem(caller, row);
    },

    async update(caller: Caller, projectId: string, id: string, body: string): Promise<NoteItem> {
      await mustEditable(caller, projectId, id);
      return toItem(caller, await repo.updateBody(caller.orgId, id, body));
    },

    async remove(caller: Caller, projectId: string, id: string): Promise<null> {
      await mustEditable(caller, projectId, id);
      await repo.remove(caller.orgId, id);
      return null;
    },
  };
}

export type NotesService = ReturnType<typeof createNotesService>;
