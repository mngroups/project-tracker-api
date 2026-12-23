import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { calendarConnections } from "../../../db/schema/index.js";
import { decryptToken } from "../../../integrations/google/crypto.js";
import type { GoogleCalendarClient } from "../service.js";

const KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const KEY = Buffer.from(KEY_B64, "base64");
const APP = "https://tracker.test";

const fakeGoogle = (over: Partial<Record<keyof GoogleCalendarClient, unknown>> = {}) =>
  ({
    authUrl: (state: string) => `https://accounts.google.test/auth?state=${state}`,
    exchangeCode: async () => ({ refreshToken: "plain-refresh-token", email: "mira@gmail.com" }),
    ...over,
  }) as unknown as GoogleCalendarClient;

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let marketing: string;
let client: string;
let marketingB: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  marketing = await tokenFor(issuer, ["project:view", "project.intake:manage"], { sub: "mk-1" });
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], { sub: "c-1" });
  marketingB = await tokenFor(issuer, ["project.intake:manage"], { sub: "mk-b", orgId: ORG_B });
});
afterAll(() => issuer.app.close());
afterEach(() => app.close());

let logs: string[] = [];
const warned = () =>
  logs
    .map((l) => JSON.parse(l) as { msg: string; reason?: string; err?: string })
    .filter((l) => l.msg === "calendar oauth callback failed");

async function boot(
  google?: GoogleCalendarClient,
  env: Record<string, string> = {},
  withAppUrl = true
) {
  logs = [];
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), {
      LOG_LEVEL: "warn",
      ...(withAppUrl && { APP_URL: APP }),
      ...(google && {
        GOOGLE_CLIENT_ID: "cid",
        GOOGLE_CLIENT_SECRET: "sec",
        GOOGLE_OAUTH_REDIRECT_URI: "https://api.test/v1/calendar/oauth/callback",
        CALENDAR_TOKEN_KEY: KEY_B64,
      }),
      ...env,
    }),
    db,
    closeDb: test.close,
    logStream: { write: (m) => void logs.push(m) },
    ...(google && { googleCalendar: google }),
  });
}

const call = (
  token: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: object
) => app.inject({ method, url, headers: bearer(token), payload });

const SETTINGS = {
  work_days: [1, 3, 5],
  work_start: "10:00",
  work_end: "16:00",
  slot_minutes: 30,
  min_notice_hours: 12,
  horizon_days: 21,
};

/** Runs connect to obtain a real signed state, then the callback with it. */
async function connectViaCallback(token = marketing) {
  const { url } = (await call(token, "POST", "/v1/calendar/connect")).json().data;
  const state = new URL(url).searchParams.get("state") as string;
  return {
    state,
    res: await app.inject({
      method: "GET",
      url: `/v1/calendar/oauth/callback?code=abc&state=${state}`,
    }),
  };
}

