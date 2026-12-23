import { envelopeSchema } from "@mono/server-kit";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { callerOf } from "../../auth-context.js";
import { PERMISSIONS } from "../../permissions.js";
import { PUBLIC_RATE_LIMITS } from "../intakes/public-routes.js";
import {
  calendarStatusSchema,
  callbackQuerySchema,
  connectResultSchema,
  settingsBodySchema,
  settingsSchema,
} from "./schema.js";
import type { CalendarService } from "./service.js";

/** Marketing connects their Google Calendar here (`project.intake:manage`) and sets working hours. */
export const calendarRoutes: FastifyPluginAsyncZod<{
  service: CalendarService;
  /** Where the browser lands after Google's consent screen. */
  appUrl: string;
}> = async (app, { service, appUrl }) => {
  const manage = app.requirePermission(PERMISSIONS.intakeManage);
  const back = (status: "connected" | "error") =>
    `${appUrl.replace(/\/$/, "")}/pengaturan/kalender?status=${status}`;

  app.get(
    "/v1/calendar",
    { preHandler: manage, schema: { response: { 200: envelopeSchema(calendarStatusSchema) } } },
    async (request, reply) => {
      reply.ok(await service.status(callerOf(request.user)));
    }
  );

  app.post(
    "/v1/calendar/connect",
    { preHandler: manage, schema: { response: { 200: envelopeSchema(connectResultSchema) } } },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.ok(service.connect(callerOf(request.user)));
    }
  );

  // Google redirects the browser here: no login, the signed state names the org. Hidden from the spec.
  app.get(
    "/v1/calendar/oauth/callback",
    {
      config: { public: true, rateLimit: PUBLIC_RATE_LIMITS.read },
      schema: { hide: true, querystring: callbackQuerySchema, response: { 302: z.null() } },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const result = await service.callback(request.query);
      if (result.status === "error") {
        // Reason and error name only: never the code, state or tokens.
        request.log.warn(
          { reason: result.reason, ...(result.err && { err: result.err }) },
          "calendar oauth callback failed"
        );
      }
      return reply.redirect(back(result.status), 302);
    }
  );

  app.put(
    "/v1/calendar/settings",
    {
      preHandler: manage,
      schema: { body: settingsBodySchema, response: { 200: envelopeSchema(settingsSchema) } },
    },
    async (request, reply) => {
      reply.ok(await service.updateSettings(callerOf(request.user), request.body));
    }
  );

  app.delete(
    "/v1/calendar",
    { preHandler: manage, schema: { response: { 200: envelopeSchema(z.null()) } } },
    async (request, reply) => {
      reply.ok(await service.disconnect(callerOf(request.user)));
    }
  );
};
