import { z } from "zod";
import {
  allQuestions,
  DEFAULT_MAX_LENGTH,
  type FormSpec,
  isVisible,
  MAX_CHOICES,
  OTHER_MAX_LENGTH,
  OTHER_VALUE,
  otherKey,
  type Question,
} from "./spec.js";

export type Answers = Record<string, unknown>;

export const MESSAGES_ANSWER = {
  required: "Wajib diisi",
  invalidChoice: "Pilihan tidak valid",
  invalidEmail: "Email tidak valid",
  invalidPhone: "Nomor telepon tidak valid",
  invalidLink: "Tautan harus diawali http:// atau https://",
  invalidDate: "Tanggal tidak valid",
  priorityMissing: "Pilih prioritas untuk setiap pilihan",
  invalidSlot: "Jadwal tidak valid",
} as const;

const PHONE = /^\+?[0-9 ()-]{6,30}$/;
const MAX_KEYS = 30;

const str = (max: number) => z.string().trim().max(max);

/** Lenient per-question shape for a draft: types and lengths only. */
function draftShape(q: Question): z.ZodType {
  const max = q.maxLength ?? DEFAULT_MAX_LENGTH[q.type];
  switch (q.type) {
    case "email":
      return z.string().trim().toLowerCase().max(max);
    case "multi":
      return z.array(str(DEFAULT_MAX_LENGTH.multi)).max(MAX_CHOICES);
    case "checklist_assets":
      return z
        .record(
          str(50),
          z.object({
            // Checked on drafts too: staff open these links, so no javascript: and the like.
            link: str(max)
              .refine((l) => l === "" || isHttpUrl(l), MESSAGES_ANSWER.invalidLink)
              .default(""),
          })
        )
        .refine((r) => Object.keys(r).length <= MAX_KEYS);
    case "date_or_flexible":
      return z.object({
        flexible: z.boolean(),
        date: str(DEFAULT_MAX_LENGTH.date_or_flexible).optional(),
      });
    case "priority_per_choice":
      return z
        .record(str(50), str(DEFAULT_MAX_LENGTH.priority_per_choice))
        .refine((r) => Object.keys(r).length <= MAX_KEYS);
    default:
      return str(max);
  }
}

const isSlot = (v: string) => z.iso.datetime({ offset: true }).safeParse(v).success;

/** Every key optional; keys the spec does not know are dropped (zod object strips them). */
export function buildDraftSchema(spec: FormSpec) {
  const shape: Record<string, z.ZodType> = {};
  for (const q of allQuestions(spec)) {
    shape[q.id] = draftShape(q).optional();
    if (q.allowOther) shape[otherKey(q.id)] = str(OTHER_MAX_LENGTH).optional();
  }
  return z.object(shape);
}

const isString = (v: unknown): v is string => typeof v === "string";
const chosen = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter(isString) : isString(v) && v ? [v] : [];
const blank = (v: unknown) =>
  v === undefined ||
  v === "" ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

const isHttpUrl = (v: string) => {
  try {
    return ["http:", "https:"].includes(new URL(v).protocol);
  } catch {
    return false;
  }
};

/** Required + `showIf` + option membership. Only visible questions are checked. */
function checkSubmit(spec: FormSpec, a: Answers, ctx: z.RefinementCtx) {
  const bad = (path: string, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  for (const q of allQuestions(spec)) {
    if (!isVisible(q, a)) continue;
    const v = a[q.id];
    const allowed = new Set([
      ...(q.options?.map((o) => o.value) ?? []),
      ...(q.allowOther ? [OTHER_VALUE] : []),
    ]);
    const waived = q.requiredUnless !== undefined && !blank(a[q.requiredUnless]);
    if (q.required && !waived && q.type !== "priority_per_choice" && blank(v)) {
      bad(q.id, MESSAGES_ANSWER.required);
      continue;
    }
    switch (q.type) {
      case "email":
        if (isString(v) && v && !z.email().safeParse(v).success) {
          bad(q.id, MESSAGES_ANSWER.invalidEmail);
        }
        break;
      case "slot":
        if (isString(v) && v && !isSlot(v)) bad(q.id, MESSAGES_ANSWER.invalidSlot);
        break;
      case "tel":
        if (isString(v) && v && !PHONE.test(v)) bad(q.id, MESSAGES_ANSWER.invalidPhone);
        break;
      case "single":
      case "multi": {
        const picks = chosen(v);
        if (picks.some((p) => !allowed.has(p))) bad(q.id, MESSAGES_ANSWER.invalidChoice);
        if (q.allowOther && picks.includes(OTHER_VALUE) && blank(a[otherKey(q.id)])) {
          bad(otherKey(q.id), MESSAGES_ANSWER.required);
        }
        break;
      }
      case "checklist_assets": {
        // Link schemes are already checked by the draft shape.
        for (const key of Object.keys((v ?? {}) as object)) {
          if (!allowed.has(key)) bad(q.id, MESSAGES_ANSWER.invalidChoice);
        }
        break;
      }
      case "date_or_flexible": {
        const d = v as { flexible: boolean; date?: string } | undefined;
        if (d && !d.flexible && !(d.date && z.iso.date().safeParse(d.date).success)) {
          bad(q.id, d.date ? MESSAGES_ANSWER.invalidDate : MESSAGES_ANSWER.required);
        }
        break;
      }
      case "priority_per_choice": {
        const picks = chosen(a[q.priorityOf ?? ""]);
        const given = (v ?? {}) as Record<string, string>;
        const levels = new Set(q.options?.map((o) => o.value));
        const missing = q.required && picks.some((p) => !levels.has(given[p] ?? ""));
        if (missing || Object.values(given).some((l) => !levels.has(l))) {
          bad(q.id, MESSAGES_ANSWER.priorityMissing);
        }
        break;
      }
      default:
        break;
    }
  }
}

/** The draft shape plus the submit rules. */
export function buildSubmitSchema(spec: FormSpec) {
  return buildDraftSchema(spec).superRefine((a, ctx) => checkSubmit(spec, a as Answers, ctx));
}

/**
 * What gets stored on submit: answers of visible questions only. A service that was ticked and
 * then unticked must not leave its conditional answers (or its priority) behind.
 */
export function sanitizeAnswers(spec: FormSpec, a: Answers): Answers {
  const out: Answers = {};
  for (const q of allQuestions(spec)) {
    const v = a[q.id];
    if (!isVisible(q, a) || v === undefined) continue;
    if (q.type === "priority_per_choice") {
      const picks = new Set(chosen(a[q.priorityOf ?? ""]));
      out[q.id] = Object.fromEntries(
        Object.entries(v as Record<string, string>).filter(([k]) => picks.has(k))
      );
    } else if (q.type === "date_or_flexible" && (v as { flexible: boolean }).flexible) {
      out[q.id] = { flexible: true };
    } else {
      out[q.id] = v;
    }
    if (q.allowOther && chosen(v).includes(OTHER_VALUE) && a[otherKey(q.id)] !== undefined) {
      out[otherKey(q.id)] = a[otherKey(q.id)];
    }
  }
  return out;
}

export type { Question };