describe("calendar connection", () => {
  it("GET returns defaults when not connected", async () => {
    await boot(fakeGoogle());
    const res = await call(marketing, "GET", "/v1/calendar");
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({
      configured: true,
      connected: false,
      google_email: null,
      last_error: null,
      settings: {
        work_days: [1, 2, 3, 4, 5, 6],
        work_start: "09:00",
        work_end: "17:00",
        day_hours: [1, 2, 3, 4, 5, 6].map((day) => ({ day, start: "09:00", end: "17:00" })),
        slot_minutes: 60,
        min_notice_hours: 24,
        horizon_days: 14,
      },
    });
  });

  it("connect answers 503 without the Google env", async () => {
    await boot();
    expect((await call(marketing, "GET", "/v1/calendar")).json().data.configured).toBe(false);
    const res = await call(marketing, "POST", "/v1/calendar/connect");
    expect(res.statusCode).toBe(503);
    expect(res.json().message).toBe("Integrasi Google Calendar belum diatur");
  });

  it("connect returns the Google URL carrying the signed state", async () => {
    await boot(fakeGoogle());
    const res = await call(marketing, "POST", "/v1/calendar/connect");
    expect(res.statusCode).toBe(200);
    expect(res.json().data.url).toMatch(/^https:\/\/accounts\.google\.test\/auth\?state=.+\..+/);
  });

  it("the callback stores an encrypted token, replaces it on reconnect, and redirects to connected", async () => {
    await boot(fakeGoogle());
    const { res } = await connectViaCallback();
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${APP}/pengaturan/kalender?status=connected`);
    const [row] = await db.select().from(calendarConnections);
    expect(row?.orgId).toBe(ORG_A);
    expect(row?.googleEmail).toBe("mira@gmail.com");
    expect(row?.connectedBy).toBe("mk-1");
    expect(row?.refreshTokenEnc).not.toBe("plain-refresh-token");
    expect(decryptToken(row?.refreshTokenEnc as string, KEY)).toBe("plain-refresh-token");

    await call(marketing, "PUT", "/v1/calendar/settings", SETTINGS);
    await db.update(calendarConnections).set({ lastError: "Akses Google Calendar dicabut" });
    expect((await connectViaCallback()).res.statusCode).toBe(302);
    const rows = await db.select().from(calendarConnections);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lastError).toBeNull();
    expect(rows[0]?.slotMinutes).toBe(30);
    const status = (await call(marketing, "GET", "/v1/calendar")).json().data;
    expect(status).toMatchObject({ connected: true, google_email: "mira@gmail.com" });
  });

  it("a tampered or missing state, a denial or an exchange failure redirect to error and store nothing", async () => {
    await boot(fakeGoogle());
    const { state } = await connectViaCallback();
    await db.delete(calendarConnections);
    const loc = async (qs: string) => {
      const res = await app.inject({ method: "GET", url: `/v1/calendar/oauth/callback?${qs}` });
      expect(res.statusCode).toBe(302);
      return res.headers.location;
    };
    const err = `${APP}/pengaturan/kalender?status=error`;
    const [body, sig] = state.split(".") as [string, string];
    const forged = Buffer.from(
      JSON.stringify({ orgId: ORG_B, userId: "x", exp: Date.now() + 1e6 })
    ).toString("base64url");
    const bytes = Buffer.from(sig, "base64url");
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    expect(await loc(`code=abc&state=${body}.${bytes.toString("base64url")}`)).toBe(err);
    expect(await loc(`code=abc&state=${forged}.${sig}`)).toBe(err);
    expect(await loc("code=abc")).toBe(err);
    expect(await loc(`error=access_denied&state=${state}`)).toBe(err);
    expect(await db.select().from(calendarConnections)).toHaveLength(0);
    await app.close();

    await boot(
      fakeGoogle({
        exchangeCode: async () => {
          throw new Error("invalid_grant");
        },
      })
    );
    const failed = await connectViaCallback();
    expect(failed.res.headers.location).toBe(err);
    expect(await db.select().from(calendarConnections)).toHaveLength(0);
  });

  it("the callback redirects to error when the integration is not configured", async () => {
    await boot();
    const res = await app.inject({
      method: "GET",
      url: "/v1/calendar/oauth/callback?code=a&state=b",
    });
    expect(res.headers.location).toBe(`${APP}/pengaturan/kalender?status=error`);
  });

  describe("logs the reason for a callback failure, never the code or state, and redirects to error", () => {
    const err = `${APP}/pengaturan/kalender?status=error`;
    const get = (qs: string) =>
      app.inject({ method: "GET", url: `/v1/calendar/oauth/callback?${qs}` });
    const quiet = () => expect(logs.join("")).not.toMatch(/SECRET|state=/);

    it("not_configured", async () => {
      await boot();
      expect((await get("code=SECRETCODE&state=SECRETSTATE")).headers.location).toBe(err);
      expect(warned().map((l) => l.reason)).toEqual(["not_configured"]);
      quiet();
    });

    it("bad_state", async () => {
      await boot(fakeGoogle());
      logs = [];
      expect((await get("code=SECRETCODE&state=garbage")).headers.location).toBe(err);
      expect(warned().map((l) => l.reason)).toEqual(["bad_state"]);
      quiet();
    });

    it("denied", async () => {
      await boot(fakeGoogle());
      const { state } = await connectViaCallback();
      logs = [];
      expect((await get(`error=access_denied&state=${state}`)).headers.location).toBe(err);
      expect(warned().map((l) => l.reason)).toEqual(["denied"]);
      quiet();
    });

    it("exchange_failed", async () => {
      await boot(
        fakeGoogle({
          exchangeCode: async () => {
            throw new Error("invalid_grant SECRETCODE");
          },
        })
      );
      expect((await connectViaCallback()).res.headers.location).toBe(err);
      expect(warned()).toEqual([
        expect.objectContaining({ reason: "exchange_failed", err: "Error" }),
      ]);
      quiet();
    });

    it("store_failed", async () => {
      await boot(
        fakeGoogle({ exchangeCode: async () => ({ refreshToken: "r", email: "x".repeat(300) }) })
      );
      expect((await connectViaCallback()).res.headers.location).toBe(err);
      expect(warned().map((l) => l.reason)).toEqual(["store_failed"]);
      quiet();
    });
  });

  it("falls back to a relative redirect when no app URL is configured", async () => {
    await boot(fakeGoogle(), {}, false);
    const { res } = await connectViaCallback();
    expect(res.headers.location).toBe("/pengaturan/kalender?status=connected");
  });

  it("PUT validates the settings, then saves them", async () => {
    await boot(fakeGoogle());
    await connectViaCallback();
    const bad = await call(marketing, "PUT", "/v1/calendar/settings", {
      ...SETTINGS,
      work_start: "17:00",
      work_end: "09:00",
    });
    expect(bad.statusCode).toBe(422);
    for (const patch of [
      { work_days: [] },
      { work_days: [1, 1] },
      { work_days: [0, 8] },
      { work_start: "9:00" },
      { slot_minutes: 20 },
      { min_notice_hours: 169 },
      { horizon_days: 0 },
      { horizon_days: 61 },
    ]) {
      expect(
        (await call(marketing, "PUT", "/v1/calendar/settings", { ...SETTINGS, ...patch }))
          .statusCode
      ).toBe(422);
    }
    const ok = await call(marketing, "PUT", "/v1/calendar/settings", {
      ...SETTINGS,
      work_days: [5, 1, 3],
    });
    expect(ok.statusCode).toBe(200);
    const expected = {
      ...SETTINGS,
      day_hours: [1, 3, 5].map((day) => ({ day, start: "10:00", end: "16:00" })),
    };
    expect(ok.json().data).toEqual(expected);
    expect((await call(marketing, "GET", "/v1/calendar")).json().data.settings).toEqual(expected);
  });

  it("PUT day_hours stores per-day hours, sorted, and keeps the old fields consistent", async () => {
    await boot(fakeGoogle());
    await connectViaCallback();
    const { work_days: _d, work_start: _s, work_end: _e, ...rest } = SETTINGS;
    const day_hours = [
      { day: 5, start: "13:00", end: "17:30" },
      { day: 1, start: "09:00", end: "12:00" },
    ];
    const ok = await call(marketing, "PUT", "/v1/calendar/settings", { ...rest, day_hours });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toEqual({
      ...rest,
      work_days: [1, 5],
      work_start: "09:00",
      work_end: "17:30",
      day_hours: [day_hours[1], day_hours[0]],
    });
    expect((await call(marketing, "GET", "/v1/calendar")).json().data.settings.day_hours).toEqual([
      day_hours[1],
      day_hours[0],
    ]);
  });

  it("PUT day_hours rejects empty, duplicate, malformed and inverted entries", async () => {
    await boot(fakeGoogle());
    await connectViaCallback();
    const { work_days: _d, work_start: _s, work_end: _e, ...rest } = SETTINGS;
    const ok = { day: 1, start: "09:00", end: "17:00" };
    for (const day_hours of [
      [],
      [ok, { ...ok }],
      [{ ...ok, day: 8 }],
      [{ ...ok, start: "9:00" }],
      [{ ...ok, end: "24:00" }],
      [{ ...ok, start: "17:00", end: "09:00" }],
      [{ ...ok, start: "09:00", end: "09:00" }],
      Array.from({ length: 8 }, () => ok),
    ]) {
      expect(
        (await call(marketing, "PUT", "/v1/calendar/settings", { ...rest, day_hours })).statusCode
      ).toBe(422);
    }
    // Neither day_hours nor the old window.
    expect((await call(marketing, "PUT", "/v1/calendar/settings", rest)).statusCode).toBe(422);
  });

  it("PUT and DELETE answer 404 when not connected, and never touch another org", async () => {
    await boot(fakeGoogle());
    await connectViaCallback();
    for (const [method, url, payload] of [
      ["PUT", "/v1/calendar/settings", SETTINGS],
      ["DELETE", "/v1/calendar", undefined],
    ] as const) {
      const res = await call(marketingB, method, url, payload);
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe("Google Calendar belum terhubung");
    }
    expect((await call(marketingB, "GET", "/v1/calendar")).json().data.connected).toBe(false);
    expect(await db.select().from(calendarConnections)).toHaveLength(1);
  });

  it("a client role gets 403 on every management route", async () => {
    await boot(fakeGoogle());
    for (const [method, url, payload] of [
      ["GET", "/v1/calendar", undefined],
      ["POST", "/v1/calendar/connect", undefined],
      ["PUT", "/v1/calendar/settings", SETTINGS],
      ["DELETE", "/v1/calendar", undefined],
    ] as const) {
      expect((await call(client, method, url, payload)).statusCode).toBe(403);
    }
  });

  it("DELETE removes the connection", async () => {
    await boot(fakeGoogle());
    await connectViaCallback();
    expect((await call(marketing, "DELETE", "/v1/calendar")).statusCode).toBe(200);
    expect(
      await db.select().from(calendarConnections).where(eq(calendarConnections.orgId, ORG_A))
    ).toHaveLength(0);
    expect((await call(marketing, "GET", "/v1/calendar")).json().data.connected).toBe(false);
  });
});
