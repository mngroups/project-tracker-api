import type { IntakeRow } from "../../db/schema/index.js";
import { GoogleCalendarError } from "../../integrations/google/calendar.js";
import { decryptToken } from "../../integrations/google/crypto.js";
import { DISCOVERY_V2 } from "../intakes/forms/discovery-v2.js";
import type { IntakesRepository } from "../intakes/repository.js";
import type { CalendarRepository } from "./repository.js";
import { type GoogleCalendarClient, settingsOf } from "./service.js";
import { computeSlots, slotWindow } from "./slots.js";

export const MESSAGES_BOOKING = {
  revoked: "Akses Google Calendar dicabut, hubungkan ulang",
  unreachable: "Google Calendar tidak bisa dihubungi",
} as const;

export type Booking = {
  /** `access` is the token fetched for the lookup; pass it to `book` to skip a second refresh. */
  freeSlots(orgId: string): Promise<{
    available: boolean;
    slotMinutes: number;
    slots: Date[];
    access?: string;
  }>;
  /** Creates the Calendar event. Throws `GoogleCalendarError`; `null` when there is no connection. */
  book(orgId: string, intake: IntakeRow, access?: string): Promise<{ eventId: string } | null>;
  markError(orgId: string, message: string): Promise<void>;
};

export const errorCopy = (err: unknown) =>
  err instanceof GoogleCalendarError && err.kind === "revoked"
    ? MESSAGES_BOOKING.revoked
    : MESSAGES_BOOKING.unreachable;

const MEDIA = new Map(
  DISCOVERY_V2.steps
    .flatMap((s) => s.questions)
    .find((q) => q.id === "meeting_media")
    ?.options?.map((o) => [o.value, o.label] as const) ?? []
);

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function createBooking(deps: {
  calendar: CalendarRepository;
  intakes: Pick<IntakesRepository, "takenSlots">;
  google: GoogleCalendarClient;
  tokenKey: Buffer;
  appUrl: string;
  now?: () => Date;
}): Booking {
  const { calendar, google, tokenKey } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    async freeSlots(orgId) {
      const row = await calendar.find(orgId);
      if (!row) return { available: false, slotMinutes: 0, slots: [] };
      const settings = settingsOf(row);
      const at = now();
      const { timeMin, timeMax } = slotWindow(at, settings);
      try {
        const access = await google.accessToken(decryptToken(row.refreshTokenEnc, tokenKey));
        const busy = await google.freeBusy(access, row.calendarId, timeMin, timeMax);
        const taken = await deps.intakes.takenSlots(orgId, timeMin, timeMax);
        if (row.lastError) await calendar.setLastError(orgId, null);
        return {
          available: true,
          slotMinutes: settings.slotMinutes,
          slots: computeSlots({ now: at, settings, busy, taken }),
          access,
        };
      } catch (err) {
        await calendar.setLastError(orgId, errorCopy(err));
        return { available: false, slotMinutes: settings.slotMinutes, slots: [] };
      }
    },

    async book(orgId, intake, token) {
      const row = await calendar.find(orgId);
      if (!row || !intake.meetingStart || !intake.meetingEnd) return null;
      const a = intake.answers;
      const media = str(a.meeting_media);
      const access =
        token ?? (await google.accessToken(decryptToken(row.refreshTokenEnc, tokenKey)));
      const event = await google.insertEvent(access, row.calendarId, {
        summary: `Discovery: ${intake.companyName || intake.contactName}`,
        description: [
          `Kontak: ${intake.contactName}`,
          `WhatsApp: ${str(a.whatsapp)}`,
          `Email: ${intake.contactEmail}`,
          `Media: ${MEDIA.get(media) ?? media}`,
          `Calon project: ${deps.appUrl}/calon-project/${intake.id}`,
        ].join("\n"),
        start: intake.meetingStart,
        end: intake.meetingEnd,
        ...(intake.contactEmail && { attendeeEmail: intake.contactEmail }),
        meet: media === "google_meet",
        requestId: intake.id,
      });
      return { eventId: event.id };
    },

    async markError(orgId, message) {
      await calendar.setLastError(orgId, message);
    },
  };
}
