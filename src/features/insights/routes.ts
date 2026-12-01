import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { insightsSchema } from "./schema.js";
import type { InsightsService } from "./service.js";

export const insightsRoutes: FastifyPluginAsyncZod<{ service: InsightsService }> = async (
  app,
  { service }
) => {
  app.get(
    "/v1/projects/:id/insights",
    {
      preHandler: app.requirePermission(PERMISSIONS.view),
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: envelopeSchema(insightsSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await service.insights(callerOf(request.user), request.params.id));
    }
  );
};
