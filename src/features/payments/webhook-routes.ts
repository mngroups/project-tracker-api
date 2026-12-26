import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { NOTIFICATION_RESULTS, type Settlement } from "./settlement.js";

/** Midtrans retries and bursts; a client's IP is not involved, so this is per Midtrans egress. */
const WEBHOOK_RATE_LIMIT = { max: 120, timeWindow: "1 minute" };

/**
 * Midtrans' payment notifications. Public and hidden from the OpenAPI spec: the signature is
 * the credential. The body is checked by the service, so a malformed one answers 400 (not the
 * kit's 422 for user input) and is never logged.
 */
export const midtransWebhookRoutes: FastifyPluginAsyncZod<{ service: Settlement }> = async (
  app,
  { service }
) => {
  app.post(
    "/v1/webhooks/midtrans/:publicId",
    {
      config: { public: true, rateLimit: WEBHOOK_RATE_LIMIT },
      schema: {
        hide: true,
        params: z.object({ publicId: z.string() }),
        body: z.unknown(),
        response: { 200: envelopeSchema(z.object({ result: z.enum(NOTIFICATION_RESULTS) })) },
      },
    },
    async (request, reply) => {
      reply.ok({ result: await service.receive(request.params.publicId, request.body) });
    }
  );
};
