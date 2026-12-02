import { isGranted } from "@mono/auth";
import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { notificationsQuerySchema, notificationsSchema } from "./schema.js";
import type { NotificationsService } from "./service.js";

/** HTTP only: validate, authorize, call the service, reply with the envelope. */
export const notificationRoutes: FastifyPluginAsyncZod<{ service: NotificationsService }> = async (
  app,
  { service }
) => {
  app.get(
    "/v1/notifications",
    {
      preHandler: app.requirePermission(PERMISSIONS.view),
      schema: {
        querystring: notificationsQuerySchema,
        response: { 200: envelopeSchema(notificationsSchema) },
      },
    },
    async (request, reply) => {
      const canApprove = isGranted(
        request.user?.permissions ?? new Set<string>(),
        PERMISSIONS.milestoneApprove
      );
      const canManageIntakes = isGranted(
        request.user?.permissions ?? new Set<string>(),
        PERMISSIONS.intakeManage
      );
      reply.ok(
        await service.list(
          callerOf(request.user),
          request.query.limit,
          canApprove,
          canManageIntakes
        )
      );
    }
  );
};
