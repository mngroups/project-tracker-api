import { isGranted } from "@mono/auth";
import {
  createServiceClient,
  ProvisioningError,
  type ProvisioningOptions,
} from "./auth-provisioning.js";

/**
 * Who in an org may do something in this app, read from the central auth service: its
 * `/api/service/orgs/:orgId/members` lists each member with the permissions of the roles they
 * hold here. Used to email the org's own staff (Marketing, Project Managers) by permission, not by
 * role name, since each org names its roles itself.
 */
export type AuthDirectory = {
  /** Lower-cased emails of active members granted `permission` (wildcards count), sorted. */
  emailsWith(orgId: string, permission: string): Promise<string[]>;
};

export const DIRECTORY_SCOPE = "members:manage";

type Listed = { email?: unknown; active?: unknown; permissions?: unknown };

export function createAuthDirectory(opts: ProvisioningOptions): AuthDirectory {
  const { base, send, token, readJson } = createServiceClient(opts);
  return {
    async emailsWith(orgId, permission) {
      const accessToken = await token(DIRECTORY_SCOPE);
      const res = await send(`${base}/api/service/orgs/${encodeURIComponent(orgId)}/members`, {
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      });
      const body = await readJson(res);
      if (!res.ok) throw new ProvisioningError("Daftar anggota ditolak", undefined, res.status);
      const items = (body.data as { items?: unknown } | undefined)?.items;
      if (!Array.isArray(items)) {
        throw new ProvisioningError("Respons layanan akun tidak valid", "invalid_response");
      }
      const emails = (items as Listed[])
        .filter(
          (m) =>
            m.active === true &&
            typeof m.email === "string" &&
            Array.isArray(m.permissions) &&
            isGranted(new Set(m.permissions.filter((p) => typeof p === "string")), permission)
        )
        .map((m) => (m.email as string).trim().toLowerCase())
        .filter(Boolean);
      return [...new Set(emails)].sort();
    },
  };
}
