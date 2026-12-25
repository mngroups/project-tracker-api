import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import type { GatewayService } from "./gateway-service.js";
import { gatewayBodySchema, gatewaySchema } from "./schema.js";

/** HTTP only: validate, authorize, call the service, reply with the envelope. */
export const paymentGatewayRoutes: FastifyPluginAsyncZod<{ service: GatewayService }> = async (
  app,
  { service }
) => {
  const manage = app.requirePermission(PERMISSIONS.billingManage);
  const out = { 200: envelopeSchema(gatewaySchema) };

  app.get(
    "/v1/payment-gateway",
    { preHandler: manage, schema: { response: out } },
    async (request, reply) => {
      reply.ok(await service.get(callerOf(request.user)));
    }
  );

  app.put(
    "/v1/payment-gateway",
    { preHandler: manage, schema: { body: gatewayBodySchema, response: out } },
    async (request, reply) => {
      reply.ok(await service.put(callerOf(request.user), request.body));
    }
  );

  app.delete(
    "/v1/payment-gateway",
    { preHandler: manage, schema: { response: out } },
    async (request, reply) => {
      reply.ok(await service.disconnect(callerOf(request.user)));
    }
  );
};
