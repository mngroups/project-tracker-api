import { AppError } from "@mono/server-kit";
import type { Caller } from "../../auth-context.js";
import type { CalendarConnectionRow } from "../../db/schema/index.js";
import type { createGoogleCalendar } from "../../integrations/google/calendar.js";
import { encryptToken, signState, verifyState } from "../../integrations/google/crypto.js";
import type { CalendarRepository } from "./repository.js";
import type { CalendarStatus, SettingsBody, SettingsOut } from "./schema.js";
import type { CalendarSettings, DayHours } from "./slots.js";

export type GoogleCalendarClient = ReturnType<typeof createGoogleCalendar>;

export const MESSAGES_CALENDAR = {
  notConfigured: "Integrasi Google Calendar belum diatur",
  notConnected: "Google Calendar belum terhubung",
} as const;

export type CallbackFailure =
  | "not_configured"
  | "bad_state"
  | "denied"
  | "exchange_failed"
  | "store_failed";
export type CallbackResult =
  | { status: "connected" }
  | { status: "error"; reason: CallbackFailure; err?: string };

export const STATE_TTL_MS = 10 * 60_000;

const sameHours = (days: number[], start: string, end: string): DayHours[] =>
  [...days].sort((a, b) => a - b).map((day) => ({ day, start, end }));

export const DEFAULT_SETTINGS: CalendarSettings = {
  dayHours: sameHours([1, 2, 3, 4, 5, 6], "09:00", "17:00"),
  slotMinutes: 60,
  minNoticeHours: 24,
  horizonDays: 14,
};

export const settingsOf = (row: CalendarConnectionRow): CalendarSettings => ({
  dayHours: row.dayHours ?? sameHours(row.workDays, row.workStart, row.workEnd),
  slotMinutes: row.slotMinutes,
  minNoticeHours: row.minNoticeHours,
  horizonDays: row.horizonDays,
});

/** The old single-window fields stay for compatibility: the earliest start and latest end. */
const out = (s: CalendarSettings): SettingsOut => ({
  work_days: s.dayHours.map((h) => h.day),
  work_start: s.dayHours.reduce((m, h) => (h.start < m ? h.start : m), "23:59"),
  work_end: s.dayHours.reduce((m, h) => (h.end > m ? h.end : m), "00:00"),
  day_hours: s.dayHours,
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

    /**
     * Public: the signed state is the credential. Never throws; the browser gets a redirect, and
     * `reason` tells the route what to log (never the code, state or tokens).
     */
    async callback(query: {
      code?: string | undefined;
      state?: string | undefined;
      error?: string | undefined;
    }): Promise<CallbackResult> {
      if (!google || !tokenKey) return { status: "error", reason: "not_configured" };
      if (query.error) return { status: "error", reason: "denied" };
      if (!query.code || !query.state) return { status: "error", reason: "bad_state" };
      const who = verifyState(query.state, tokenKey, now());
      if (!who) return { status: "error", reason: "bad_state" };
      let exchanged: { refreshToken: string; email: string };
      try {
        exchanged = await google.exchangeCode(query.code);
      } catch (err) {
        return { status: "error", reason: "exchange_failed", err: (err as Error).name };
      }
      try {
        await repo.upsert({
          orgId: who.orgId,
          googleEmail: exchanged.email,
          refreshTokenEnc: encryptToken(exchanged.refreshToken, tokenKey),
          connectedBy: who.userId,
        });
      } catch (err) {
        return { status: "error", reason: "store_failed", err: (err as Error).name };
      }
      return { status: "connected" };
    },

    async updateSettings(caller: Caller, body: SettingsBody): Promise<SettingsOut> {
      const dayHours = body.day_hours
        ? [...body.day_hours].sort((a, b) => a.day - b.day)
        : sameHours(body.work_days ?? [], body.work_start ?? "", body.work_end ?? "");
      const legacy = out({ ...DEFAULT_SETTINGS, dayHours });
      const values = {
        dayHours,
        workDays: legacy.work_days,
        workStart: legacy.work_start,
        workEnd: legacy.work_end,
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
