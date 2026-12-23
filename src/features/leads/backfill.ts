import { LEAD_PLATFORMS, type LeadRow } from "../../db/schema/index.js";
import { phoneVariants } from "../intakes/repository.js";

/** The slice of an intake the backfill reads. */
export type BackfillIntake = {
  id: string;
  orgId: string;
  status: "submitted" | "approved" | "rejected";
  formVersion: string;
  contactName: string;
  companyName: string;
  contactEmail: string;
  contactPhone: string;
  services: string[];
  projectId: string | null;
  platform: string | null;
  createdAt: Date;
};

export type PlannedLead = {
  name: string;
  businessName: string;
  whatsapp: string;
  email: string;
  source: LeadRow["source"];
  services: string[];
  platform: LeadRow["platform"];
  stage: "won" | "discovery_done";
  projectId: string | null;
};

const byNewest = (a: BackfillIntake, b: BackfillIntake) =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1);

/** Union-find over intakes of the same org that share an email (any case) or a phone (any spelling). */
export function groupIntakes(items: readonly BackfillIntake[]): BackfillIntake[][] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] as number;
    parent[i] = root;
    return root;
  };
  const seen = new Map<string, number>();
  items.forEach((it, i) => {
    const keys: string[] = [];
    const mail = it.contactEmail.trim().toLowerCase();
    if (mail) keys.push(`${it.orgId}|e|${mail}`);
    const digits = it.contactPhone.replace(/\D/g, "");
    if (digits) keys.push(`${it.orgId}|p|${phoneVariants(digits)[0]}`);
    for (const k of keys) {
      const other = seen.get(k);
      if (other === undefined) seen.set(k, i);
      else parent[find(i)] = find(other);
    }
  });
  const groups = new Map<number, BackfillIntake[]>();
  items.forEach((it, i) => {
    const root = find(i);
    groups.set(root, [...(groups.get(root) ?? []), it]);
  });
  return [...groups.values()];
}

/** The lead for one group: contact from the newest intake, `won` when any was approved. */
export function planLead(group: readonly BackfillIntake[]): PlannedLead {
  const sorted = [...group].sort(byNewest);
  const newest = sorted[0] as BackfillIntake;
  const approved = sorted.find((i) => i.status === "approved");
  const platform = sorted.map((i) => i.platform).find((p) => LEAD_PLATFORMS.some((x) => x === p));
  return {
    name: (newest.contactName || newest.companyName || "Tanpa nama").slice(0, 100),
    businessName: newest.companyName.slice(0, 150),
    whatsapp: newest.contactPhone.slice(0, 30),
    email: newest.contactEmail.slice(0, 254),
    source: group.some((i) => i.formVersion === "website-lead-v1") ? "website" : "lainnya",
    services: newest.services,
    platform: LEAD_PLATFORMS.find((x) => x === platform) ?? null,
    stage: approved ? "won" : "discovery_done",
    projectId: approved?.projectId ?? null,
  };
}
