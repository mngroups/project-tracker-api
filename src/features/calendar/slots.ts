// Pure slot math for discovery booking. WIB is a fixed +07:00 (no DST), so we
// shift epoch ms by +7h and read the UTC getters as WIB wall-clock fields.

export type DayHours = { day: number; start: string; end: string };

export type CalendarSettings = {
  /** Working window per ISO weekday (Monday=1 … Sunday=7); a day without an entry is off. */
  dayHours: DayHours[];
  slotMinutes: number;
  minNoticeHours: number;
  horizonDays: number;
};

const WIB_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

const DAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const wibShift = (d: Date) => new Date(d.getTime() + WIB_OFFSET_MS);

/** Epoch ms of 00:00 WIB of the WIB date containing `d`. */
function wibMidnightMs(d: Date): number {
  const shifted = d.getTime() + WIB_OFFSET_MS;
  return Math.floor(shifted / DAY_MS) * DAY_MS - WIB_OFFSET_MS;
}

function parseMinutes(hhmm: string): number {
  const [h = "0", m = "0"] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

export function slotWindow(
  now: Date,
  settings: CalendarSettings
): { timeMin: Date; timeMax: Date } {
  const lastDayStart = wibMidnightMs(now) + settings.horizonDays * DAY_MS;
  return { timeMin: now, timeMax: new Date(lastDayStart + DAY_MS) };
}

export function computeSlots(input: {
  now: Date;
  settings: CalendarSettings;
  busy: { start: Date; end: Date }[];
  taken: Date[];
}): Date[] {
  const { now, settings, busy, taken } = input;
  const windows = new Map(
    settings.dayHours.map((h) => [h.day, [parseMinutes(h.start), parseMinutes(h.end)] as const])
  );
  const step = settings.slotMinutes;
  const earliest = now.getTime() + settings.minNoticeHours * 3_600_000;
  const takenSet = new Set(taken.map((t) => t.getTime()));
  const slotMs = step * MIN_MS;
  const today = wibMidnightMs(now);
  const out: Date[] = [];

  for (let i = 0; i <= settings.horizonDays; i++) {
    const dayStart = today + i * DAY_MS;
    const isoDow = wibShift(new Date(dayStart)).getUTCDay() || 7;
    const window = windows.get(isoDow);
    if (!window) continue;
    const [startMin, endMin] = window;
    for (let m = startMin; m + step <= endMin; m += step) {
      const start = dayStart + m * MIN_MS;
      const end = start + slotMs;
      if (start < earliest) continue;
      if (takenSet.has(start)) continue;
      if (busy.some((b) => b.start.getTime() < end && b.end.getTime() > start)) continue;
      out.push(new Date(start));
    }
  }
  return out;
}

export function formatWib(d: Date): string {
  const s = wibShift(d);
  const hh = String(s.getUTCHours()).padStart(2, "0");
  const mm = String(s.getUTCMinutes()).padStart(2, "0");
  return `${DAYS[s.getUTCDay()]}, ${s.getUTCDate()} ${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()} ${hh}.${mm} WIB`;
}

/** ISO 8601 in WIB with the fixed +07:00 offset, e.g. 2026-12-29T13:00:00+07:00. */
export function toWibIso(d: Date): string {
  return `${wibShift(d).toISOString().slice(0, 19)}+07:00`;
}
