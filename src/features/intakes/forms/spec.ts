/**
 * The questionnaire is data: a form version is an array of steps, each an array of questions.
 * The FE renders it generically, so changing a form is an API-only edit.
 */
export const QUESTION_TYPES = [
  "text",
  "email",
  "tel",
  "textarea",
  "single",
  "multi",
  "checklist_assets",
  "date_or_flexible",
  "priority_per_choice",
  "slot",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export type Option = { value: string; label: string };

/** Shown when the answer to `question` (a string or a list of strings) contains any of `values`. */
export type ShowIf = { question: string; values: readonly string[] };

export type Question = {
  id: string;
  label: string;
  type: QuestionType;
  /** Shown as a hint under the field, or as the placeholder (examples). */
  help?: string;
  placeholder?: string;
  required?: boolean;
  options?: readonly Option[];
  /** Adds a "Lainnya" choice whose text is stored under `<id>_other`. */
  allowOther?: boolean;
  showIf?: ShowIf;
  maxLength?: number;
  /** `priority_per_choice` only: the multi question whose chosen options get a priority. */
  priorityOf?: string;
  /** Required only while the answer to this question is empty (e.g. day/time preferences when no slot is picked). */
  requiredUnless?: string;
};

export type Step = { id: string; title: string; description?: string; questions: Question[] };

export type FormSpec = {
  id: string;
  title: string;
  description: string;
  estimatedMinutes: number;
  steps: Step[];
};

/** The value stored for the "Lainnya" choice. */
export const OTHER_VALUE = "lainnya";
export const otherKey = (id: string) => `${id}_other`;

export const DEFAULT_MAX_LENGTH: Record<QuestionType, number> = {
  text: 200,
  email: 254,
  tel: 30,
  textarea: 2000,
  single: 100,
  multi: 100,
  checklist_assets: 500,
  date_or_flexible: 10,
  priority_per_choice: 20,
  slot: 40,
};
export const OTHER_MAX_LENGTH = 200;
export const MAX_CHOICES = 20;

export const allQuestions = (spec: FormSpec): Question[] => spec.steps.flatMap((s) => s.questions);

/** Whether a question is visible given the (already sanitised or raw) answers. */
export function isVisible(q: Question, answers: Record<string, unknown>): boolean {
  if (!q.showIf) return true;
  const given = answers[q.showIf.question];
  const list = Array.isArray(given) ? given : [given];
  return list.some((v) => typeof v === "string" && q.showIf?.values.includes(v));
}
