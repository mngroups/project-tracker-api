import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { idParamsSchema } from "../projects/schema.js";
import {
  listQuerySchema,
  noteBodySchema,
  noteListSchema,
  noteParamsSchema,
  noteSchema,
} from "./schema.js";
import type { NotesService } from "./service.js";

/** HTTP only: validate, authorize, call the service, reply with the envelope. */
export const noteRoutes: FastifyPluginAsyncZod<{ service: NotesService }> = async (
  app,
  { service }
) => {
  const view = app.requirePermission(PERMISSIONS.view);
  const manage = app.requirePermission(PERMISSIONS.manage);

  app.get(
    "/v1/projects/:id/notes",
    {
      preHandler: view,
      schema: {
        params: idParamsSchema,
        querystring: listQuerySchema,
        response: { 200: envelopeSchema(noteListSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await service.list(callerOf(request.user), request.params.id, request.query.limit));
    }
  );

  app.post(
    "/v1/projects/:id/notes",
    {
      preHandler: manage,
      schema: {
        params: idParamsSchema,
        body: noteBodySchema,
        response: { 201: envelopeSchema(noteSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await service.create(callerOf(request.user), request.params.id, request.body.body), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );

  app.patch(
    "/v1/projects/:id/notes/:nid",
    {
      preHandler: manage,
      schema: {
        params: noteParamsSchema,
        body: noteBodySchema,
        response: { 200: envelopeSchema(noteSchema) },
      },
    },
    async (request, reply) => {
      const { id, nid } = request.params;
      reply.ok(await service.update(callerOf(request.user), id, nid, request.body.body));
    }
  );

  app.delete(
    "/v1/projects/:id/notes/:nid",
    {
      preHandler: manage,
      schema: { params: noteParamsSchema, response: { 200: envelopeSchema(z.null()) } },
    },
    async (request, reply) => {
      const { id, nid } = request.params;
      reply.ok(await service.remove(callerOf(request.user), id, nid));
    }
  );
};
