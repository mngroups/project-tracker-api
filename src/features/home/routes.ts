import { isGranted } from "@mono/auth";
import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { homeSchema } from "./schema.js";
import type { HomeService } from "./service.js";

export const homeRoutes: FastifyPluginAsyncZod<{ service: HomeService }> = async (
  app,
  { service }
) => {
  app.get(
    "/v1/home",
    {
      preHandler: app.requirePermission(PERMISSIONS.view),
      schema: { response: { 200: envelopeSchema(homeSchema) } },
    },
    async (request, reply) => {
      const caller = callerOf(request.user);
      const canApprove = isGranted(
        request.user?.permissions ?? new Set<string>(),
        PERMISSIONS.milestoneApprove
      );
      reply.ok(await service.home(caller, canApprove));
    }
  );
};
