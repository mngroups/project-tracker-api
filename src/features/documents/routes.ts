import { presignResponseSchema } from "@mono/auth";
import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { invoiceParamsSchema } from "../billing/schema.js";
import {
  layoutBodySchema,
  letterheadParamsSchema,
  letterheadPresignBodySchema,
  letterheadSchema,
  previewBodySchema,
  putLetterheadBodySchema,
} from "./schema.js";
import type { DocumentsService } from "./service.js";

/** A PDF body: binary, so it bypasses the JSON envelope. */
const pdfResponse = { 200: z.any().describe("application/pdf") };

/** HTTP only: validate, authorize, call the service, reply. */
export const documentRoutes: FastifyPluginAsyncZod<{ service: DocumentsService }> = async (
  app,
  { service }
) => {
  const view = app.requirePermission(PERMISSIONS.view);
  const manage = app.requirePermission(PERMISSIONS.billingManage);

  app.get(
    "/v1/letterheads",
    {
      preHandler: manage,
      schema: { response: { 200: envelopeSchema(z.array(letterheadSchema)) } },
    },
    async (request, reply) => {
      reply.ok(await service.list(callerOf(request.user)));
    }
  );

  app.post(
    "/v1/letterheads/presign",
    {
      preHandler: manage,
      schema: {
        body: letterheadPresignBodySchema,
        response: { 200: envelopeSchema(presignResponseSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await service.presign(callerOf(request.user), request.body));
    }
  );

  app.put(
    "/v1/letterheads",
    {
      preHandler: manage,
      schema: {
        body: putLetterheadBodySchema,
        response: { 200: envelopeSchema(letterheadSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await service.put(callerOf(request.user), request.body));
    }
  );

  app.patch(
    "/v1/letterheads/:id/layout",
    {
      preHandler: manage,
      schema: {
        params: letterheadParamsSchema,
        body: layoutBodySchema,
        response: { 200: envelopeSchema(letterheadSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(
        await service.setLayout(callerOf(request.user), request.params.id, request.body.layout)
      );
    }
  );

  app.delete(
    "/v1/letterheads/:id",
    {
      preHandler: manage,
      schema: { params: letterheadParamsSchema, response: { 200: envelopeSchema(z.null()) } },
    },
    async (request, reply) => {
      reply.ok(await service.remove(callerOf(request.user), request.params.id));
    }
  );

  app.post(
    "/v1/letterheads/preview",
    { preHandler: manage, schema: { body: previewBodySchema, response: pdfResponse } },
    async (request, reply) => {
      const pdf = await service.preview(callerOf(request.user), request.body);
      return reply
        .type("application/pdf")
        .header("content-disposition", 'inline; filename="pratinjau.pdf"')
        .header("cache-control", "no-store")
        .send(pdf);
    }
  );

  app.get(
    "/v1/invoices/:id/pdf",
    { preHandler: view, schema: { params: invoiceParamsSchema, response: pdfResponse } },
    async (request, reply) => {
      const { filename, pdf } = await service.invoicePdf(callerOf(request.user), request.params.id);
      return reply
        .type("application/pdf")
        .header("content-disposition", `inline; filename="${filename}"`)
        .header("cache-control", "private, no-store")
        .send(pdf);
    }
  );
};
