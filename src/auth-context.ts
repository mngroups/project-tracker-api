import { isGranted } from "@mono/auth";
import { AppError, type AuthUser } from "@mono/server-kit";
import { PERMISSIONS } from "./permissions.js";

export const MESSAGE_NO_ORG = "Organisasi aktif tidak ditemukan";

/** Who is calling and what they may do, within the active organisation. */
export type Caller = {
  userId: string;
  userName: string;
  /** The caller's email (`email` claim), lower-cased; empty when the token has none. */
  userEmail?: string;
  orgId: string;
  canSeeInternal: boolean;
  canManage: boolean;
  /** May open "Calon project" (project.intake:manage): gates links to an intake. */
  canManageIntakes: boolean;
  /** `org`: sees every project of the org; `member`: only projects they are a member of. */
  scope: "org" | "member";
  /** Display label of the caller's role, e.g. for the activity feed and notes. */
  roleLabel: string;
  /** May set up billing, issue invoices and record payments (project.billing:manage). */
  canManageBilling: boolean;
  /** The active org's slug (`org_slug` claim), used to fetch its logo; null on older tokens. */
  orgSlug: string | null;
  orgName: string;
};

/** Role label from permissions; first match wins. `project:all` grants everything. */
export function roleLabelOf(permissions: readonly string[]): string {
  const granted = new Set(permissions);
  if (isGranted(granted, PERMISSIONS.manage)) return "Project Manager";
  if (isGranted(granted, PERMISSIONS.internalView)) return "Tim";
  if (isGranted(granted, PERMISSIONS.intakeManage)) return "Marketing";
  if (isGranted(granted, PERMISSIONS.milestoneApprove)) return "Klien";
  return "Anggota";
}

/** Every query is scoped to `orgId`: never read or write outside it. */
export function callerOf(user: AuthUser | null | undefined): Caller {
  if (!user?.orgId) throw new AppError(403, MESSAGE_NO_ORG);
  const canManage = isGranted(user.permissions, PERMISSIONS.manage);
  const {
    name,
    preferred_username: username,
    email,
    org_slug: orgSlug,
    org_name: orgName,
  } = user.claims;
  return {
    userId: user.id,
    userName:
      (typeof name === "string" && name) || (typeof username === "string" && username) || user.id,
    userEmail: typeof email === "string" ? email.trim().toLowerCase() : "",
    orgId: user.orgId,
    canManage,
    canManageIntakes: isGranted(user.permissions, PERMISSIONS.intakeManage),
    roleLabel: roleLabelOf([...user.permissions]),
    scope:
      canManage ||
      isGranted(user.permissions, PERMISSIONS.internalView) ||
      isGranted(user.permissions, PERMISSIONS.intakeManage)
        ? "org"
        : "member",
    canSeeInternal: canManage || isGranted(user.permissions, PERMISSIONS.internalView),
    canManageBilling: isGranted(user.permissions, PERMISSIONS.billingManage),
    orgSlug: typeof orgSlug === "string" && orgSlug ? orgSlug : null,
    orgName: typeof orgName === "string" ? orgName : "",
  };
}

/**
 * The org itself, for work no user started (cron, email retries). Org scope, no internal
 * data, no management rights: it sees what a client of the org would, minus membership.
 */
export function systemCaller(orgId: string): Caller {
  return {
    userId: "system",
    userName: "Sistem",
    orgId,
    canSeeInternal: false,
    canManage: false,
    canManageIntakes: false,
    scope: "org",
    roleLabel: "Sistem",
    canManageBilling: false,
    orgSlug: null,
    orgName: "",
  };
}
