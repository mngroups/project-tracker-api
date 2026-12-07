import { AppError } from "@mono/server-kit";
import type { TermTrigger } from "../../db/schema/index.js";
import { splitByPercent } from "./money.js";

export const PRESET_MESSAGES = {
  percentSum: "Total persentase harus 100%",
  middleCount: "Jumlah termin tengah tidak sesuai",
  milestoneMissing: "Milestone tidak ditemukan",
  amountSum: "Total termin harus sama dengan nilai kontrak",
} as const;

export type TermDraft = {
  label: string;
  amount: number;
  percent: number | null;
  trigger: TermTrigger;
  milestoneId: string | null;
  dueOn: string | null;
};

export type MiddleTrigger =
  | { trigger: "date"; due_on: string }
  | { trigger: "milestone_approved"; milestone_id: string };

export type PresetInput =
  | { scheme: "dp_terms"; percents: number[]; middle: MiddleTrigger[] }
  | { scheme: "per_milestone"; amounts: { milestone_id: string; amount: number }[] }
  | { scheme: "lump_sum"; at: "start" | "end" }
  | { scheme: "retainer"; amount: number; day: number };

type MilestoneRef = { id: string; title: string };

const term = (
  t: Partial<TermDraft> & Pick<TermDraft, "label" | "amount" | "trigger">
): TermDraft => ({
  percent: null,
  milestoneId: null,
  dueOn: null,
  ...t,
});

function mustMilestone(milestones: readonly MilestoneRef[], id: string): MilestoneRef {
  const found = milestones.find((m) => m.id === id);
  if (!found) throw new AppError(422, PRESET_MESSAGES.milestoneMissing);
  return found;
}

/** The terms a scheme starts with; retainer has none (the daily cron adds one per month). */
export function buildTerms(
  contractValue: number,
  input: PresetInput,
  milestones: readonly MilestoneRef[]
): TermDraft[] {
  switch (input.scheme) {
    case "dp_terms": {
      const { percents, middle } = input;
      if (percents.reduce((a, b) => a + b, 0) !== 100) {
        throw new AppError(422, PRESET_MESSAGES.percentSum);
      }
      if (percents.length < 2 || middle.length !== percents.length - 2) {
        throw new AppError(422, PRESET_MESSAGES.middleCount);
      }
      const amounts = splitByPercent(contractValue, percents);
      const last = percents.length - 1;
      return percents.map((percent, i) => {
        const amount = amounts[i] as number;
        if (i === 0) return term({ label: "DP", amount, percent, trigger: "project_start" });
        if (i === last) {
          return term({ label: "Pelunasan", amount, percent, trigger: "project_completed" });
        }
        const m = middle[i - 1] as MiddleTrigger;
        const label = `Termin ${i + 1}`;
        return m.trigger === "date"
          ? term({ label, amount, percent, trigger: "date", dueOn: m.due_on })
          : term({
              label,
              amount,
              percent,
              trigger: "milestone_approved",
              milestoneId: mustMilestone(milestones, m.milestone_id).id,
            });
      });
    }
    case "per_milestone": {
      const terms = input.amounts.map((a) =>
        term({
          label: mustMilestone(milestones, a.milestone_id).title,
          amount: a.amount,
          trigger: "milestone_approved",
          milestoneId: a.milestone_id,
        })
      );
      if (terms.reduce((s, t) => s + t.amount, 0) !== contractValue) {
        throw new AppError(422, PRESET_MESSAGES.amountSum);
      }
      return terms;
    }
    case "lump_sum":
      return [
        term({
          label: "Pembayaran penuh",
          amount: contractValue,
          percent: 100,
          trigger: input.at === "start" ? "project_start" : "project_completed",
        }),
      ];
    case "retainer":
      return [];
  }
}

/** Whether the live (non-cancelled) terms add up to the contract value. */
export function checkSum(
  contractValue: number | null,
  terms: readonly { amount: number; status: string }[]
): { sum: number; matches: boolean } {
  const sum = terms.filter((t) => t.status !== "cancelled").reduce((s, t) => s + t.amount, 0);
  return { sum, matches: contractValue !== null && sum === contractValue };
}
