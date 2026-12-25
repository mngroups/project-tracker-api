import { AppError, envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { idParamsSchema } from "../projects/schema.js";
import type { InvoicesService } from "./invoices.js";
import {
  billingProfileBodySchema,
  billingProfileSchema,
  createTermBodySchema,
  invoiceDetailSchema,
  invoiceParamsSchema,
  issueBodySchema,
  paymentBodySchema,
  paymentParamsSchema,
  pph23BodySchema,
  presetBodySchema,
  projectBillingBodySchema,
  projectBillingSchema,
  removePaymentBodySchema,
  slipBodySchema,
  slipListSchema,
  slipsQuerySchema,
  termParamsSchema,
  updateInvoiceBodySchema,
  updateTermBodySchema,
} from "./schema.js";
import type { BillingService } from "./service.js";
import type { SlipsService } from "./slips.js";

export const ROUTE_MESSAGES = { termInvoiced: "Termin ini sudah memiliki invoice" } as const;

/** HTTP only: validate, authorize, call the service, reply with the envelope. */
export const billingRoutes: FastifyPluginAsyncZod<{
  billing: BillingService;
  invoices: InvoicesService;
  slips: SlipsService;
}> = async (app, { billing, invoices, slips }) => {
  const view = app.requirePermission(PERMISSIONS.view);
  const manage = app.requirePermission(PERMISSIONS.billingManage);
  const billingOut = { 200: envelopeSchema(projectBillingSchema) };
  const invoiceOut = { 200: envelopeSchema(invoiceDetailSchema) };

  app.get(
    "/v1/billing-profile",
    {
      preHandler: manage,
      schema: { response: { 200: envelopeSchema(billingProfileSchema.nullable()) } },
    },
    async (request, reply) => {
      reply.ok(await billing.getProfile(callerOf(request.user)));
    }
  );

  app.put(
    "/v1/billing-profile",
    {
      preHandler: manage,
      schema: {
        body: billingProfileBodySchema,
        response: { 200: envelopeSchema(billingProfileSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await billing.putProfile(callerOf(request.user), request.body));
    }
  );

  app.get(
    "/v1/projects/:id/billing",
    { preHandler: view, schema: { params: idParamsSchema, response: billingOut } },
    async (request, reply) => {
      reply.ok(await billing.getProjectBilling(callerOf(request.user), request.params.id));
    }
  );

  app.put(
    "/v1/projects/:id/billing",
    {
      preHandler: manage,
      schema: { params: idParamsSchema, body: projectBillingBodySchema, response: billingOut },
    },
    async (request, reply) => {
      reply.ok(
        await billing.putProjectBilling(callerOf(request.user), request.params.id, request.body)
      );
    }
  );

  app.post(
    "/v1/projects/:id/billing/preset",
    {
      preHandler: manage,
      schema: { params: idParamsSchema, body: presetBodySchema, response: billingOut },
    },
    async (request, reply) => {
      reply.ok(await billing.applyPreset(callerOf(request.user), request.params.id, request.body));
    }
  );

  app.post(
    "/v1/projects/:id/payment-terms",
    {
      preHandler: manage,
      schema: {
        params: idParamsSchema,
        body: createTermBodySchema,
        response: { 201: envelopeSchema(projectBillingSchema) },
      },
    },
    async (request, reply) => {
      reply.ok(await billing.createTerm(callerOf(request.user), request.params.id, request.body), {
        code: 201,
        message: "Data berhasil dibuat",
      });
    }
  );

  app.patch(
    "/v1/projects/:id/payment-terms/:tid",
    {
      preHandler: manage,
      schema: { params: termParamsSchema, body: updateTermBodySchema, response: billingOut },
    },
    async (request, reply) => {
      const { id, tid } = request.params;
      reply.ok(await billing.updateTerm(callerOf(request.user), id, tid, request.body));
    }
  );

  app.delete(
    "/v1/projects/:id/payment-terms/:tid",
    { preHandler: manage, schema: { params: termParamsSchema, response: billingOut } },
    async (request, reply) => {
      const { id, tid } = request.params;
      reply.ok(await billing.deleteTerm(callerOf(request.user), id, tid));
    }
  );

  app.post(
    "/v1/projects/:id/payment-terms/:tid/invoice",
    {
      preHandler: manage,
      schema: { params: termParamsSchema, response: { 201: envelopeSchema(invoiceDetailSchema) } },
    },
    async (request, reply) => {
      const { id, tid } = request.params;
      const draft = await invoices.draftManually(callerOf(request.user), id, tid);
      if (!draft) throw new AppError(409, ROUTE_MESSAGES.termInvoiced);
      reply.ok(draft, { code: 201, message: "Data berhasil dibuat" });
    }
  );

  app.get(
    "/v1/invoices/:id",
    { preHandler: view, schema: { params: invoiceParamsSchema, response: invoiceOut } },
    async (request, reply) => {
      reply.ok(await invoices.get(callerOf(request.user), request.params.id));
    }
  );

  app.patch(
    "/v1/invoices/:id",
    {
      preHandler: manage,
      schema: { params: invoiceParamsSchema, body: updateInvoiceBodySchema, response: invoiceOut },
    },
    async (request, reply) => {
      reply.ok(await invoices.update(callerOf(request.user), request.params.id, request.body));
    }
  );

  app.post(
    "/v1/invoices/:id/issue",
    {
      preHandler: manage,
      schema: {
        params: invoiceParamsSchema,
        body: issueBodySchema.optional(),
        response: invoiceOut,
      },
    },
    async (request, reply) => {
      reply.ok(await invoices.issue(callerOf(request.user), request.params.id, request.body ?? {}));
    }
  );

  app.patch(
    "/v1/invoices/:id/pph23",
    {
      preHandler: manage,
      schema: { params: invoiceParamsSchema, body: pph23BodySchema, response: invoiceOut },
    },
    async (request, reply) => {
      const { id } = request.params;
      reply.ok(await invoices.setPph23(callerOf(request.user), id, request.body.enabled));
    }
  );

  app.post(
    "/v1/invoices/:id/pay-link/rotate",
    { preHandler: manage, schema: { params: invoiceParamsSchema, response: invoiceOut } },
    async (request, reply) => {
      reply.ok(await invoices.rotatePayLink(callerOf(request.user), request.params.id));
    }
  );

  app.post(
    "/v1/invoices/:id/void",
    { preHandler: manage, schema: { params: invoiceParamsSchema, response: invoiceOut } },
    async (request, reply) => {
      reply.ok(await invoices.void(callerOf(request.user), request.params.id));
    }
  );

  app.post(
    "/v1/invoices/:id/payments",
    {
      preHandler: manage,
      schema: { params: invoiceParamsSchema, body: paymentBodySchema, response: invoiceOut },
    },
    async (request, reply) => {
      reply.ok(await invoices.addPayment(callerOf(request.user), request.params.id, request.body));
    }
  );

  // The reason travels in a JSON body; a manual payment is deleted without one.
  app.delete(
    "/v1/invoices/:id/payments/:pid",
    {
      preHandler: manage,
      schema: {
        params: paymentParamsSchema,
        body: removePaymentBodySchema.nullish(),
        response: invoiceOut,
      },
    },
    async (request, reply) => {
      const { id, pid } = request.params;
      reply.ok(await invoices.removePayment(callerOf(request.user), id, pid, request.body?.reason));
    }
  );

  app.post(
    "/v1/invoices/:id/payments/:pid/pph23-slip",
    {
      preHandler: manage,
      schema: {
        params: paymentParamsSchema,
        body: slipBodySchema.nullish(),
        response: invoiceOut,
      },
    },
    async (request, reply) => {
      const { id, pid } = request.params;
      reply.ok(await slips.markReceived(callerOf(request.user), id, pid, request.body ?? {}));
    }
  );

  app.delete(
    "/v1/invoices/:id/payments/:pid/pph23-slip",
    { preHandler: manage, schema: { params: paymentParamsSchema, response: invoiceOut } },
    async (request, reply) => {
      const { id, pid } = request.params;
      reply.ok(await slips.unmark(callerOf(request.user), id, pid));
    }
  );

  app.get(
    "/v1/pph23-slips",
    {
      preHandler: manage,
      schema: { querystring: slipsQuerySchema, response: { 200: envelopeSchema(slipListSchema) } },
    },
    async (request, reply) => {
      reply.ok(await slips.list(callerOf(request.user), request.query));
    }
  );
};
