import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { PublicIntakeService } from "./public-service.js";
import {
  commitBodySchema,
  draftBodySchema,
  presignBodySchema,
  presignResultSchema,
  publicFileSchema,
  publicIntakeSchema,
  submitBodySchema,
  submitResultSchema,
  tokenParamsSchema,
} from "./schema.js";

/** Anonymous throttle, per client IP (see `rateLimitKey` in app.ts; real IP needs TRUST_PROXY). */
export const PUBLIC_RATE_LIMIT = { max: 10, timeWindow: "1 minute" } as const;

/**
 * The prospective client's side of "Calon project": no login, the secret token in the URL is the
 * credential. Hidden from the OpenAPI spec like the cron routes. Every route is rate limited.
 */
export const publicIntakeRoutes: FastifyPluginAsyncZod<{ service: PublicIntakeService }> = async (
  app,
  { service }
) => {
  const base = {
    config: { public: true, rateLimit: PUBLIC_RATE_LIMIT },
  };
  const hidden = { hide: true, params: tokenParamsSchema };

  app.get(
    "/v1/intake/:token",
    { ...base, schema: { ...hidden, response: { 200: envelopeSchema(publicIntakeSchema) } } },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.get(request.params.token));
    }
  );

  app.put(
    "/v1/intake/:token",
    {
      ...base,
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
      ...base,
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
      ...base,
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
      ...base,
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
