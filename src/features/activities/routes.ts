import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { feedQuerySchema, feedSchema, projectParamsSchema, unseenSchema } from "./schema.js";
import type { ActivitiesService } from "./service.js";

/** HTTP only: validate, authorize, call the service, reply with the envelope. */
export const activityRoutes: FastifyPluginAsyncZod<{ service: ActivitiesService }> = async (
  app,
  { service }
) => {
  const view = app.requirePermission(PERMISSIONS.view);

  app.get(
    "/v1/projects/:id/activities",
    {
      preHandler: view,
      schema: {
        params: projectParamsSchema,
        querystring: feedQuerySchema,
        response: { 200: envelopeSchema(feedSchema) },
      },
    },
    async (request, reply) => {
      const { page, page_size } = request.query;
      reply.ok(await service.feed(callerOf(request.user), request.params.id, page, page_size));
    }
  );

  app.post(
    "/v1/projects/:id/seen",
    {
      preHandler: view,
      schema: { params: projectParamsSchema, response: { 200: envelopeSchema(z.null()) } },
    },
    async (request, reply) => {
      reply.ok(await service.markSeen(callerOf(request.user), request.params.id));
    }
  );

  app.post(
    "/v1/activities/seen",
    { preHandler: view, schema: { response: { 200: envelopeSchema(z.null()) } } },
    async (request, reply) => {
      reply.ok(await service.markAllSeen(callerOf(request.user)));
    }
  );

  app.get(
    "/v1/activities/unseen",
    { preHandler: view, schema: { response: { 200: envelopeSchema(unseenSchema) } } },
    async (request, reply) => {
      reply.ok(await service.unseen(callerOf(request.user)));
    }
  );
};
