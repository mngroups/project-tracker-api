import { AppError } from "@mono/server-kit";
import type { ProjectRow } from "../../db/schema/index.js";
import type { UpdateBody } from "./schema.js";

export const KIND_MESSAGES = {
  internalOnly: "Aksi ini hanya untuk project internal",
  clientOnly: "Project internal tidak memakai fitur klien",
  leadIsClient: "Calon client selalu menjadi project klien",
  switchBlocked:
    "Project ini masih memakai fitur klien (anggota klien, pembayaran, UAT, intake, atau milestone yang menunggu persetujuan), jadi tidak bisa diubah menjadi internal",
} as const;

/** Refuses a client-only action (billing, UAT, approvals, client access) on an internal project. */
export function assertClientProject(project: Pick<ProjectRow, "kind">): void {
  if (project.kind === "internal") throw new AppError(422, KIND_MESSAGES.clientOnly);
}

/** Refuses an internal-only action (complete/reopen a milestone) on a client project. */
export function assertInternalProject(project: Pick<ProjectRow, "kind">): void {
  if (project.kind !== "internal") throw new AppError(422, KIND_MESSAGES.internalOnly);
}

/** Fields only a client project uses: how the client reaches the PM and tries the work. */
export const CLIENT_FIELDS = ["pm_email", "pm_phone", "staging_url", "staging_version"] as const;

/** True when the body sets any client field to a value (blank/null means "none" and is fine). */
export function hasClientFields(body: Partial<Pick<UpdateBody, (typeof CLIENT_FIELDS)[number]>>) {
  return CLIENT_FIELDS.some((f) => body[f] != null);
}
