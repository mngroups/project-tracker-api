import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import {
  createBodySchema,
  idParamsSchema,
  inviteResultSchema,
  leadDetailSchema,
  leadListSchema,
  listQuerySchema,
  noteBodySchema,
  patchBodySchema,
} from "./schema.js";
import type { LeadsService } from "./service.js";

/** The "Calon client" pipeline: every route needs `project.intake:manage`. */
export const leadRoutes: FastifyPluginAsyncZod<{ service: LeadsService }> = async (
  app,
  { service }
) => {
  const manage = app.requirePermission(PERMISSIONS.intakeManage);
  const detail = { 200: envelopeSchema(leadDetailSchema) };

  app.get(
    "/v1/leads",
    {
      preHandler: manage,
      schema: { querystring: listQuerySchema, response: { 200: envelopeSchema(leadListSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.list(callerOf(request.user), request.query));
    }
  );

  app.post(
    "/v1/leads",
    {
      preHandler: manage,
      schema: { body: createBodySchema, response: { 201: envelopeSchema(leadDetailSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.create(callerOf(request.user), request.body), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );

  app.get(
    "/v1/leads/:id",
    { preHandler: manage, schema: { params: idParamsSchema, response: detail } },
    async (request, reply) => {
      reply.ok(await service.detail(callerOf(request.user), request.params.id));
    }
  );

  app.patch(
    "/v1/leads/:id",
    {
      preHandler: manage,
      schema: { params: idParamsSchema, body: patchBodySchema, response: detail },
    },
    async (request, reply) => {
      reply.ok(await service.update(callerOf(request.user), request.params.id, request.body));
    }
  );

  app.post(
    "/v1/leads/:id/take-over",
    { preHandler: manage, schema: { params: idParamsSchema, response: detail } },
    async (request, reply) => {
      reply.ok(await service.takeOver(callerOf(request.user), request.params.id));
    }
  );

  app.post(
    "/v1/leads/:id/notes",
    {
      preHandler: manage,
      schema: { params: idParamsSchema, body: noteBodySchema, response: detail },
    },
    async (request, reply) => {
      reply.ok(await service.addNote(callerOf(request.user), request.params.id, request.body));
    }
  );

  app.post(
    "/v1/leads/:id/invite",
    {
      preHandler: manage,
      schema: {
        params: idParamsSchema,
        response: { 201: envelopeSchema(inviteResultSchema) },
      },
    },
    async (request, reply) => {
      // The raw token must never sit in a shared cache.
      reply.header("cache-control", "no-store");
      reply.ok(await service.invite(callerOf(request.user), request.params.id), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );
};
