import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { CalendarConnectionRow } from "../../db/schema/index.js";
import type { createGoogleCalendar } from "../../integrations/google/calendar.js";
import { encryptToken, signState, verifyState } from "../../integrations/google/crypto.js";
import type { CalendarRepository } from "./repository.js";
import type { CalendarStatus, SettingsBody, SettingsOut } from "./schema.js";
import type { CalendarSettings } from "./slots.js";

export type GoogleCalendarClient = ReturnType<typeof createGoogleCalendar>;

export const MESSAGES_CALENDAR = {
  notConfigured: "Integrasi Google Calendar belum diatur",
  notConnected: "Google Calendar belum terhubung",
} as const;

export const STATE_TTL_MS = 10 * 60_000;

export const DEFAULT_SETTINGS: CalendarSettings = {
  workDays: [1, 2, 3, 4, 5, 6],
  workStart: "09:00",
  workEnd: "17:00",
  slotMinutes: 60,
  minNoticeHours: 24,
  horizonDays: 14,
};

export const settingsOf = (row: CalendarConnectionRow): CalendarSettings => ({
  workDays: row.workDays,
  workStart: row.workStart,
  workEnd: row.workEnd,
  slotMinutes: row.slotMinutes,
  minNoticeHours: row.minNoticeHours,
  horizonDays: row.horizonDays,
});

const out = (s: CalendarSettings): SettingsOut => ({
  work_days: s.workDays,
  work_start: s.workStart,
  work_end: s.workEnd,
  slot_minutes: s.slotMinutes,
  min_notice_hours: s.minNoticeHours,
  horizon_days: s.horizonDays,
});

export type CalendarServiceDeps = {
  repo: CalendarRepository;
  /** Present only when the four Google env vars are set. */
  google?: GoogleCalendarClient;
  /** base64-decoded CALENDAR_TOKEN_KEY (32 bytes); present with `google`. */
  tokenKey?: Buffer;
  now?: () => number;
};

export function createCalendarService({
  repo,
  google,
  tokenKey,
  now = Date.now,
}: CalendarServiceDeps) {
  const configured = Boolean(google && tokenKey);

  return {
    async status(caller: Caller): Promise<CalendarStatus> {
      const row = await repo.find(caller.orgId);
      return {
        configured,
        connected: Boolean(row),
        google_email: row?.googleEmail ?? null,
        last_error: row?.lastError ?? null,
        settings: out(row ? settingsOf(row) : DEFAULT_SETTINGS),
      };
    },

    connect(caller: Caller): { url: string } {
      if (!google || !tokenKey) throw new AppError(503, MESSAGES_CALENDAR.notConfigured);
      const state = signState(
        { orgId: caller.orgId, userId: caller.userId, exp: now() + STATE_TTL_MS },
        tokenKey
      );
      return { url: google.authUrl(state) };
    },

    /** Public: the signed state is the credential. Never throws; the browser gets a redirect. */
    async callback(query: {
      code?: string | undefined;
      state?: string | undefined;
      error?: string | undefined;
    }): Promise<"connected" | "error"> {
      if (!google || !tokenKey || query.error || !query.code || !query.state) return "error";
      const who = verifyState(query.state, tokenKey, now());
      if (!who) return "error";
      try {
        const { refreshToken, email } = await google.exchangeCode(query.code);
        await repo.upsert({
          orgId: who.orgId,
          googleEmail: email,
          refreshTokenEnc: encryptToken(refreshToken, tokenKey),
          connectedBy: who.userId,
        });
        return "connected";
      } catch {
        return "error";
      }
    },

    async updateSettings(caller: Caller, body: SettingsBody): Promise<SettingsOut> {
      const values = {
        workDays: [...body.work_days].sort((a, b) => a - b),
        workStart: body.work_start,
        workEnd: body.work_end,
        slotMinutes: body.slot_minutes,
        minNoticeHours: body.min_notice_hours,
        horizonDays: body.horizon_days,
      };
      if (!(await repo.updateSettings(caller.orgId, values))) {
        throw new AppError(404, MESSAGES_CALENDAR.notConnected);
      }
      return out(values);
    },

    async disconnect(caller: Caller): Promise<null> {
      if (!(await repo.remove(caller.orgId))) {
        throw new AppError(404, MESSAGES_CALENDAR.notConnected);
      }
      return null;
    },
  };
}

export type CalendarService = ReturnType<typeof createCalendarService>;
