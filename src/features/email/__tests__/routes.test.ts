import type { DevIssuer } from "@mono/server-kit/dev";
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
import { buildApp, redactIntakeUrl } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { emailPreferences } from "../../../db/schema/index.js";
import { signPreferenceToken } from "../token.js";

const SECRET = "k".repeat(32);
let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let logs: string[];

beforeAll(async () => {
  issuer = await startTestIssuer();
});
beforeEach(async () => {
  logs = [];
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), { EMAIL_LINK_SECRET: SECRET, LOG_LEVEL: "info" }),
    db: test.db,
    closeDb: test.close,
    logStream: { write: (m) => void logs.push(m) },
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const tokenA = () => signPreferenceToken(SECRET, ORG_A, "Jane@Klien.id");
const url = (path: string, t: string) => `/v1/email/${path}?t=${encodeURIComponent(t)}`;

describe("email preferences", () => {
  it("routes work without a bearer token", async () => {
    const res = await app.inject({ url: url("preferences", tokenA()) });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ email: "j***@klien.id", weekly_summary: true });
  });

  it("a tampered token is refused with 422", async () => {
    const [payload] = tokenA().split(".");
    const bad = `${payload}.AAAA`;
    const res = await app.inject({ url: url("preferences", bad) });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe("Tautan tidak valid atau sudah kedaluwarsa");
    const put = await app.inject({
      method: "PUT",
      url: url("preferences", bad),
      payload: { weekly_summary: false },
    });
    expect(put.statusCode).toBe(422);
    expect((await app.inject({ method: "POST", url: url("unsubscribe", "x") })).statusCode).toBe(
      422
    );
  });

  it("unsubscribe then undo round-trips weekly_summary", async () => {
    const off = await app.inject({
      method: "PUT",
      url: url("preferences", tokenA()),
      payload: { weekly_summary: false },
    });
    expect(off.json().data).toEqual({ email: "j***@klien.id", weekly_summary: false });
    expect(
      (await app.inject({ url: url("preferences", tokenA()) })).json().data.weekly_summary
    ).toBe(false);
    const on = await app.inject({
      method: "PUT",
      url: url("preferences", tokenA()),
      payload: { weekly_summary: true },
    });
    expect(on.json().data.weekly_summary).toBe(true);
    expect(await db.select().from(emailPreferences)).toHaveLength(1);
  });

  it("one-click POST with a form body unsubscribes", async () => {
    const res = await app.inject({
      method: "POST",
      url: url("unsubscribe", tokenA()),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(emailPreferences);
    expect(row).toMatchObject({ orgId: ORG_A, email: "jane@klien.id", weeklySummary: false });
    const empty = await app.inject({ method: "POST", url: url("unsubscribe", tokenA()) });
    expect(empty.statusCode).toBe(200);
  });

  it("the token for org A cannot change org B's row", async () => {
    await db.insert(emailPreferences).values({ orgId: ORG_B, email: "jane@klien.id" });
    await app.inject({ method: "POST", url: url("unsubscribe", tokenA()) });
    const rows = await db.select().from(emailPreferences);
    expect(rows.find((r) => r.orgId === ORG_B)?.weeklySummary).toBe(true);
    expect(rows.find((r) => r.orgId === ORG_A)?.weeklySummary).toBe(false);
  });

  it("never logs the token", async () => {
    const t = tokenA();
    await app.inject({ url: url("preferences", t) });
    expect(logs.join("")).not.toContain(encodeURIComponent(t).slice(0, 20));
    expect(redactIntakeUrl("/v1/email/preferences?t=abc&x=1")).toBe(
      "/v1/email/preferences?t=:token&x=1"
    );
  });

  it("a signed-in user gets the same answer", async () => {
    const pm = await tokenFor(issuer, ["project:all"]);
    const res = await app.inject({ url: url("preferences", tokenA()), headers: bearer(pm) });
    expect(res.statusCode).toBe(200);
  });
});
