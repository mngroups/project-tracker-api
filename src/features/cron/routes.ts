import { timingSafeEqual } from "node:crypto";
import { AppError, envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { cronResultSchema } from "../insights/schema.js";

export type CronJobs = {
  /** Snapshots for the WITA day; returns the number of projects processed. */
  daily: () => Promise<number>;
  /** Weekly update generator; returns the number of projects processed. */
  weekly: () => Promise<number>;
};

function secretMatches(header: string | undefined, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Vercel Cron endpoints: bearer `CRON_SECRET`, hidden from the spec and rate limits. */
export const cronRoutes: FastifyPluginAsyncZod<{ secret: string; jobs: CronJobs }> = async (
  app,
  { secret, jobs }
) => {
  const guard = async (request: { headers: { authorization?: string } }) => {
    if (!secretMatches(request.headers.authorization, secret)) {
      throw new AppError(401, "Tidak diizinkan");
    }
  };
  const opts = {
    onRequest: guard,
    // `public` skips the JWT hook; the secret guard replaces it.
    config: { public: true, rateLimit: false as const },
  };
  const result = envelopeSchema(cronResultSchema);

  app.get(
    "/internal/cron/daily",
    { ...opts, schema: { hide: true, response: { 200: result } } },
    async (_request, reply) => {
      reply.ok({ processed: await jobs.daily() });
    }
  );
  app.get(
    "/internal/cron/weekly",
    { ...opts, schema: { hide: true, response: { 200: result } } },
    async (_request, reply) => {
      reply.ok({ processed: await jobs.weekly() });
    }
  );
};
