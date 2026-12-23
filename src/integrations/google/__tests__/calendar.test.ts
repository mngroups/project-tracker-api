import { describe, expect, it, vi } from "vitest";
import { createGoogleCalendar, GoogleCalendarError } from "../calendar.js";

const res = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(fetchImpl: ReturnType<typeof vi.fn>) {
  return createGoogleCalendar({
    clientId: "cid",
    clientSecret: "secret",
    redirectUri: "https://api.test/cb",
    fetch: fetchImpl as unknown as typeof fetch,
  });
}

const idToken = (p: object) => `h.${Buffer.from(JSON.stringify(p)).toString("base64url")}.s`;

describe("authUrl", () => {
  it("has scopes, offline access, consent and state", () => {
    const url = new URL(setup(vi.fn()).authUrl("st-1"));
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope).toContain("https://www.googleapis.com/auth/calendar.freebusy");
    expect(scope).toContain("https://www.googleapis.com/auth/calendar.events");
    expect(scope).toContain("openid email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("st-1");
    expect(url.searchParams.get("redirect_uri")).toBe("https://api.test/cb");
  });
});

describe("exchangeCode", () => {
  it("posts the code and returns refresh token and id_token email", async () => {
    const f = vi.fn().mockResolvedValue(
      res(200, {
        access_token: "a",
        refresh_token: "r",
        id_token: idToken({ email: "m@x.id" }),
      })
    );
    const out = await setup(f).exchangeCode("code-1");
    expect(out).toEqual({ refreshToken: "r", email: "m@x.id" });
    const [, init] = f.mock.calls[0] as [string, RequestInit];
    const body = init.body as URLSearchParams;
    expect(body.get("code")).toBe("code-1");
    expect(body.get("grant_type")).toBe("authorization_code");
  });

  it("fails when the refresh token is missing", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { access_token: "a" }));
    await expect(setup(f).exchangeCode("c")).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails when the id_token has no email", async () => {
    const f = vi
      .fn()
      .mockResolvedValue(
        res(200, { access_token: "a", refresh_token: "r", id_token: idToken({}) })
      );
    await expect(setup(f).exchangeCode("c")).rejects.toMatchObject({ kind: "failed" });
  });
});

describe("accessToken", () => {
  it("returns the access token", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { access_token: "acc" }));
    expect(await setup(f).accessToken("r")).toBe("acc");
  });

  it("maps invalid_grant to revoked", async () => {
    const f = vi.fn().mockResolvedValue(res(400, { error: "invalid_grant" }));
    const err = await setup(f)
      .accessToken("r")
      .catch((e) => e);
    expect(err).toBeInstanceOf(GoogleCalendarError);
    expect(err.kind).toBe("revoked");
  });

  it("maps 500 to failed", async () => {
    const f = vi.fn().mockResolvedValue(new Response("boom", { status: 500 }));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });

  it("maps other 400s to failed", async () => {
    const f = vi.fn().mockResolvedValue(res(400, { error: "invalid_client" }));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });
});

describe("freeBusy", () => {
  it("maps calendars[id].busy to dates", async () => {
    const f = vi.fn().mockResolvedValue(
      res(200, {
        calendars: {
          primary: { busy: [{ start: "2026-12-29T06:00:00Z", end: "2026-12-29T07:00:00Z" }] },
        },
      })
    );
    const out = await setup(f).freeBusy(
      "tok",
      "primary",
      new Date("2026-12-29T00:00:00Z"),
      new Date("2026-12-30T00:00:00Z")
    );
    expect(out).toEqual([
      { start: new Date("2026-12-29T06:00:00Z"), end: new Date("2026-12-29T07:00:00Z") },
    ]);
  });

  it("returns [] when the calendar has no busy periods", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { calendars: { primary: {} } }));
    expect(await setup(f).freeBusy("t", "primary", new Date(), new Date())).toEqual([]);
  });

  it("fails on a non-2xx response", async () => {
    const f = vi.fn().mockResolvedValue(res(503, {}));
    await expect(setup(f).freeBusy("t", "primary", new Date(), new Date())).rejects.toMatchObject({
      kind: "failed",
    });
  });
});

describe("freeBusy fail-closed", () => {
  const run = (body: unknown) =>
    setup(vi.fn().mockResolvedValue(res(200, body))).freeBusy(
      "t",
      "primary",
      new Date(),
      new Date()
    );

  it("fails when the calendar entry is missing", async () => {
    await expect(run({ calendars: {} })).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails when the calendar has errors", async () => {
    await expect(
      run({ calendars: { primary: { errors: [{ reason: "notFound" }] } } })
    ).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails on an invalid busy date", async () => {
    await expect(
      run({ calendars: { primary: { busy: [{ start: "nope", end: "2026-12-29T07:00:00Z" }] } } })
    ).rejects.toMatchObject({ kind: "failed" });
  });
});

describe("insertEvent", () => {
  const event = {
    summary: "Discovery",
    description: "desc",
    start: new Date("2026-12-29T06:00:00Z"),
    end: new Date("2026-12-29T07:00:00Z"),
    attendeeEmail: "p@x.id",
    meet: true,
    requestId: "req-1",
  };

  it("sends conference data and sendUpdates=all when meet is true", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { id: "ev1" }));
    expect(await setup(f).insertEvent("tok", "primary", event)).toEqual({ id: "ev1" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    const u = new URL(url);
    expect(u.searchParams.get("sendUpdates")).toBe("all");
    expect(u.searchParams.get("conferenceDataVersion")).toBe("1");
    const body = JSON.parse(init.body as string);
    expect(body.conferenceData.createRequest).toEqual({
      requestId: "req-1",
      conferenceSolutionKey: { type: "hangoutsMeet" },
    });
    expect(body.start.timeZone).toBe("Asia/Jakarta");
    expect(body.attendees).toEqual([{ email: "p@x.id" }]);
  });

  it("omits conference data and attendees when not requested", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { id: "ev2" }));
    await setup(f).insertEvent("tok", "primary", {
      ...event,
      meet: false,
      attendeeEmail: undefined,
    });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.conferenceData).toBeUndefined();
    expect(body.attendees).toBeUndefined();
    expect(new URL(url).searchParams.get("sendUpdates")).toBe("all");
  });
});

describe("failures", () => {
  it("passes an AbortSignal to fetch", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { access_token: "a" }));
    await setup(f).accessToken("r");
    expect((f.mock.calls[0] as [string, RequestInit])[1].signal).toBeInstanceOf(AbortSignal);
  });

  it("maps a network TypeError to failed", async () => {
    const f = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });

  it("maps a non-JSON token error body to failed", async () => {
    const f = vi.fn().mockResolvedValue(new Response("<html>", { status: 400 }));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails when access_token is missing", async () => {
    const f = vi.fn().mockResolvedValue(res(200, {}));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });

  it("fails when the inserted event has no id", async () => {
    const f = vi.fn().mockResolvedValue(res(200, {}));
    await expect(
      setup(f).insertEvent("t", "primary", {
        summary: "s",
        description: "d",
        start: new Date(),
        end: new Date(),
        meet: false,
        requestId: "r",
      })
    ).rejects.toMatchObject({ kind: "failed" });
  });

  it("maps an aborted fetch to failed", async () => {
    const f = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });

  it("maps an unparseable 200 body to failed", async () => {
    const f = vi.fn().mockResolvedValue(new Response("not json", { status: 200 }));
    await expect(setup(f).accessToken("r")).rejects.toMatchObject({ kind: "failed" });
  });
});
