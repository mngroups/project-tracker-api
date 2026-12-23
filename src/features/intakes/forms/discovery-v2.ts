import { DISCOVERY_V1 } from "./discovery-v1.js";
import type { FormSpec, Question } from "./spec.js";

const SLOT: Question = {
  id: "meeting_slot",
  label: "Pilih jadwal sesi discovery",
  type: "slot",
};

const WAIVED_BY_SLOT = new Set(["meeting_days", "meeting_times"]);

/**
 * Discovery v1 plus a bookable slot. Day and time preferences stay as the fallback: they are
 * required only while no slot is picked (or when the calendar is unavailable).
 */
export const DISCOVERY_V2: FormSpec = {
  ...DISCOVERY_V1,
  id: "discovery-v2",
  steps: DISCOVERY_V1.steps.map((step) => {
    if (!step.questions.some((q) => q.id === "meeting_days")) return step;
    const at = step.questions.findIndex((q) => q.id === "meeting_days");
    const questions = step.questions.map((q) =>
      WAIVED_BY_SLOT.has(q.id) ? { ...q, requiredUnless: SLOT.id } : q
    );
    questions.splice(at, 0, SLOT);
    return { ...step, questions };
  }),
};
