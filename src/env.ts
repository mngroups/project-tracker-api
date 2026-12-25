import { defineEnv } from "@mono/server-kit";
import { z } from "zod";

/** Comma-separated list: entries trimmed, empty ones dropped. */
const list = (fallback: string[] = []) =>
  z
    .string()
    .optional()
    .transform((raw) =>
      raw === undefined
        ? fallback
        : raw
            .split(",")
            .map((entry) => entry.trim())
            .filter(Boolean)
    );

const int = (fallback: number) => z.coerce.number().int().positive().default(fallback);

/** Canonical base64 of exactly 32 bytes. */
function isAes256Key(value: string): boolean {
  const bytes = Buffer.from(value, "base64");
  return bytes.length === 32 && bytes.toString("base64") === value;
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: int(8080),
    LOG_LEVEL: z.string().default("info"),

    DATABASE_URL: z.url(),
    DB_POOL_MAX: int(10),

    AUTH_MODE: z.enum(["credentials", "sso"]),
    AUTH_ISSUER: z.url(),
    AUTH_CLIENT_ID: z.string().min(1),
    AUTH_CLIENT_SECRET: z.string().min(1),
    AUTH_REDIRECT_URIS: list(),
    AUTH_IDP_HINT: z.string().min(1).optional(),
    // sso only: an org slug sent as org_hint, which brands the central login page. Leave it
    // unset when one deployment serves several client orgs (staff switch between them).
    AUTH_ORG_HINT: z.string().min(1).optional(),
    AUTH_POST_LOGOUT_REDIRECT_URI: z.url().optional(),

    // Service-to-service provisioning of client accounts (client_credentials). The id and
    // secret default to AUTH_CLIENT_ID / AUTH_CLIENT_SECRET; the admin base URL to the issuer's origin.
    AUTH_SERVICE_CLIENT_ID: z.string().min(1).optional(),
    AUTH_SERVICE_CLIENT_SECRET: z.string().min(1).optional(),
    AUTH_ADMIN_BASE_URL: z.url().optional(),
    // Role name given to provisioned clients in the central auth service.
    CLIENT_ROLE_NAME: z.string().min(1).default("Client"),

    CORS_ORIGINS: list(),
    // Behind a proxy that sets X-Forwarded-For (load balancer, Vercel), so `request.ip`
    // is the real client for anonymous rate limiting.
    TRUST_PROXY: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    RATE_LIMIT_MAX: int(300),
    LOGIN_RATE_LIMIT_MAX: int(10),

    // Bearer secret Vercel Cron sends to /internal/cron/*.
    CRON_SECRET: z.string().min(16),
    // Bearer secret Monexa Insight sends to /internal/reports/*. Unset → no report routes.
    REPORTS_SECRET: z.string().min(32).optional(),

    S3_BUCKET: z.string().min(1),
    S3_REGION: z.string().min(1),
    S3_ENDPOINT: z.url().optional(),
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    UPLOAD_MAX_BYTES: int(26214400),
    UPLOAD_ALLOWED_TYPES: list([
      "application/pdf",
      "image/png",
      "image/jpeg",
      "image/webp",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/zip",
      "text/plain",
      "text/csv",
    ]),

    // Client emails (see README "Client emails"). Off by default: rows queue, nothing sends.
    EMAIL_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    EMAIL_FROM: z.email().default("notifikasi@mngroup.id"),
    // Non-production: every email goes to this one inbox instead.
    EMAIL_REDIRECT_TO: z.email().optional(),
    // Signs unsubscribe links. Required once EMAIL_ENABLED is true.
    EMAIL_LINK_SECRET: z.string().min(32).optional(),
    EMAIL_DAILY_BUDGET: int(90),
    // Base URL of the FE for links in emails; defaults to the first CORS origin.
    APP_URL: z.url().optional(),
    RESEND_API_KEY: z.string().min(1).optional(),

    // Google Calendar (Discovery booking). All four or none. CALENDAR_TOKEN_KEY is a
    // base64 AES-256 key (32 bytes) that seals refresh tokens and signs the OAuth state.
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    GOOGLE_OAUTH_REDIRECT_URI: z.url().optional(),
    CALENDAR_TOKEN_KEY: z.string().min(1).optional(),

    // Online invoice payments (Midtrans). All three or none, and APP_URL with them.
    // PAYMENT_CREDENTIALS_KEY is a base64 AES-256 key that seals each org's gateway keys.
    PAYMENT_CREDENTIALS_KEY: z.string().min(1).optional(),
    PAY_LINK_SECRET: z.string().min(32).optional(),
    // Public base URL of this API, for Midtrans notification URLs.
    PUBLIC_API_URL: z.url().optional(),
  })
  .superRefine((env, ctx) => {
    if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY)) {
      ctx.addIssue({
        code: "custom",
        path: [env.S3_ACCESS_KEY_ID ? "S3_SECRET_ACCESS_KEY" : "S3_ACCESS_KEY_ID"],
        message: "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together",
      });
    }
    const google = [
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_OAUTH_REDIRECT_URI",
      "CALENDAR_TOKEN_KEY",
    ] as const;
    const googleSet = google.filter((name) => Boolean(env[name]));
    if (googleSet.length > 0 && googleSet.length < google.length) {
      for (const name of google.filter((n) => !env[n])) {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message:
            "GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI and CALENDAR_TOKEN_KEY must be set together",
        });
      }
    }
    for (const name of ["CALENDAR_TOKEN_KEY", "PAYMENT_CREDENTIALS_KEY"] as const) {
      const value = env[name];
      if (value && !isAes256Key(value)) {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: `${name} must be base64 of exactly 32 bytes`,
        });
      }
    }
    const payment = ["PAYMENT_CREDENTIALS_KEY", "PAY_LINK_SECRET", "PUBLIC_API_URL"] as const;
    const paymentUnset = payment.filter((name) => !env[name]);
    if (paymentUnset.length > 0 && paymentUnset.length < payment.length) {
      for (const name of paymentUnset) {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message:
            "PAYMENT_CREDENTIALS_KEY, PAY_LINK_SECRET and PUBLIC_API_URL must be set together",
        });
      }
    }
    if (paymentUnset.length === 0 && !env.APP_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message: "APP_URL is required when online payments are enabled",
      });
    }
    if (env.EMAIL_ENABLED && !env.EMAIL_LINK_SECRET) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_LINK_SECRET"],
        message: "EMAIL_LINK_SECRET is required when EMAIL_ENABLED is true",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Online invoice payments are configured (the schema guarantees all-or-none). */
export function paymentsEnabled(env: Env): boolean {
  return Boolean(env.PAYMENT_CREDENTIALS_KEY && env.PAY_LINK_SECRET && env.PUBLIC_API_URL);
}

/**
 * Parses `process.env` (or `source`) at boot; the error names keys, never values.
 * An empty value (`AUTH_IDP_HINT=`) counts as unset, as it does in most `.env` tooling.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const set = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  return defineEnv(envSchema, set);
}
