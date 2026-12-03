import { createAuthProvisioner, ProvisioningError } from "../auth-provisioning.js";

type Call = { url: string; init: RequestInit };

function mockFetch(...responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next as Response;
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const tokenOk = () => json(200, { access_token: "tok-1", token_type: "Bearer" });
const base = { issuer: "http://auth.test:9000/oidc", clientId: "app", clientSecret: "s3cret" };

describe("auth provisioner", () => {
  it("gets a client_credentials token, then provisions with a bearer", async () => {
    const m = mockFetch(
      tokenOk(),
      json(200, {
        data: {
          user_id: "u1",
          email: "k@x.id",
          name: "Pak K",
          created: true,
          temporary_password: "pw",
        },
      })
    );
    const out = await createAuthProvisioner({ ...base, fetch: m.fn }).provisionClient({
      orgId: "org-1",
      email: "k@x.id",
      name: "Pak K",
    });
    expect(out).toEqual({
      user_id: "u1",
      email: "k@x.id",
      name: "Pak K",
      created: true,
      temporary_password: "pw",
    });

    const [tokenCall, provCall] = m.calls as [Call, Call];
    expect(tokenCall.url).toBe("http://auth.test:9000/oidc/token");
    expect((tokenCall.init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from("app:s3cret").toString("base64")}`
    );
    expect(String(tokenCall.init.body)).toBe(
      "grant_type=client_credentials&scope=members%3Aprovision"
    );
    expect(provCall.url).toBe("http://auth.test:9000/api/service/orgs/org-1/members/provision");
    expect((provCall.init.headers as Record<string, string>).authorization).toBe("Bearer tok-1");
    expect(JSON.parse(String(provCall.init.body))).toEqual({
      email: "k@x.id",
      name: "Pak K",
      roleName: "Client",
    });
  });

  it("honours a custom base url and role, and omits the password for an existing user", async () => {
    const m = mockFetch(
      tokenOk(),
      json(200, { data: { user_id: "u2", email: "a@x.id", name: "A", created: false } })
    );
    const out = await createAuthProvisioner({
      ...base,
      issuer: "http://auth.test:9000/oidc/",
      adminBaseUrl: "http://admin.test/",
      roleName: "Klien",
      fetch: m.fn,
    }).provisionClient({ orgId: "o", email: "a@x.id", name: "A" });
    expect(out).toEqual({ user_id: "u2", email: "a@x.id", name: "A", created: false });
    expect(m.calls[0]?.url).toBe("http://auth.test:9000/oidc/token");
    expect(m.calls[1]?.url).toBe("http://admin.test/api/service/orgs/o/members/provision");
    expect(JSON.parse(String(m.calls[1]?.init.body)).roleName).toBe("Klien");
  });

  it("does not cache the token between calls", async () => {
    const ok = () => json(200, { data: { user_id: "u", email: "e", name: "n", created: false } });
    const m = mockFetch(tokenOk(), ok(), tokenOk(), ok());
    const p = createAuthProvisioner({ ...base, fetch: m.fn });
    await p.provisionClient({ orgId: "o", email: "e", name: "n" });
    await p.provisionClient({ orgId: "o", email: "e", name: "n" });
    expect(m.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
  });

  it("maps a token refusal to ProvisioningError with the OAuth error", async () => {
    const m = mockFetch(json(400, { error: "unauthorized_client" }));
    await expect(
      createAuthProvisioner({ ...base, fetch: m.fn }).provisionClient({
        orgId: "o",
        email: "e",
        name: "n",
      })
    ).rejects.toMatchObject({ reason: "unauthorized_client", status: 400 });
    expect(m.calls).toHaveLength(1);
  });

  it("maps a provision refusal to ProvisioningError with data.reason", async () => {
    const m = mockFetch(tokenOk(), json(422, { data: { reason: "unknown_role" } }));
    const err = await createAuthProvisioner({ ...base, fetch: m.fn })
      .provisionClient({ orgId: "o", email: "e", name: "n" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProvisioningError);
    expect(err).toMatchObject({ reason: "unknown_role", status: 422 });
  });

  it("copes with a non-JSON error body and a malformed success body", async () => {
    const bad = mockFetch(tokenOk(), new Response("boom", { status: 500 }));
    await expect(
      createAuthProvisioner({ ...base, fetch: bad.fn }).provisionClient({
        orgId: "o",
        email: "e",
        name: "n",
      })
    ).rejects.toMatchObject({ reason: undefined, status: 500 });

    const odd = mockFetch(tokenOk(), json(200, { data: {} }));
    await expect(
      createAuthProvisioner({ ...base, fetch: odd.fn }).provisionClient({
        orgId: "o",
        email: "e",
        name: "n",
      })
    ).rejects.toMatchObject({ reason: "invalid_response" });

    const arr = mockFetch(json(200, ["x"]));
    await expect(
      createAuthProvisioner({ ...base, fetch: arr.fn }).provisionClient({
        orgId: "o",
        email: "e",
        name: "n",
      })
    ).rejects.toBeInstanceOf(ProvisioningError);
  });

  it("maps network failure and timeout", async () => {
    const down = mockFetch(new TypeError("fetch failed"));
    await expect(
      createAuthProvisioner({ ...base, fetch: down.fn }).provisionClient({
        orgId: "o",
        email: "e",
        name: "n",
      })
    ).rejects.toMatchObject({ reason: "unreachable" });

    const slow = mockFetch(Object.assign(new Error("t"), { name: "TimeoutError" }));
    await expect(
      createAuthProvisioner({ ...base, fetch: slow.fn, timeoutMs: 5 }).provisionClient({
        orgId: "o",
        email: "e",
        name: "n",
      })
    ).rejects.toMatchObject({ reason: "timeout" });
  });

  it("falls back to the requested email and name when the response omits them", async () => {
    const m = mockFetch(tokenOk(), json(200, { data: { user_id: "u3" } }));
    const out = await createAuthProvisioner({ ...base, fetch: m.fn }).provisionClient({
      orgId: "o",
      email: "e@x.id",
      name: "N",
    });
    expect(out).toEqual({ user_id: "u3", email: "e@x.id", name: "N", created: false });
  });
});
