import type { ActivityRow } from "../../db/schema/index.js";
import type { ActivityItem } from "./schema.js";

export const GROUP_WINDOW_MS = 60 * 60_000;

export type GroupedActivity = Omit<ActivityItem, "is_new">;

const child = (r: ActivityRow) => ({
  id: r.id,
  payload: r.payload as Record<string, unknown>,
  created_at: r.createdAt.toISOString(),
});

/**
 * Merges consecutive `task_completed` rows (newest first) by the same actor in the same
 * milestone, within 60 minutes of the group's newest row. Other types never merge.
 */
export function groupActivities(rows: ActivityRow[]): GroupedActivity[] {
  const out: GroupedActivity[] = [];
  let head: ActivityRow | null = null;
  for (const r of rows) {
    const last = out[out.length - 1];
    if (
      head &&
      last &&
      r.type === "task_completed" &&
      head.type === "task_completed" &&
      r.actorId === head.actorId &&
      r.milestoneId === head.milestoneId &&
      head.createdAt.getTime() - r.createdAt.getTime() <= GROUP_WINDOW_MS
    ) {
      last.children.push(child(r));
      last.count += 1;
      continue;
    }
    head = r;
    out.push({
      id: r.id,
      type: r.type,
      actor_id: r.actorId,
      actor_name: r.actorName,
      actor_role: r.actorRole,
      created_at: r.createdAt.toISOString(),
      milestone_id: r.milestoneId,
      payload: r.payload as Record<string, unknown>,
      count: 1,
      children: r.type === "task_completed" ? [child(r)] : [],
    });
  }
  return out;
}
