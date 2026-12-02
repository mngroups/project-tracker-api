import { forecast } from "../forecast.js";

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
/** `n` points one day apart, rising linearly from `from` to `to`. */
const series = (n: number, from: number, to: number) =>
  Array.from({ length: n }, (_, i) => ({
    day: day(i),
    progress: from + ((to - from) * i) / (n - 1),
  }));

describe("forecast", () => {
  it("is insufficient with fewer than 7 points", () => {
    expect(forecast(series(6, 10, 30), null, "in_progress")).toEqual({ kind: "insufficient" });
  });

  it("is insufficient when progress is flat", () => {
    expect(forecast(series(10, 40, 40), null, "in_progress")).toEqual({ kind: "insufficient" });
  });

  it("is on target when the target is far ahead or absent", () => {
    // 10 -> 52 over 14 days = 3/day; 48 left = 16 days after day 14.
    const points = series(15, 10, 52);
    const date = day(30);
    expect(forecast(points, "2027-12-31", "in_progress")).toEqual({ kind: "on_target", date });
    expect(forecast(points, null, "in_progress")).toEqual({ kind: "on_target", date });
    expect(forecast(points, date, "in_progress")).toEqual({ kind: "on_target", date });
  });

  it("tolerates a projection up to 3 days past the target", () => {
    const points = series(15, 10, 52);
    expect(forecast(points, day(30 - 3), "in_progress")).toEqual({
      kind: "on_target",
      date: day(30),
    });
    expect(forecast(points, day(30 - 4), "in_progress")).toMatchObject({
      kind: "late",
      days_late: 4,
    });
  });

  it("is late by the days between the target and the projected date", () => {
    const points = series(15, 10, 52);
    expect(forecast(points, day(30 - 5), "in_progress")).toEqual({
      kind: "late",
      date: day(30),
      days_late: 5,
      severe: false,
    });
    expect(forecast(points, day(30 - 10), "in_progress")).toMatchObject({
      days_late: 10,
      severe: true,
    });
  });

  it("uses only the last 14 days", () => {
    const old = [{ day: day(-30), progress: 0 }, ...series(15, 10, 52)];
    expect(forecast(old, null, "in_progress")).toEqual({ kind: "on_target", date: day(30) });
  });

  it("is null for completed and cancelled projects", () => {
    expect(forecast(series(10, 10, 50), null, "completed")).toBeNull();
    expect(forecast(series(10, 10, 50), null, "cancelled")).toBeNull();
  });
});
