import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { idParamsSchema } from "../projects/schema.js";
import { weeklyUpdateSchema } from "./schema.js";
import type { UpdatesService } from "./service.js";

export const updateRoutes: FastifyPluginAsyncZod<{ service: UpdatesService }> = async (
  app,
  { service }
) => {
  app.get(
    "/v1/projects/:id/updates/latest",
    {
      preHandler: app.requirePermission(PERMISSIONS.view),
      schema: {
        params: idParamsSchema,
        response: { 200: envelopeSchema(weeklyUpdateSchema.nullable()) },
      },
    },
    async (request, reply) => {
      reply.ok(await service.latest(callerOf(request.user), request.params.id));
    }
  );
};
