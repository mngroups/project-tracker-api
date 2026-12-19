import { isGranted } from "@mono/auth";
import { createDevIssuer, type DevIssuer } from "@mono/server-kit/dev";
import { type Env, loadEnv } from "../env.js";

export const CLIENT_ID = "project-tracker";
export const ORG_A = "00000000-0000-4000-8000-00000000000a";
export const ORG_B = "00000000-0000-4000-8000-00000000000b";
export const CLIENT_SECRET = "dev-secret";
export const CRON_TEST_SECRET = "cron-test-secret-0123456789";
export const REDIRECT = "http://localhost:3000/auth/callback";

export async function startTestIssuer(): Promise<DevIssuer> {
  const issuer = await createDevIssuer({
    users: [
      {
        username: "pm",
        password: "pm123",
        sub: "user-1",
        permissions: { [CLIENT_ID]: ["project:all"] },
        org: { id: ORG_A, name: "PT Contoh Klien" },
      },
    ],
    clients: [{ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUris: [REDIRECT] }],
  });
  await issuer.listen();
  return issuer;
}

export function testEnv(issuer: string, overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: "postgres://monexa:monexa@127.0.0.1:1/monexa",
    AUTH_MODE: "credentials",
    AUTH_ISSUER: issuer,
    AUTH_CLIENT_ID: CLIENT_ID,
    AUTH_CLIENT_SECRET: CLIENT_SECRET,
    CRON_SECRET: CRON_TEST_SECRET,
    S3_BUCKET: "monexa-test",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "test",
    S3_SECRET_ACCESS_KEY: "test-secret",
    ...overrides,
  });
}

export function tokenFor(
  issuer: DevIssuer,
  permissions: string[],
  opts: {
    orgId?: string | null;
    sub?: string;
    name?: string;
    orgSlug?: string;
  } = {}
): Promise<string> {
  const orgId = opts.orgId === undefined ? ORG_A : opts.orgId;
  return issuer.signTestToken({
    sub: opts.sub ?? "user-1",
    aud: CLIENT_ID,
    permissions,
    ...(orgId === null ? {} : { org_id: orgId }),
    ...(opts.name ? { name: opts.name } : {}),
    ...(opts.orgSlug ? { org_slug: opts.orgSlug } : {}),
  });
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** A database stand-in whose health query succeeds. */
export const okDb = { execute: async () => ({ rows: [] }) };

/** Makes `userId` a member of the project (what a client needs to see it). Idempotent. */
export async function addMember(
  db: import("../db/client.js").Db,
  projectId: string,
  userId: string,
  orgId: string = ORG_A
): Promise<void> {
  const { createProjectsRepository } = await import("../features/projects/repository.js");
  await createProjectsRepository(db).addMember(orgId, projectId, {
    userId,
    name: userId,
    email: `${userId}@example.test`,
    addedBy: "test",
  });
}

/** A directory stand-in: who holds a permission, per org; `down` makes every lookup fail. */
export function fakeDirectory(
  people: { userId: string; name: string; email: string; permissions: string[] }[] = []
) {
  const state = { people, down: false, calls: [] as { orgId: string; permission: string }[] };
  return {
    state,
    async staffWith(orgId: string, permission: string) {
      state.calls.push({ orgId, permission });
      if (state.down) throw new Error("auth down");
      return state.people
        .filter((p) => isGranted(new Set(p.permissions), permission))
        .map(({ userId, name, email }) => ({ userId, name, email }))
        .sort((a, b) => a.email.localeCompare(b.email));
    },
  };
}

/** A provisioner stand-in: records calls, answers deterministically, can be told to fail. */
export function fakeProvisioner() {
  const calls: { orgId: string; email: string; name: string }[] = [];
  const state: { fail: import("../integrations/auth-provisioning.js").ProvisioningError | null } = {
    fail: null,
  };
  return {
    calls,
    state,
    provisionClient: async (input: { orgId: string; email: string; name: string }) => {
      calls.push(input);
      if (state.fail) throw state.fail;
      return {
        user_id: `u-${input.email}`,
        email: input.email,
        name: input.name,
        created: true,
        temporary_password: "Sementara-1234",
      };
    },
  };
}

/** `presignerFor` stand-in: keys follow the real shape `${prefix}/${uuid}/${filename}`. */
export function fakePresignerFor() {
  let n = 0;
  const prefixes: string[] = [];
  const factory = (keyPrefix: string) => {
    prefixes.push(keyPrefix);
    return {
      presign: async (p: { filename: string }) => {
        const uuid = `up-${++n}`;
        return {
          upload_uuid: uuid,
          s3_key: `${keyPrefix}/${uuid}/${p.filename}`,
          presign_url: "https://s3.test/bucket",
          fields: { key: `${keyPrefix}/${uuid}/${p.filename}` },
        };
      },
      stat: async (key: string) =>
        key.includes("missing") ? null : { size: 1234, contentType: "application/pdf" },
      presignDownload: async (p: { key: string }) => ({
        url: `https://s3.test/${p.key}`,
        expires_in: 300,
      }),
    };
  };
  return Object.assign(factory, { prefixes });
}

/** A `Caller` for service-level tests: a PM of ORG_A unless overridden. */
export function callerFixture(
  overrides: Partial<import("../auth-context.js").Caller> = {}
): import("../auth-context.js").Caller {
  return {
    userId: "user-1",
    userName: "PM Satu",
    orgId: ORG_A,
    canSeeInternal: true,
    canManage: true,
    canManageIntakes: true,
    scope: "org",
    roleLabel: "Project Manager",
    canManageBilling: true,
    orgSlug: "contoh",
    orgName: "PT Contoh",
    ...overrides,
  };
}

/** A client of ORG_A who is a member of the projects they see. */
export const clientCaller = (userId = "client-1") =>
  callerFixture({
    userId,
    userName: "Klien Satu",
    canSeeInternal: false,
    canManage: false,
    canManageIntakes: false,
    scope: "member",
    roleLabel: "Klien",
    canManageBilling: false,
  });
