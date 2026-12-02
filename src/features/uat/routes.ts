import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import {
  createUatBodySchema,
  scenarioResultBodySchema,
  uatMilestoneParamsSchema,
  uatProjectParamsSchema,
  uatScenarioParamsSchema,
  uatSessionSchema,
  uatViewSchema,
  updateUatBodySchema,
} from "./schema.js";
import type { UatService } from "./service.js";

/** HTTP only: validate, authorize, call the service, reply with the envelope. */
export const uatRoutes: FastifyPluginAsyncZod<{ service: UatService }> = async (
  app,
  { service }
) => {
  app.post(
    "/v1/projects/:id/milestones/:mid/uat",
    {
      preHandler: app.requirePermission(PERMISSIONS.manage),
      schema: {
        params: uatMilestoneParamsSchema,
        body: createUatBodySchema,
        response: { 201: envelopeSchema(uatSessionSchema) },
      },
    },
    async (request, reply) => {
      const { id, mid } = request.params;
      reply.ok(await service.create(callerOf(request.user), id, mid, request.body), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );

  app.get(
    "/v1/projects/:id/milestones/:mid/uat",
    {
      preHandler: app.requirePermission(PERMISSIONS.view),
      schema: {
        params: uatMilestoneParamsSchema,
        response: { 200: envelopeSchema(uatViewSchema) },
      },
    },
    async (request, reply) => {
      const { id, mid } = request.params;
      reply.ok(await service.get(callerOf(request.user), id, mid));
    }
  );

  app.patch(
    "/v1/projects/:id/uat/:sid",
    {
      preHandler: app.requirePermission(PERMISSIONS.manage),
      schema: {
        params: uatProjectParamsSchema,
        body: updateUatBodySchema,
        response: { 200: envelopeSchema(uatSessionSchema) },
      },
    },
    async (request, reply) => {
      const { id, sid } = request.params;
      reply.ok(await service.update(callerOf(request.user), id, sid, request.body));
    }
  );

  app.post(
    "/v1/projects/:id/uat/:sid/scenarios/:scid/result",
    {
      preHandler: app.requirePermission(PERMISSIONS.milestoneApprove),
      schema: {
        params: uatScenarioParamsSchema,
        body: scenarioResultBodySchema,
        response: { 200: envelopeSchema(uatSessionSchema) },
      },
    },
    async (request, reply) => {
      const { id, sid, scid } = request.params;
      reply.ok(await service.setResult(callerOf(request.user), id, sid, scid, request.body));
    }
  );

  // A calendar file, not an envelope: `text/calendar` with a download name.
  app.get(
    "/v1/projects/:id/uat/:sid/calendar.ics",
    {
      preHandler: app.requirePermission(PERMISSIONS.view),
      schema: { params: uatProjectParamsSchema, response: { 200: z.string() } },
    },
    async (request, reply) => {
      const { id, sid } = request.params;
      const { filename, body } = await service.calendar(callerOf(request.user), id, sid);
      return reply
        .type("text/calendar; charset=utf-8")
        .header("content-disposition", `attachment; filename="${filename}"`)
        .send(body);
    }
  );
};
