import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { loadEnv, paymentsEnabled } from "../env.js";

const minimal = {
  DATABASE_URL: "postgres://monexa:monexa@localhost:5432/monexa",
  AUTH_MODE: "credentials",
  AUTH_ISSUER: "http://localhost:9000",
  AUTH_CLIENT_ID: "monexa-app",
  AUTH_CLIENT_SECRET: "dev-secret",
  CRON_SECRET: "dev-cron-secret-0123456789",
  S3_BUCKET: "monexa-dev",
  S3_REGION: "us-east-1",
};

describe("loadEnv", () => {
  it("applies defaults to a minimal env", () => {
    const env = loadEnv(minimal);
    expect(env).toMatchObject({
      NODE_ENV: "development",
      PORT: 8080,
      LOG_LEVEL: "info",
      DB_POOL_MAX: 10,
      AUTH_REDIRECT_URIS: [],
      CORS_ORIGINS: [],
      CLIENT_ROLE_NAME: "Client",
      RATE_LIMIT_MAX: 300,
      LOGIN_RATE_LIMIT_MAX: 10,
      TRUST_PROXY: false,
      S3_FORCE_PATH_STYLE: false,
      UPLOAD_MAX_BYTES: 26214400,
      UPLOAD_ALLOWED_TYPES: expect.arrayContaining(["application/pdf", "image/webp", "text/csv"]),
    });
  });

  it("trims list entries and drops empty ones", () => {
    const env = loadEnv({
      ...minimal,
      AUTH_REDIRECT_URIS: " http://a/cb , ,http://b/cb,",
      CORS_ORIGINS: "http://localhost:3000, ",
      UPLOAD_ALLOWED_TYPES: "image/png ,,",
    });
    expect(env.AUTH_REDIRECT_URIS).toEqual(["http://a/cb", "http://b/cb"]);
    expect(env.CORS_ORIGINS).toEqual(["http://localhost:3000"]);
    expect(env.UPLOAD_ALLOWED_TYPES).toEqual(["image/png"]);
  });

  it("parses booleans and numbers from strings", () => {
    const env = loadEnv({
      ...minimal,
      S3_FORCE_PATH_STYLE: "true",
      PORT: "3001",
      DB_POOL_MAX: "2",
    });
    expect(env).toMatchObject({ S3_FORCE_PATH_STYLE: true, PORT: 3001, DB_POOL_MAX: 2 });
  });

  it("requires S3 credentials as a pair", () => {
    expect(() => loadEnv({ ...minimal, S3_ACCESS_KEY_ID: "minio" })).toThrow(
      /S3_SECRET_ACCESS_KEY: /
    );
    expect(() => loadEnv({ ...minimal, S3_SECRET_ACCESS_KEY: "minio12345" })).toThrow(
      /S3_ACCESS_KEY_ID: /
    );
    expect(() =>
      loadEnv({ ...minimal, S3_ACCESS_KEY_ID: "minio", S3_SECRET_ACCESS_KEY: "minio12345" })
    ).not.toThrow();
  });

  it("requires the Google Calendar variables all together", () => {
    const key = Buffer.alloc(32, 1).toString("base64");
    const full = {
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
      GOOGLE_OAUTH_REDIRECT_URI: "http://localhost:8080/cb",
      CALENDAR_TOKEN_KEY: key,
    };
    expect(() => loadEnv({ ...minimal })).not.toThrow();
    expect(() => loadEnv({ ...minimal, ...full })).not.toThrow();
    expect(() => loadEnv({ ...minimal, GOOGLE_CLIENT_ID: "id" })).toThrow(/GOOGLE_CLIENT_SECRET: /);
    const { CALENDAR_TOKEN_KEY: _omit, ...noKey } = full;
    expect(() => loadEnv({ ...minimal, ...noKey })).toThrow(/CALENDAR_TOKEN_KEY: /);
  });

  it("rejects a CALENDAR_TOKEN_KEY that is not 32 bytes", () => {
    const short = Buffer.alloc(16, 1).toString("base64");
    expect(() =>
      loadEnv({
        ...minimal,
        GOOGLE_CLIENT_ID: "id",
        GOOGLE_CLIENT_SECRET: "secret",
        GOOGLE_OAUTH_REDIRECT_URI: "http://localhost:8080/cb",
        CALENDAR_TOKEN_KEY: short,
      })
    ).toThrow(/CALENDAR_TOKEN_KEY: /);
  });

  it("rejects a CALENDAR_TOKEN_KEY that is not canonical base64", () => {
    const good = Buffer.alloc(32, 1).toString("base64");
    expect(() =>
      loadEnv({
        ...minimal,
        GOOGLE_CLIENT_ID: "id",
        GOOGLE_CLIENT_SECRET: "secret",
        GOOGLE_OAUTH_REDIRECT_URI: "http://localhost:8080/cb",
        CALENDAR_TOKEN_KEY: `${good.slice(0, 10)}!!${good.slice(10)}`,
      })
    ).toThrow(/CALENDAR_TOKEN_KEY: /);
  });

  it("names a missing variable without echoing any value", () => {
    const { DATABASE_URL: _omit, ...rest } = minimal;
    let message = "";
    try {
      loadEnv({ ...rest, AUTH_MODE: "magic" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("AUTH_MODE");
    expect(message).not.toContain("dev-secret");
    expect(message).not.toContain("magic");
  });

  it("treats empty values as unset", () => {
    const env = loadEnv({ ...minimal, AUTH_IDP_HINT: "", AUTH_ORG_HINT: "", PORT: "" });
    expect(env.AUTH_IDP_HINT).toBeUndefined();
    expect(env.AUTH_ORG_HINT).toBeUndefined();
    expect(env.PORT).toBe(8080);
  });

  it("email is off by default and needs no secret", () => {
    const env = loadEnv(minimal);
    expect(env.EMAIL_ENABLED).toBe(false);
    expect(env.EMAIL_FROM).toBe("notifikasi@mngroup.id");
    expect(env.EMAIL_DAILY_BUDGET).toBe(90);
    expect(env.EMAIL_LINK_SECRET).toBeUndefined();
  });

  it("EMAIL_ENABLED=true requires EMAIL_LINK_SECRET of 32+ chars", () => {
    expect(() => loadEnv({ ...minimal, EMAIL_ENABLED: "true" })).toThrow(/EMAIL_LINK_SECRET/);
    expect(() =>
      loadEnv({ ...minimal, EMAIL_ENABLED: "true", EMAIL_LINK_SECRET: "short" })
    ).toThrow(/EMAIL_LINK_SECRET/);
    const env = loadEnv({ ...minimal, EMAIL_ENABLED: "true", EMAIL_LINK_SECRET: "x".repeat(32) });
    expect(env.EMAIL_ENABLED).toBe(true);
  });

  const payments = {
    PAYMENT_CREDENTIALS_KEY: Buffer.alloc(32, 2).toString("base64"),
    PAY_LINK_SECRET: "p".repeat(32),
    PUBLIC_API_URL: "https://api.example.test",
    APP_URL: "https://app.example.test",
  };

  it("rejects PAYMENT_CREDENTIALS_KEY without PAY_LINK_SECRET and PUBLIC_API_URL", () => {
    const load = () =>
      loadEnv({ ...minimal, PAYMENT_CREDENTIALS_KEY: payments.PAYMENT_CREDENTIALS_KEY });
    expect(load).toThrow(/PAY_LINK_SECRET: /);
    expect(load).toThrow(/PUBLIC_API_URL: /);
    expect(load).toThrow(
      /PAYMENT_CREDENTIALS_KEY, PAY_LINK_SECRET and PUBLIC_API_URL must be set together/
    );
  });

  it("rejects a PAYMENT_CREDENTIALS_KEY that is not 32 bytes", () => {
    const short = Buffer.alloc(16, 2).toString("base64");
    expect(() => loadEnv({ ...minimal, ...payments, PAYMENT_CREDENTIALS_KEY: short })).toThrow(
      /PAYMENT_CREDENTIALS_KEY: /
    );
  });

  it("rejects a PAY_LINK_SECRET shorter than 32 characters", () => {
    expect(() => loadEnv({ ...minimal, ...payments, PAY_LINK_SECRET: "short" })).toThrow(
      /PAY_LINK_SECRET: /
    );
  });

  it("requires APP_URL when payments are enabled", () => {
    const { APP_URL: _omit, ...noApp } = payments;
    expect(() => loadEnv({ ...minimal, ...noApp })).toThrow(/APP_URL: /);
  });

  it("paymentsEnabled is false when unset", () => {
    expect(paymentsEnabled(loadEnv(minimal))).toBe(false);
    expect(paymentsEnabled(loadEnv({ ...minimal, ...payments }))).toBe(true);
  });

  it("accepts the committed .env.example", () => {
    const example = parseEnv(readFileSync(join(import.meta.dirname, "../../.env.example"), "utf8"));
    expect(() => loadEnv(example)).not.toThrow();
  });
});
