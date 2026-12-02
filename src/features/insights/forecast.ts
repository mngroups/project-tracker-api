import type { ProjectStatus } from "../projects/schema.js";

export type Forecast =
  | { kind: "insufficient" }
  | { kind: "on_target"; date: string }
  | { kind: "late"; date: string; days_late: number; severe: boolean };

const WINDOW_DAYS = 14;
const MIN_POINTS = 7;
const SEVERE_DAYS = 7;
/** A projection this close past the target still counts as on target: the trend is noisy. */
const TOLERANCE_DAYS = 3;
const DAY_MS = 86_400_000;

const toMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((toMs(to) - toMs(from)) / DAY_MS);

export function addDays(day: string, n: number): string {
  return new Date(toMs(day) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Linear projection of when progress reaches 100 from the last 14 days of snapshots. */
export function forecast(
  points: { day: string; progress: number }[],
  targetDate: string | null,
  status: ProjectStatus
): Forecast | null {
  if (status === "completed" || status === "cancelled") return null;
  const sorted = [...points].sort((a, b) => a.day.localeCompare(b.day));
  const last = sorted.at(-1);
  if (!last) return { kind: "insufficient" };
  const recent = sorted.filter((p) => daysBetween(p.day, last.day) <= WINDOW_DAYS);
  const first = recent[0] as NonNullable<(typeof recent)[number]>;
  const span = daysBetween(first.day, last.day);
  if (recent.length < MIN_POINTS || span <= 0) return { kind: "insufficient" };
  const velocity = (last.progress - first.progress) / span;
  if (velocity <= 0) return { kind: "insufficient" };

  const date = addDays(last.day, Math.ceil((100 - last.progress) / velocity));
  if (targetDate === null || date <= addDays(targetDate, TOLERANCE_DAYS)) {
    return { kind: "on_target", date };
  }
  const daysLate = daysBetween(targetDate, date);
  return { kind: "late", date, days_late: daysLate, severe: daysLate > SEVERE_DAYS };
}
