import type { Answers } from "./answers.js";
import { BOOKING_V1 } from "./booking-v1.js";
import { DISCOVERY_V1 } from "./discovery-v1.js";
import { DISCOVERY_V2 } from "./discovery-v2.js";
import type { FormSpec } from "./spec.js";
import { OTHER_VALUE, otherKey } from "./spec.js";
import { WEBSITE_LEAD_V1 } from "./website-lead-v1.js";

export const CURRENT_FORM_VERSION = "discovery-v2";
export const FORM_VERSIONS = [
  "discovery-v1",
  "discovery-v2",
  "website-lead-v1",
  "booking-v1",
] as const;
export type FormVersion = (typeof FORM_VERSIONS)[number];
const FORMS: Record<string, FormSpec> = {
  "discovery-v1": DISCOVERY_V1,
  "discovery-v2": DISCOVERY_V2,
  "website-lead-v1": WEBSITE_LEAD_V1,
  "booking-v1": BOOKING_V1,
};

/** An unknown (retired) version falls back to the current spec. */
export const formFor = (version: string): FormSpec =>
  FORMS[version] ?? (FORMS[CURRENT_FORM_VERSION] as FormSpec);

/** Maps the services a client picked to the built-in project templates. */
export const SERVICE_TEMPLATES: Record<string, string> = {
  website: "website",
  mobile_app: "pengembangan-aplikasi",
  branding: "branding",
  interior: "interior",
};

const SHORT: Record<string, string> = {
  website: "Website",
  mobile_app: "Mobile app",
  branding: "Branding",
  interior: "Interior",
};

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

/** The columns the list, search and approve flows read, derived from the answers on every save. */
export function promote(answers: Answers) {
  const services = list(answers.services);
  const company = text(answers.business_name);
  const first = services[0];
  const firstLabel =
    first === OTHER_VALUE
      ? text(answers[otherKey("services")]) || "Lainnya"
      : first && (SHORT[first] ?? first);
  const title = [firstLabel, company || text(answers.contact_name)].filter(Boolean).join(" – ");
  return {
    companyName: company.slice(0, 150),
    contactName: text(answers.contact_name).slice(0, 100),
    contactEmail: text(answers.email).slice(0, 254),
    contactPhone: text(answers.whatsapp).slice(0, 30),
    projectTitle: title.slice(0, 150),
    services,
  };
}

/** E-commerce platforms with a setup template generated from the F.Labs playbook. */
const PLATFORM_TEMPLATES: Record<string, string> = {
  omza: "omza-mulai",
  shopify: "shopify-mulai",
};

/** The platform the lead picked wins; otherwise the first service with a template. */
export const suggestedTemplate = (
  services: readonly string[],
  platform?: unknown
): string | null => {
  if (typeof platform === "string" && PLATFORM_TEMPLATES[platform]) {
    return PLATFORM_TEMPLATES[platform] as string;
  }
  for (const s of services) if (SERVICE_TEMPLATES[s]) return SERVICE_TEMPLATES[s] as string;
  return null;
};

/** The FE contract: the spec as JSON (snake_case, optional keys omitted when unset). */
export function serializeForm(spec: FormSpec) {
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    estimated_minutes: spec.estimatedMinutes,
    steps: spec.steps.map((st) => ({
      id: st.id,
      title: st.title,
      ...(st.description && { description: st.description }),
      questions: st.questions.map((q) => ({
        id: q.id,
        label: q.label,
        type: q.type,
        required: q.required ?? false,
        ...(q.help && { help: q.help }),
        ...(q.placeholder && { placeholder: q.placeholder }),
        ...(q.options && { options: q.options.map((o) => ({ ...o })) }),
        ...(q.allowOther && { allow_other: true }),
        ...(q.showIf && { show_if: { question: q.showIf.question, values: [...q.showIf.values] } }),
        ...(q.maxLength && { max_length: q.maxLength }),
        ...(q.priorityOf && { priority_of: q.priorityOf }),
        ...(q.requiredUnless && { required_unless: q.requiredUnless }),
      })),
    })),
  };
}
