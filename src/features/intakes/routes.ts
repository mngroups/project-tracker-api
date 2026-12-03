import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import {
  approveBodySchema,
  approveResultSchema,
  createdLinkSchema,
  createLinkBodySchema,
  downloadSchema,
  fileParamsSchema,
  idParamsSchema,
  intakeDetailSchema,
  intakeListSchema,
  linkListSchema,
  listQuerySchema,
  rejectBodySchema,
} from "./schema.js";
import type { IntakesService } from "./service.js";

/** Staff side of "Calon project": `project.intake:manage`, approving needs `project.intake:approve`. */
export const intakeRoutes: FastifyPluginAsyncZod<{ service: IntakesService }> = async (
  app,
  { service }
) => {
  const manage = app.requirePermission(PERMISSIONS.intakeManage);
  const approve = app.requirePermission(PERMISSIONS.intakeApprove);
  // Tokens and temporary passwords must never sit in a shared cache.
  const noStore = (reply: { header(k: string, v: string): unknown }) =>
    reply.header("cache-control", "no-store");

  app.get(
    "/v1/intakes",
    {
      preHandler: manage,
      schema: { querystring: listQuerySchema, response: { 200: envelopeSchema(intakeListSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.list(callerOf(request.user), request.query));
    }
  );

  app.get(
    "/v1/intakes/:id",
    {
      preHandler: manage,
      schema: { params: idParamsSchema, response: { 200: envelopeSchema(intakeDetailSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.detail(callerOf(request.user), request.params.id));
    }
  );

  app.get(
    "/v1/intakes/:id/files/:fileId/download",
    {
      preHandler: manage,
      schema: { params: fileParamsSchema, response: { 200: envelopeSchema(downloadSchema) } },
    },
    async (request, reply) => {
      const { id, fileId } = request.params;
      reply.ok(await service.download(callerOf(request.user), id, fileId));
    }
  );

  app.post(
    "/v1/intakes/:id/reject",
    {
      preHandler: manage,
      schema: {
        params: idParamsSchema,
        body: rejectBodySchema,
        response: { 200: envelopeSchema(z.null()) },
      },
    },
    async (request, reply) => {
      reply.ok(
        await service.reject(callerOf(request.user), request.params.id, request.body.reason)
      );
    }
  );

  app.post(
    "/v1/intakes/:id/approve",
    {
      preHandler: approve,
      schema: {
        params: idParamsSchema,
        body: approveBodySchema,
        response: { 200: envelopeSchema(approveResultSchema) },
      },
    },
    async (request, reply) => {
      noStore(reply);
      reply.ok(await service.approve(callerOf(request.user), request.params.id, request.body));
    }
  );

  app.get(
    "/v1/intake-links",
    { preHandler: manage, schema: { response: { 200: envelopeSchema(linkListSchema) } } },
    async (request, reply) => {
      reply.ok(await service.links(callerOf(request.user)));
    }
  );

  app.post(
    "/v1/intake-links",
    {
      preHandler: manage,
      schema: { body: createLinkBodySchema, response: { 201: envelopeSchema(createdLinkSchema) } },
    },
    async (request, reply) => {
      noStore(reply);
      reply.ok(await service.createLink(callerOf(request.user), request.body), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );

  app.post(
    "/v1/intake-links/:id/revoke",
    {
      preHandler: manage,
      schema: { params: idParamsSchema, response: { 200: envelopeSchema(z.null()) } },
    },
    async (request, reply) => {
      reply.ok(await service.revokeLink(callerOf(request.user), request.params.id));
    }
  );
};
