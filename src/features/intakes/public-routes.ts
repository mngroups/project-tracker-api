import { envelopeSchema } from "@mono/server-kit";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { PublicIntakeService } from "./public-service.js";
import {
  commitBodySchema,
  draftBodySchema,
  presignBodySchema,
  presignResultSchema,
  publicFileSchema,
  publicIntakeSchema,
  slotsSchema,
  submitBodySchema,
  submitResultSchema,
  tokenParamsSchema,
} from "./schema.js";

/**
 * Anonymous throttles, per client IP (see `rateLimitKey` in app.ts; the real IP needs
 * TRUST_PROXY). Reads and autosaves are frequent, uploads less so, submitting is rare.
 */
export const PUBLIC_RATE_LIMITS = {
  read: { max: 60, timeWindow: "1 minute" },
  upload: { max: 30, timeWindow: "1 minute" },
  submit: { max: 10, timeWindow: "1 minute" },
  /**
   * The marketing site posts from its server, so many visitors can share one egress IP: its
   * website-lead-v1 submits get a wider per-IP budget.
   */
  slots: { max: 10, timeWindow: "1 minute" },
  submitWebsite: { max: 60, timeWindow: "1 minute" },
} as const;
const limit = (rateLimit: (typeof PUBLIC_RATE_LIMITS)[keyof typeof PUBLIC_RATE_LIMITS]) => ({
  config: { public: true, rateLimit },
});

/**
 * The prospective client's side of "Calon project": no login, the secret token in the URL is the
 * credential. Hidden from the OpenAPI spec like the cron routes. Every route is rate limited.
 */
export const publicIntakeRoutes: FastifyPluginAsyncZod<{ service: PublicIntakeService }> = async (
  app,
  { service }
) => {
  const hidden = { hide: true, params: tokenParamsSchema };

  app.get(
    "/v1/intake/:token",
    {
      ...limit(PUBLIC_RATE_LIMITS.read),
      schema: { ...hidden, response: { 200: envelopeSchema(publicIntakeSchema) } },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.get(request.params.token));
    }
  );

  app.get(
    "/v1/intake/:token/slots",
    {
      ...limit(PUBLIC_RATE_LIMITS.slots),
      schema: { ...hidden, response: { 200: envelopeSchema(slotsSchema) } },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.slots(request.params.token));
    }
  );

  app.put(
    "/v1/intake/:token",
    {
      ...limit(PUBLIC_RATE_LIMITS.read),
      schema: {
        ...hidden,
        body: draftBodySchema,
        response: { 200: envelopeSchema(publicIntakeSchema) },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.saveDraft(request.params.token, request.body));
    }
  );

  app.post(
    "/v1/intake/:token/submit",
    {
      config: {
        public: true,
        rateLimit: {
          ...PUBLIC_RATE_LIMITS.submit,
          // Runs in preHandler, so the body is parsed (and its form_version defaulted).
          max: (request: FastifyRequest) =>
            (request.body as { form_version?: string } | undefined)?.form_version ===
            "website-lead-v1"
              ? PUBLIC_RATE_LIMITS.submitWebsite.max
              : PUBLIC_RATE_LIMITS.submit.max,
        },
      },
      schema: {
        ...hidden,
        body: submitBodySchema,
        response: { 200: envelopeSchema(submitResultSchema) },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.submit(request.params.token, request.body));
    }
  );

  app.post(
    "/v1/intake/:token/files/presign",
    {
      ...limit(PUBLIC_RATE_LIMITS.upload),
      schema: {
        ...hidden,
        body: presignBodySchema,
        response: { 200: envelopeSchema(presignResultSchema) },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.presign(request.params.token, request.body));
    }
  );

  app.post(
    "/v1/intake/:token/files",
    {
      ...limit(PUBLIC_RATE_LIMITS.upload),
      schema: {
        ...hidden,
        body: commitBodySchema,
        response: { 201: envelopeSchema(publicFileSchema) },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.commitFile(request.params.token, request.body), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );
};
