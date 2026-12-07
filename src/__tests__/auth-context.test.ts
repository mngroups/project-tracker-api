import type { AuthUser } from "@mono/server-kit";
import { callerOf, roleLabelOf } from "../auth-context.js";
import { PERMISSIONS } from "../permissions.js";
import { ORG_A } from "./helpers.js";

const MEMBER = [
  PERMISSIONS.view,
  PERMISSIONS.taskUpdate,
  PERMISSIONS.attachmentUpload,
  PERMISSIONS.internalView,
];
const CLIENT = [PERMISSIONS.view, PERMISSIONS.milestoneApprove, PERMISSIONS.attachmentUpload];

function user(permissions: string[], extra: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u-1",
    permissions: new Set(permissions),
    claims: {},
    orgId: ORG_A,
    ...extra,
  } as AuthUser;
}

describe("callerOf", () => {
  it("rejects a missing user with 403", () => {
    expect(() => callerOf(undefined)).toThrowError(
      expect.objectContaining({ code: 403, message: "Organisasi aktif tidak ditemukan" })
    );
  });

  it("rejects a user without an active org", () => {
    expect(() => callerOf(user([PERMISSIONS.view], { orgId: undefined }))).toThrowError(
      expect.objectContaining({ code: 403, message: "Organisasi aktif tidak ditemukan" })
    );
  });

  it("lets project:all manage and see internal items", () => {
    expect(callerOf(user(["project:all"]))).toMatchObject({
      orgId: ORG_A,
      canManage: true,
      canSeeInternal: true,
    });
  });

  it("lets a team member see internal items but not manage", () => {
    expect(callerOf(user(MEMBER))).toMatchObject({ canManage: false, canSeeInternal: true });
  });

  it("gives a client neither", () => {
    expect(callerOf(user(CLIENT))).toMatchObject({ canManage: false, canSeeInternal: false });
  });

  it("lets project:manage alone see internal items", () => {
    expect(callerOf(user([PERMISSIONS.manage]))).toMatchObject({
      canManage: true,
      canSeeInternal: true,
    });
  });

  it("scopes callers: org for manage, internal view and intake; member otherwise", () => {
    expect(callerOf(user(["project:all"])).scope).toBe("org");
    expect(callerOf(user([PERMISSIONS.manage])).scope).toBe("org");
    expect(callerOf(user(MEMBER)).scope).toBe("org");
    expect(callerOf(user([PERMISSIONS.view, PERMISSIONS.intakeManage])).scope).toBe("org");
    expect(callerOf(user(CLIENT)).scope).toBe("member");
    expect(callerOf(user([PERMISSIONS.view, PERMISSIONS.intakeApprove])).scope).toBe("member");
    expect(callerOf(user([])).scope).toBe("member");
  });

  it("keeps Marketing from seeing internal items", () => {
    expect(callerOf(user([PERMISSIONS.view, PERMISSIONS.intakeManage]))).toMatchObject({
      canManage: false,
      canSeeInternal: false,
    });
  });

  it("resolves the display name from name, preferred_username, then id", () => {
    expect(callerOf(user([], { claims: { name: "Budi", preferred_username: "b" } })).userName).toBe(
      "Budi"
    );
    expect(callerOf(user([], { claims: { preferred_username: "b" } })).userName).toBe("b");
    expect(callerOf(user([])).userName).toBe("u-1");
    expect(callerOf(user([])).userId).toBe("u-1");
  });
});

describe("roleLabelOf", () => {
  it("maps permissions to a label, first match wins", () => {
    expect(roleLabelOf(["project:all"])).toBe("Project Manager");
    expect(roleLabelOf([PERMISSIONS.manage, PERMISSIONS.milestoneApprove])).toBe("Project Manager");
    expect(roleLabelOf(MEMBER)).toBe("Tim");
    expect(roleLabelOf([PERMISSIONS.view, PERMISSIONS.intakeManage])).toBe("Marketing");
    expect(roleLabelOf([PERMISSIONS.internalView, PERMISSIONS.intakeManage])).toBe("Tim");
    expect(roleLabelOf([PERMISSIONS.intakeManage, PERMISSIONS.milestoneApprove])).toBe("Marketing");
    expect(roleLabelOf(CLIENT)).toBe("Klien");
    expect(roleLabelOf([PERMISSIONS.view])).toBe("Anggota");
    expect(roleLabelOf([])).toBe("Anggota");
  });

  it("is set on the caller", () => {
    expect(callerOf(user(["project:all"])).roleLabel).toBe("Project Manager");
    expect(callerOf(user(MEMBER)).roleLabel).toBe("Tim");
    expect(callerOf(user(CLIENT)).roleLabel).toBe("Klien");
    expect(callerOf(user([PERMISSIONS.view])).roleLabel).toBe("Anggota");
  });
});

describe("callerOf billing", () => {
  it("lets project:all and project.billing:manage manage billing", () => {
    expect(callerOf(user(["project:all"])).canManageBilling).toBe(true);
    expect(callerOf(user([PERMISSIONS.view, PERMISSIONS.billingManage])).canManageBilling).toBe(
      true
    );
  });

  it("does not let a client manage billing", () => {
    expect(callerOf(user(CLIENT)).canManageBilling).toBe(false);
  });

  it("reads the org slug and name from the token", () => {
    const c = callerOf(
      user([PERMISSIONS.view], { claims: { org_slug: "monexa", org_name: "Monexa" } } as never)
    );
    expect(c).toMatchObject({ orgSlug: "monexa", orgName: "Monexa" });
    expect(callerOf(user([PERMISSIONS.view])).orgSlug).toBeNull();
  });
});
