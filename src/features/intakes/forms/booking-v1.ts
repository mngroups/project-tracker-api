import { DISCOVERY_V2 } from "./discovery-v2.js";
import type { FormSpec, Question } from "./spec.js";

const questionOf = (id: string): Question => {
  const q = DISCOVERY_V2.steps.flatMap((s) => s.questions).find((x) => x.id === id);
  /* v8 ignore next -- @preserve discovery-v2 always defines these questions */
  if (!q) throw new Error(`discovery-v2 has no question ${id}`);
  return q;
};

/**
 * The short booking for Omza / Shopify clients: who they are, which platform, and a free slot in
 * Marketing's calendar. The slot and media questions are the exact ones of Discovery v2.
 */
export const BOOKING_V1: FormSpec = {
  id: "booking-v1",
  title: "Booking discovery Omza / Shopify",
  description: "Isi data singkat, lalu pilih jadwal sesi discovery.",
  estimatedMinutes: 2,
  steps: [
    {
      id: "data",
      title: "Data kamu",
      questions: [
        { id: "contact_name", label: "Nama", type: "text", required: true, maxLength: 100 },
        { id: "business_name", label: "Nama bisnis / brand", type: "text", maxLength: 150 },
        { id: "whatsapp", label: "WhatsApp", type: "tel", required: true, maxLength: 30 },
        { id: "email", label: "Email", type: "email", required: true },
        {
          id: "platform",
          label: "Platform",
          type: "single",
          required: true,
          options: [
            { value: "omza", label: "Omza" },
            { value: "shopify", label: "Shopify" },
          ],
        },
        { ...questionOf("how_found"), label: "Dari mana kamu tahu tentang kami? (opsional)" },
      ],
    },
    {
      id: "jadwal",
      title: "Jadwal",
      // Exactly Discovery v2's schedule: the slot, with day/time preferences as the fallback when
      // the calendar is not connected or unreachable (required only while no slot is picked).
      questions: ["meeting_slot", "meeting_days", "meeting_times", "meeting_media"].map(questionOf),
    },
  ],
};
