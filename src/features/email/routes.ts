import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { PUBLIC_RATE_LIMITS } from "../intakes/public-routes.js";
import type { EmailPreferencesService } from "./preferences.js";
import { preferenceBodySchema, preferenceQuerySchema, preferenceSchema } from "./schema.js";

const open = { config: { public: true, rateLimit: PUBLIC_RATE_LIMITS.read } };

/**
 * The unsubscribe page's API: no login, the signed `t` token names the org and address. Hidden
 * from the OpenAPI spec like the intake routes. `POST /unsubscribe` is the RFC 8058 one-click
 * target that mail clients call with a form body.
 */
export const emailRoutes: FastifyPluginAsyncZod<{ service: EmailPreferencesService }> = async (
  app,
  { service }
) => {
  // One-click unsubscribe posts `List-Unsubscribe=One-Click`; the body carries nothing we need.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 1024 },
    (_request, _body, done) => done(null, {})
  );
  const ok = { 200: envelopeSchema(preferenceSchema) };

  app.get(
    "/v1/email/preferences",
    { ...open, schema: { hide: true, querystring: preferenceQuerySchema, response: ok } },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(await service.get(request.query.t));
    }
  );

  app.put(
    "/v1/email/preferences",
    {
      ...open,
      schema: {
        hide: true,
        querystring: preferenceQuerySchema,
        body: preferenceBodySchema,
        response: ok,
      },
    },
    async (request, reply) => {
      reply.ok(await service.set(request.query.t, request.body.weekly_summary));
    }
  );

  app.post(
    "/v1/email/unsubscribe",
    { ...open, schema: { hide: true, querystring: preferenceQuerySchema, response: ok } },
    async (request, reply) => {
      reply.ok(await service.set(request.query.t, false));
    }
  );
};
