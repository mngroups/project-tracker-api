import { describe, expect, it } from "vitest";
import { type CalendarSettings, computeSlots, formatWib, slotWindow } from "../slots.js";

const now = new Date("2026-12-28T08:00:00+07:00"); // Monday
const defaults: CalendarSettings = {
  dayHours: [1, 2, 3, 4, 5, 6].map((day) => ({ day, start: "09:00", end: "17:00" })),
  slotMinutes: 60,
  minNoticeHours: 24,
  horizonDays: 14,
};
const iso = (ds: Date[]) => ds.map((d) => d.toISOString());
const at = (s: string) => new Date(s).toISOString();

describe("computeSlots", () => {
  it("starts Tuesday 09:00 with default notice, nothing earlier", () => {
    const slots = computeSlots({ now, settings: defaults, busy: [], taken: [] });
    expect(slots[0]?.toISOString()).toBe(at("2026-12-29T09:00:00+07:00"));
    expect(iso(slots)).not.toContain(at("2026-12-28T16:00:00+07:00"));
    expect(slots[0]?.getTime()).toBeGreaterThanOrEqual(now.getTime() + 24 * 3_600_000);
  });

  it("never offers Sunday", () => {
    const slots = computeSlots({ now, settings: defaults, busy: [], taken: [] });
    expect(iso(slots)).not.toContain(at("2027-01-03T09:00:00+07:00"));
    expect(slots.some((s) => s.toISOString().startsWith("2027-01-03"))).toBe(false);
  });

  it("busy 13:30-14:00 removes only the 13:00 slot", () => {
    const busy = [
      {
        start: new Date("2026-12-29T13:30:00+07:00"),
        end: new Date("2026-12-29T14:00:00+07:00"),
      },
    ];
    const got = iso(computeSlots({ now, settings: defaults, busy, taken: [] }));
    expect(got).not.toContain(at("2026-12-29T13:00:00+07:00"));
    expect(got).toContain(at("2026-12-29T12:00:00+07:00"));
    expect(got).toContain(at("2026-12-29T14:00:00+07:00"));
  });

  it("90-minute slots over 09:00-17:00 end by 17:00", () => {
    const slots = computeSlots({
      now,
      settings: { ...defaults, slotMinutes: 90 },
      busy: [],
      taken: [],
    });
    const tue = iso(slots.filter((s) => s.toISOString().startsWith("2026-12-29")));
    expect(tue).toEqual(
      ["09:00", "10:30", "12:00", "13:30", "15:00"].map((t) => at(`2026-12-29T${t}:00+07:00`))
    );
  });

  it("removes a taken start", () => {
    const taken = [new Date("2026-12-29T10:00:00+07:00")];
    const got = iso(computeSlots({ now, settings: defaults, busy: [], taken }));
    expect(got).not.toContain(at("2026-12-29T10:00:00+07:00"));
    expect(got).toContain(at("2026-12-29T11:00:00+07:00"));
  });

  it("cuts at today + 14 days (WIB date)", () => {
    const slots = computeSlots({ now, settings: defaults, busy: [], taken: [] });
    const last = slots.at(-1);
    expect(last?.toISOString()).toBe(at("2027-01-11T16:00:00+07:00"));
    expect(slots.some((s) => s.toISOString() >= at("2027-01-12T00:00:00+07:00"))).toBe(false);
  });
});

describe("computeSlots per-day hours", () => {
  const perDay: CalendarSettings = {
    ...defaults,
    dayHours: [
      { day: 2, start: "13:00", end: "16:00" }, // Tuesday 29 Dec
      { day: 3, start: "08:00", end: "10:00" }, // Wednesday 30 Dec
    ],
  };
  const day = (slots: Date[], d: string) => iso(slots.filter((s) => s.toISOString().startsWith(d)));

  it("uses each weekday's own window and skips days without one", () => {
    const slots = computeSlots({ now, settings: perDay, busy: [], taken: [] });
    expect(day(slots, "2026-12-29")).toEqual(
      ["13:00", "14:00", "15:00"].map((t) => at(`2026-12-29T${t}:00+07:00`))
    );
    // 08:00 and 09:00 WIB on Wednesday are 01:00 and 02:00 UTC the same date.
    expect(day(slots, "2026-12-30")).toEqual(
      ["08:00", "09:00"].map((t) => at(`2026-12-30T${t}:00+07:00`))
    );
    expect(slots.some((s) => s.toISOString().startsWith("2026-12-31"))).toBe(false);
  });
});

describe("slotWindow", () => {
  it("spans now to the end of the horizon day", () => {
    const w = slotWindow(now, defaults);
    expect(w.timeMin).toEqual(now);
    expect(w.timeMax.toISOString()).toBe(at("2027-01-12T00:00:00+07:00"));
  });
});

describe("formatWib", () => {
  it("uses Indonesian names and a dot in the time", () => {
    expect(formatWib(new Date("2026-12-29T13:00:00+07:00"))).toBe(
      "Selasa, 29 Desember 2026 13.00 WIB"
    );
  });
});
