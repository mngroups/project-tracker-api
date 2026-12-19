import { createAuthDirectory } from "../auth-directory.js";
import { ProvisioningError } from "../auth-provisioning.js";

type Call = { url: string; init: RequestInit };

function mockFetch(...responses: Response[]) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return responses.shift() as Response;
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const tokenOk = () => json(200, { access_token: "tok-1", token_type: "Bearer" });
const base = { issuer: "http://auth.test:9000/oidc", clientId: "app", clientSecret: "s3cret" };

const member = (email: string, permissions: string[], active = true) => ({
  user_id: email,
  name: email,
  email,
  roles: [],
  active,
  can_reset_password: false,
  permissions,
});

describe("auth directory", () => {
  it("returns active members granted the permission, wildcards included", async () => {
    const m = mockFetch(
      tokenOk(),
      json(200, {
        data: {
          items: [
            member("PM@Org.id", ["project:all"]),
            member("sari@org.id", ["project.intake:manage"]),
            member("tim@org.id", ["project.internal:view"]),
            member("lama@org.id", ["project.intake:manage"], false),
            { user_id: "x", email: 1, active: true, permissions: ["project:all"] },
            { ...member("pm@org.id", ["project:all"]), user_id: "dup", name: 7 },
          ],
        },
      })
    );
    const emails = await createAuthDirectory({ ...base, fetch: m.fn }).staffWith(
      "org-1",
      "project.intake:manage"
    );
    expect(emails).toEqual([
      { userId: "PM@Org.id", name: "PM@Org.id", email: "pm@org.id" },
      { userId: "sari@org.id", name: "sari@org.id", email: "sari@org.id" },
    ]);
    const [tokenCall, listCall] = m.calls as [Call, Call];
    expect(String(tokenCall.init.body)).toBe(
      "grant_type=client_credentials&scope=members%3Amanage"
    );
    expect(listCall.url).toBe("http://auth.test:9000/api/service/orgs/org-1/members");
    expect(listCall.init.headers).toMatchObject({ authorization: "Bearer tok-1" });
  });

  it("fails on a refused or malformed answer", async () => {
    const refused = mockFetch(tokenOk(), json(403, { message: "no" }));
    await expect(
      createAuthDirectory({ ...base, fetch: refused.fn }).staffWith("o", "project:manage")
    ).rejects.toBeInstanceOf(ProvisioningError);
    const odd = mockFetch(tokenOk(), json(200, { data: {} }));
    await expect(
      createAuthDirectory({ ...base, fetch: odd.fn }).staffWith("o", "project:manage")
    ).rejects.toMatchObject({ reason: "invalid_response" });
  });
});
