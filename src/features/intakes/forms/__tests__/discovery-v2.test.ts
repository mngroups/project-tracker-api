import { FULL_ANSWERS } from "../../__tests__/fixtures.js";
import { buildSubmitSchema, sanitizeAnswers } from "../answers.js";
import { DISCOVERY_V1 } from "../discovery-v1.js";
import { DISCOVERY_V2 } from "../discovery-v2.js";
import { CURRENT_FORM_VERSION, formFor, serializeForm } from "../index.js";
import { allQuestions } from "../spec.js";

const { meeting_days: _d, meeting_times: _t, ...NO_PREFS } = FULL_ANSWERS;

describe("discovery-v2", () => {
  it("is the current form and keeps v1 available", () => {
    expect(CURRENT_FORM_VERSION).toBe("discovery-v2");
    expect(formFor("discovery-v2")).toBe(DISCOVERY_V2);
    expect(formFor("discovery-v1")).toBe(DISCOVERY_V1);
  });

  it("adds the slot question right before the day preference", () => {
    const ids = allQuestions(DISCOVERY_V2).map((q) => q.id);
    const at = ids.indexOf("meeting_slot");
    expect(ids[at + 1]).toBe("meeting_days");
    expect(allQuestions(DISCOVERY_V2)).toHaveLength(allQuestions(DISCOVERY_V1).length + 1);
    expect(allQuestions(DISCOVERY_V2)[at]).toMatchObject({
      label: "Pilih jadwal sesi discovery",
      type: "slot",
    });
  });

  it("serializes required_unless for the preferences", () => {
    const qs = serializeForm(DISCOVERY_V2).steps.flatMap((s) => s.questions);
    expect(qs.find((q) => q.id === "meeting_days")).toMatchObject({
      required: true,
      required_unless: "meeting_slot",
    });
    expect(qs.find((q) => q.id === "meeting_times")).toMatchObject({
      required_unless: "meeting_slot",
    });
    expect(qs.find((q) => q.id === "meeting_slot")).toMatchObject({
      type: "slot",
      required: false,
    });
  });

  const schema = buildSubmitSchema(DISCOVERY_V2);

  it("requires day and time only when no slot is picked", () => {
    const bad = schema.safeParse(NO_PREFS);
    expect(bad.success).toBe(false);
    const paths = bad.error?.issues.map((i) => i.path[0]);
    expect(paths).toEqual(expect.arrayContaining(["meeting_days", "meeting_times"]));
    expect(
      schema.safeParse({ ...NO_PREFS, meeting_slot: "2026-12-29T13:00:00+07:00" }).success
    ).toBe(true);
  });

  it("rejects a slot without an offset or that is not a date", () => {
    for (const bad of ["2026-12-29T13:00:00", "29 Desember", "2026-12-29"]) {
      const r = schema.safeParse({ ...FULL_ANSWERS, meeting_slot: bad });
      expect(r.success, bad).toBe(false);
    }
  });

  it("keeps the slot answer when sanitizing", () => {
    const a = { ...FULL_ANSWERS, meeting_slot: "2026-12-29T13:00:00+07:00" };
    expect(sanitizeAnswers(DISCOVERY_V2, a).meeting_slot).toBe("2026-12-29T13:00:00+07:00");
  });
});
