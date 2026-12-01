import type { Db } from "../../db/client.js";
import { activities } from "../../db/schema/index.js";

export function createActivitiesRepository(db: Db) {
  return {
    async insert(values: typeof activities.$inferInsert): Promise<void> {
      await db.insert(activities).values(values);
    },
  };
}

export type ActivitiesRepository = ReturnType<typeof createActivitiesRepository>;
