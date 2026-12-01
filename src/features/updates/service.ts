import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { WeeklyUpdateRow } from "../../db/schema/index.js";
import { addDays } from "../insights/forecast.js";
import { toNoteItem } from "../notes/item.js";
import type { ProjectsRepository } from "../projects/repository.js";
import { MESSAGES } from "../projects/service.js";
import { type WeeklySummary, witaStart } from "./generator.js";
import type { UpdatesRepository } from "./repository.js";
import type { WeeklyUpdateItem } from "./schema.js";

/** Business logic: no Fastify, no SQL. */
export function createUpdatesService(repo: UpdatesRepository, projects: ProjectsRepository) {
  /** Latest update per project with that week's notes joined in, as the caller may see it. */
  async function latestMap(
    caller: Caller,
    projectIds: string[]
  ): Promise<Map<string, WeeklyUpdateItem>> {
    const latest = await repo.latestFor(caller.orgId, projectIds);
    const rows = [...latest.values()];
    if (rows.length === 0) return new Map();
    const starts = rows.map((r) => r.weekStart).sort();
    const notes = await repo.notesBetween(
      caller.orgId,
      rows.map((r) => r.projectId),
      witaStart(starts[0] as string),
      witaStart(addDays(starts.at(-1) as string, 7))
    );
    const present = (row: WeeklyUpdateRow): WeeklyUpdateItem => {
      const from = witaStart(row.weekStart).getTime();
      const to = witaStart(addDays(row.weekStart, 7)).getTime();
      return {
        week_start: row.weekStart,
        summary: (caller.canSeeInternal ? row.summaryInternal : row.summaryClient) as WeeklySummary,
        notes: notes
          .filter(
            (n) =>
              n.projectId === row.projectId &&
              n.createdAt.getTime() >= from &&
              n.createdAt.getTime() < to
          )
          .map((n) => toNoteItem(caller, n)),
      };
    };
    return new Map(rows.map((r) => [r.projectId, present(r)]));
  }

  return {
    latestMap,

    async latest(caller: Caller, projectId: string): Promise<WeeklyUpdateItem | null> {
      if (!(await projects.findProject(caller.orgId, projectId))) {
        throw new AppError(404, MESSAGES.notFound);
      }
      return (await latestMap(caller, [projectId])).get(projectId) ?? null;
    },
  };
}

export type UpdatesService = ReturnType<typeof createUpdatesService>;
