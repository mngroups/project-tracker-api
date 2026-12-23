import { eq } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { type CalendarConnectionRow, calendarConnections } from "../../db/schema/index.js";

export type SettingsValues = Pick<
  CalendarConnectionRow,
  | "workDays"
  | "dayHours"
  | "workStart"
  | "workEnd"
  | "slotMinutes"
  | "minNoticeHours"
  | "horizonDays"
>;

export function createCalendarRepository(db: Db) {
  return {
    async find(orgId: string): Promise<CalendarConnectionRow | null> {
      const [row] = await db
        .select()
        .from(calendarConnections)
        .where(eq(calendarConnections.orgId, orgId))
        .limit(1);
      return row ?? null;
    },

    /** Reconnecting replaces the token and email but keeps the working hours. */
    async upsert(input: {
      orgId: string;
      googleEmail: string;
      refreshTokenEnc: string;
      connectedBy: string;
    }): Promise<void> {
      const now = new Date();
      await db
        .insert(calendarConnections)
        .values({ ...input, lastError: null })
        .onConflictDoUpdate({
          target: calendarConnections.orgId,
          set: {
            googleEmail: input.googleEmail,
            refreshTokenEnc: input.refreshTokenEnc,
            connectedBy: input.connectedBy,
            connectedAt: now,
            lastError: null,
            updatedAt: now,
          },
        });
    },

    /** The last Google failure shown on the connection (null clears it). */
    async setLastError(orgId: string, message: string | null): Promise<void> {
      await db
        .update(calendarConnections)
        .set({ lastError: message })
        .where(eq(calendarConnections.orgId, orgId));
    },

    async updateSettings(orgId: string, values: SettingsValues): Promise<boolean> {
      const rows = await db
        .update(calendarConnections)
        .set(values)
        .where(eq(calendarConnections.orgId, orgId))
        .returning({ id: calendarConnections.id });
      return rows.length > 0;
    },

    async remove(orgId: string): Promise<boolean> {
      const rows = await db
        .delete(calendarConnections)
        .where(eq(calendarConnections.orgId, orgId))
        .returning({ id: calendarConnections.id });
      return rows.length > 0;
    },
  };
}

export type CalendarRepository = ReturnType<typeof createCalendarRepository>;
