import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { PUBLIC_RATE_LIMITS } from "../intakes/public-routes.js";
import type { PayService } from "./pay-service.js";
import { checkoutSchema, payTokenParamsSchema, payViewSchema } from "./schema.js";

const limit = (rateLimit: (typeof PUBLIC_RATE_LIMITS)["read" | "submit"]) => ({
  config: { public: true, rateLimit },
});

/**
 * The client's side of a pay link: no login, the secret token in the URL is the credential.
 * Hidden from the OpenAPI spec like the intake public routes. Every route is rate limited.
 */
export const publicPayRoutes: FastifyPluginAsyncZod<{ service: PayService }> = async (
  app,
  { service }
) => {
  const hidden = { hide: true, params: payTokenParamsSchema };
  // Set before anything can refuse, so errors are not cached either.
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });

  app.get(
    "/v1/pay/:token",
    {
      ...limit(PUBLIC_RATE_LIMITS.read),
      schema: { ...hidden, response: { 200: envelopeSchema(payViewSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.view(request.params.token));
    }
  );

  app.post(
    "/v1/pay/:token/checkout",
    {
      ...limit(PUBLIC_RATE_LIMITS.submit),
      schema: { ...hidden, response: { 200: envelopeSchema(checkoutSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.checkout(request.params.token));
    }
  );

  app.get(
    "/v1/pay/:token/pdf",
    {
      ...limit(PUBLIC_RATE_LIMITS.read),
      schema: { ...hidden, response: { 200: z.any().describe("application/pdf") } },
    },
    async (request, reply) => {
      const { filename, pdf } = await service.pdf(request.params.token);
      return reply
        .type("application/pdf")
        .header("content-disposition", `inline; filename="${filename}"`)
        .send(pdf);
    }
  );
};
