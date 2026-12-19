/**
 * Client for the central auth service's service API: creates (or finds) a user by email,
 * adds them to an org with a named role, and returns the user id. Used to give a client a
 * login when their intake is approved or when a PM adds them to a project.
 *
 * Machine-to-machine: a fresh client_credentials token per call (no module-level cache; the
 * same code runs on serverless instances), 10 s timeout, failures map to `ProvisioningError`.
 */
export type ProvisionInput = { orgId: string; email: string; name: string };

export type ProvisionedUser = {
  user_id: string;
  email: string;
  name: string;
  created: boolean;
  /** Only present when the account was just created. Show it once, never store it. */
  temporary_password?: string;
};

export type AuthProvisioner = {
  provisionClient(input: ProvisionInput): Promise<ProvisionedUser>;
};

export type ProvisioningOptions = {
  /** OIDC issuer; the token endpoint is `${issuer}/token`. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Origin of the auth service's admin API. Defaults to the issuer's origin. */
  adminBaseUrl?: string;
  roleName?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export const PROVISION_SCOPE = "members:provision";
export const DEFAULT_ROLE_NAME = "Client";
export const PROVISION_TIMEOUT_MS = 10_000;

export class ProvisioningError extends Error {
  constructor(
    message: string,
    /** The auth service's `data.reason` (e.g. `app_not_enabled`, `unknown_role`), when it sent one. */
    readonly reason?: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "ProvisioningError";
  }
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await res.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function reasonOf(body: Record<string, unknown>): string | undefined {
  const data = body.data;
  if (data && typeof data === "object") {
    const reason = (data as { reason?: unknown }).reason;
    if (typeof reason === "string") return reason;
  }
  // The token endpoint answers OAuth-style: `{ error }`.
  return typeof body.error === "string" ? body.error : undefined;
}

/** Token and fetch for the auth service's `/api/service/*`, shared by its clients here. */
export function createServiceClient(opts: ProvisioningOptions) {
  const doFetch = opts.fetch ?? fetch;
  const issuer = trimSlash(opts.issuer);
  const base = trimSlash(opts.adminBaseUrl ?? new URL(opts.issuer).origin);
  const timeout = opts.timeoutMs ?? PROVISION_TIMEOUT_MS;

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "TimeoutError";
      throw new ProvisioningError(
        timedOut ? "Layanan akun tidak menjawab" : "Layanan akun tidak dapat dihubungi",
        timedOut ? "timeout" : "unreachable"
      );
    }
  }

  async function token(scope: string): Promise<string> {
    const basic = Buffer.from(`${opts.clientId}:${opts.clientSecret}`).toString("base64");
    const res = await send(`${issuer}/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({ grant_type: "client_credentials", scope }),
    });
    const body = await readJson(res);
    if (!res.ok || typeof body.access_token !== "string") {
      throw new ProvisioningError("Gagal mengambil token layanan", reasonOf(body), res.status);
    }
    return body.access_token;
  }

  return { base, send, token, readJson };
}

export function createAuthProvisioner(opts: ProvisioningOptions): AuthProvisioner {
  const { base, send, token } = createServiceClient(opts);
  const role = opts.roleName ?? DEFAULT_ROLE_NAME;

  return {
    async provisionClient({ orgId, email, name }) {
      const accessToken = await token(PROVISION_SCOPE);
      const res = await send(
        `${base}/api/service/orgs/${encodeURIComponent(orgId)}/members/provision`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ email, name, roleName: role }),
        }
      );
      const body = await readJson(res);
      const data = body.data as Partial<ProvisionedUser> | undefined;
      if (!res.ok) {
        throw new ProvisioningError("Penyediaan akun ditolak", reasonOf(body), res.status);
      }
      if (!data || typeof data.user_id !== "string") {
        throw new ProvisioningError("Respons layanan akun tidak valid", "invalid_response");
      }
      return {
        user_id: data.user_id,
        email: typeof data.email === "string" ? data.email : email,
        name: typeof data.name === "string" ? data.name : name,
        created: data.created === true,
        ...(typeof data.temporary_password === "string" && {
          temporary_password: data.temporary_password,
        }),
      };
    },
  };
}
