import { buildIcs, escapeText, foldLine, utcStamp } from "../ics.js";

describe("ics builder", () => {
  it("escapes commas, semicolons, backslashes and newlines", () => {
    expect(escapeText("a,b;c\\d\ne\r\nf")).toBe("a\\,b\\;c\\\\d\\ne\\nf");
  });

  it("escapes a;b,c\\d plus a newline into RFC 5545 TEXT", () => {
    expect(escapeText("a;b,c\\d\nx")).toBe("a\\;b\\,c\\\\d\\nx");
  });

  it("formats UTC stamps", () => {
    expect(utcStamp(new Date("2026-12-03T07:00:00.000Z"))).toBe("20261203T070000Z");
  });

  it("folds long lines at 75 octets without splitting a character", () => {
    expect(foldLine("short")).toBe("short");
    const long = `X:${"é".repeat(100)}`;
    const folded = foldLine(long).split("\r\n");
    expect(folded.length).toBeGreaterThan(1);
    for (const [i, part] of folded.entries()) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
      if (i > 0) expect(part.startsWith(" ")).toBe(true);
    }
    expect(folded.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(long);
  });

  it("builds a VEVENT with UTC times, location and a 1 hour alarm", () => {
    const ics = buildIcs({
      uid: "uat-1@project-tracker",
      startsAt: new Date("2026-12-03T07:00:00Z"),
      durationMinutes: 90,
      summary: "UAT Dev, Sprint 2 – Portal",
      location: "https://meet.example/abc",
      description: "Uji: https://s.example\nCatatan; penting",
      stamp: new Date("2026-12-01T00:00:00Z"),
    });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("UID:uat-1@project-tracker\r\n");
    expect(ics).toContain("DTSTART:20261203T070000Z\r\n");
    expect(ics).toContain("DTEND:20261203T083000Z\r\n");
    expect(ics).toContain("SUMMARY:UAT Dev\\, Sprint 2 – Portal\r\n");
    expect(ics).toContain("LOCATION:https://meet.example/abc\r\n");
    expect(ics).toContain("DESCRIPTION:Uji: https://s.example\\nCatatan\\; penting\r\n");
    expect(ics).toContain("BEGIN:VALARM\r\nACTION:DISPLAY");
    expect(ics).toContain("TRIGGER:-PT60M\r\n");
  });

  it("omits LOCATION and DESCRIPTION when empty", () => {
    const ics = buildIcs({
      uid: "u",
      startsAt: new Date("2026-12-03T07:00:00Z"),
      durationMinutes: 60,
      summary: "S",
    });
    expect(ics).not.toContain("LOCATION");
    expect(ics.match(/DESCRIPTION/g)).toHaveLength(1); // the alarm's
  });
});
