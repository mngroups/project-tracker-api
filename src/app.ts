import { readFileSync } from "node:fs";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import {
  AppError,
  auth,
  createPresigner,
  createServerOptions,
  envelope,
  errorHandler,
  health,
  requestId,
} from "@mono/server-kit";
import { sql } from "drizzle-orm";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Db } from "./db/client.js";
import { type Env, paymentsEnabled } from "./env.js";
import { createActivityRecorder } from "./features/activities/recorder.js";
import { createActivitiesRepository } from "./features/activities/repository.js";
import { activityRoutes } from "./features/activities/routes.js";
import { createActivitiesService } from "./features/activities/service.js";
import { projectAttachmentRoutes } from "./features/attachments/project-routes.js";
import { createAttachmentsRepository } from "./features/attachments/repository.js";
import { attachmentRoutes } from "./features/attachments/routes.js";
import { createAttachmentsService } from "./features/attachments/service.js";
import { createInvoicesService, jakartaToday } from "./features/billing/invoices.js";
import { createBillingRepository } from "./features/billing/repository.js";
import { billingRoutes } from "./features/billing/routes.js";
import type { LetterheadLayout } from "./features/billing/schema.js";
import { createBillingService } from "./features/billing/service.js";
import { createSlipsService } from "./features/billing/slips.js";
import { createBillingTriggers } from "./features/billing/triggers.js";
import { createBooking } from "./features/calendar/booking.js";
import { createCalendarRepository } from "./features/calendar/repository.js";
import { calendarRoutes } from "./features/calendar/routes.js";
import { createCalendarService, type GoogleCalendarClient } from "./features/calendar/service.js";
import { cronRoutes } from "./features/cron/routes.js";
import { createLetterheadRepository } from "./features/documents/letterhead-repository.js";
import { fetchLogo } from "./features/documents/logo.js";
import { documentRoutes } from "./features/documents/routes.js";
import { createDocumentsService } from "./features/documents/service.js";
import { createEmailDispatcher } from "./features/email/dispatcher.js";
import {
  enqueueReminders,
  enqueueWeeklySummaries,
  reconcileActionEmails,
} from "./features/email/jobs.js";
import { createEmailNotifier } from "./features/email/notifier.js";
import { POWERED_BY_LOGO } from "./features/email/powered-by-logo.js";
import { createEmailPreferencesService } from "./features/email/preferences.js";
import { createRelevance } from "./features/email/relevance.js";
import { createEmailRepository } from "./features/email/repository.js";
import { emailRoutes } from "./features/email/routes.js";
import { createStaffNotifier } from "./features/email/staff-notifier.js";
import { createHomeRepository } from "./features/home/repository.js";
import { homeRoutes } from "./features/home/routes.js";
import { createHomeService } from "./features/home/service.js";
import { createInsightsRepository } from "./features/insights/repository.js";
import { insightsRoutes } from "./features/insights/routes.js";
import { createInsightsService } from "./features/insights/service.js";
import { takeDailySnapshots, utcToday } from "./features/insights/snapshots.js";
import { publicIntakeRoutes } from "./features/intakes/public-routes.js";
import { createPublicIntakeService } from "./features/intakes/public-service.js";
import { createIntakesRepository } from "./features/intakes/repository.js";
import { intakeRoutes } from "./features/intakes/routes.js";
import { createIntakesService } from "./features/intakes/service.js";
import { createLeadHooks } from "./features/leads/hooks.js";
import { createLeadLinker } from "./features/leads/link.js";
import { createLeadsRepository } from "./features/leads/repository.js";
import { leadRoutes } from "./features/leads/routes.js";
import { createLeadsService } from "./features/leads/service.js";
import { createMilestonesRepository } from "./features/milestones/repository.js";
import { milestoneRoutes } from "./features/milestones/routes.js";
import { createMilestonesService, type MilestonesService } from "./features/milestones/service.js";
import { createNotesRepository } from "./features/notes/repository.js";
import { noteRoutes } from "./features/notes/routes.js";
import { createNotesService } from "./features/notes/service.js";
import { notificationRoutes } from "./features/notifications/routes.js";
import { createNotificationsService } from "./features/notifications/service.js";
import { paymentGatewayRoutes } from "./features/payments/gateway-routes.js";
import { createGatewayService } from "./features/payments/gateway-service.js";
import { createPayLinks, createPayService } from "./features/payments/pay-service.js";
import { publicPayRoutes } from "./features/payments/public-routes.js";
import { createPaymentsRepository } from "./features/payments/repository.js";
import { createSettlement } from "./features/payments/settlement.js";
import { midtransWebhookRoutes } from "./features/payments/webhook-routes.js";
import { createProjectsRepository } from "./features/projects/repository.js";
import { projectRoutes } from "./features/projects/routes.js";
import { createProjectsService } from "./features/projects/service.js";
import { createReportsRepository } from "./features/reports/repository.js";
import { reportRoutes } from "./features/reports/routes.js";
import { createReportsService } from "./features/reports/service.js";
import { createTasksRepository } from "./features/tasks/repository.js";
import { taskRoutes } from "./features/tasks/routes.js";
import { createTasksService } from "./features/tasks/service.js";
import { createUatHooks } from "./features/uat/hooks.js";
import { createUatRepository } from "./features/uat/repository.js";
import { uatRoutes } from "./features/uat/routes.js";
import { createUatService, type UatService } from "./features/uat/service.js";
import { generateWeeklyUpdates, previousMonday } from "./features/updates/generator.js";
import { createUpdatesRepository } from "./features/updates/repository.js";
import { updateRoutes } from "./features/updates/routes.js";
import { createUpdatesService } from "./features/updates/service.js";
import { type AuthDirectory, createAuthDirectory } from "./integrations/auth-directory.js";
import { type AuthProvisioner, createAuthProvisioner } from "./integrations/auth-provisioning.js";
import { createEmailTransport, type EmailTransport } from "./integrations/email/transport.js";
import { createGoogleCalendar } from "./integrations/google/calendar.js";
import { deriveKey } from "./integrations/google/crypto.js";

/** App copy that complements the kit's `MESSAGES`. */
export const MESSAGES_APP = {
  rateLimited: "Terlalu banyak permintaan, coba lagi nanti",
} as const;

export type Presigner = ReturnType<typeof createPresigner>;

export type BuildAppOptions = {
  env: Env;
  db: Db;
  closeDb?: () => Promise<void>;
  presigner?: Presigner;
  /** Creates client accounts in the central auth service; tests inject a fake. */
  provisioner?: AuthProvisioner;
  /** Who holds which permission in an org (central auth); tests inject a fake. */
  directory?: AuthDirectory;
  /** Presigner whose keys start with `keyPrefix`; intake uploads use it. Tests inject a fake. */
  presignerFor?: (keyPrefix: string) => Presigner;
  /** Where pino writes (tests capture it); default stdout. */
  logStream?: { write(msg: string): void };
  /** Sends email; default from env (Resend, or the log when no key is set). Tests inject a fake. */
  emailTransport?: EmailTransport;
  /** Google Calendar client; default from env when all four Google variables are set. Tests inject a fake. */
  googleCalendar?: GoogleCalendarClient;
  /** HTTP to Midtrans; tests inject a fake. */
  midtransFetch?: typeof fetch;
};

function presignerFromEnv(env: Env, keyPrefix?: string): Presigner {
  const { S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  return createPresigner({
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    keyPrefix,
    // Without static keys the AWS SDK credential chain applies (IAM role, env, profile).
    credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
  });
}

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { version: string };

const STRICT_RATE_LIMIT_ROUTES = new Set(["/v1/auth/login", "/v1/auth/callback"]);
const PROBE_ROUTES = new Set(["/health", "/ready"]);

/**
 * The FE calls this API from its server, so every request shares one peer address.
 * Key by user when authenticated, by username on login (brute-force protection per
 * account), and by client IP otherwise (real only with TRUST_PROXY behind a proxy).
 */
function rateLimitKey(request: FastifyRequest): string {
  if (request.user) return `user:${request.user.id}`;
  const username = (request.body as { username?: unknown } | undefined)?.username;
  if (request.routeOptions.url === "/v1/auth/login" && typeof username === "string") {
    return `login:${username.trim().toLowerCase()}`;
  }
  return `ip:${request.ip}`;
}

/**
 * Secret tokens live in URLs (the intake and pay paths `/v1/intake/<token>...` and
 * `/v1/pay/<token>...`, and the email preference query `?t=`), so the request serializer logs a placeholder instead. Same fields as Fastify's
 * default serializer.
 */
export function redactIntakeUrl(url: string): string {
  return url
    .replace(/^(\/v1\/(?:intake|pay)\/)[^/?#]*/, "$1:token")
    .replace(/^(\/v1\/email\/[^?#]*\?(?:[^#]*&)?t=)[^&#]*/, "$1:token");
}

function serverOptions(
  logLevel: string,
  stream?: { write(msg: string): void }
): FastifyServerOptions {
  const base = createServerOptions({ logLevel });
  const logger = base.logger as Record<string, unknown>;
  return {
    ...base,
    logger: {
      ...logger,
      ...(stream && { stream }),
      serializers: {
        req: (request: FastifyRequest) => ({
          method: request.method,
          url: redactIntakeUrl(request.url),
          version: request.headers?.["accept-version"]?.toString(),
          host: request.host,
          remoteAddress: request.ip,
          remotePort: request.socket?.remotePort,
        }),
      },
    },
  };
}

/** Builds the app without listening; `src/server.ts` (Docker) and `src/vercel.ts` (Vercel) share it. */
export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { env } = opts;
  const app = Fastify({
    ...serverOptions(env.LOG_LEVEL, opts.logStream),
    trustProxy: env.TRUST_PROXY,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // #region handbook:app-wiring
  // Registered first so it sees every route (`pnpm openapi` writes the spec).
  await app.register(swagger, {
    openapi: { info: { title: "Project Tracker API", version } },
    transform: jsonSchemaTransform,
  });
  await app.register(requestId);
  await app.register(envelope);
  await app.register(errorHandler);
  await app.register(helmet);
  if (env.CORS_ORIGINS.length > 0) await app.register(cors, { origin: env.CORS_ORIGINS });

  // Must run before rate-limit's own onRoute hook reads `config.rateLimit`.
  app.addHook("onRoute", (route) => {
    if (STRICT_RATE_LIMIT_ROUTES.has(route.url)) {
      route.config = {
        ...route.config,
        rateLimit: { max: env.LOGIN_RATE_LIMIT_MAX, timeWindow: "1 minute" },
      };
    }
    // Probes must never be throttled: a 429 on /ready takes the instance out of rotation.
    if (PROBE_ROUTES.has(route.url)) route.config = { ...route.config, rateLimit: false };
  });
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: "1 minute",
    // After auth (onRequest) and body parsing, so the key can be the user or the login name.
    hook: "preHandler",
    keyGenerator: rateLimitKey,
    errorResponseBuilder: () => new AppError(429, MESSAGES_APP.rateLimited),
  });

  await app.register(auth, {
    mode: env.AUTH_MODE,
    issuer: env.AUTH_ISSUER,
    clientId: env.AUTH_CLIENT_ID,
    clientSecret: env.AUTH_CLIENT_SECRET,
    redirectUris: env.AUTH_REDIRECT_URIS,
    idpHint: env.AUTH_IDP_HINT,
    orgHint: env.AUTH_ORG_HINT,
    postLogoutRedirectUri: env.AUTH_POST_LOGOUT_REDIRECT_URI,
  });
  await app.register(health, { checks: { db: () => opts.db.execute(sql`select 1`) } });
  // #endregion

  const presigner = opts.presigner ?? presignerFromEnv(env);
  await app.register(attachmentRoutes, {
    presigner,
    maxBytes: env.UPLOAD_MAX_BYTES,
    allowedTypes: env.UPLOAD_ALLOWED_TYPES,
  });

  const activitiesRepo = createActivitiesRepository(opts.db);
  const activity = createActivityRecorder(activitiesRepo);
  const projectsRepo = createProjectsRepository(opts.db);
  const provisioner =
    opts.provisioner ??
    createAuthProvisioner({
      issuer: env.AUTH_ISSUER,
      clientId: env.AUTH_SERVICE_CLIENT_ID ?? env.AUTH_CLIENT_ID,
      clientSecret: env.AUTH_SERVICE_CLIENT_SECRET ?? env.AUTH_CLIENT_SECRET,
      adminBaseUrl: env.AUTH_ADMIN_BASE_URL,
      roleName: env.CLIENT_ROLE_NAME,
    });
  const intakesRepo = createIntakesRepository(opts.db);
  const directory =
    opts.directory ??
    createAuthDirectory({
      issuer: env.AUTH_ISSUER,
      clientId: env.AUTH_SERVICE_CLIENT_ID ?? env.AUTH_CLIENT_ID,
      clientSecret: env.AUTH_SERVICE_CLIENT_SECRET ?? env.AUTH_CLIENT_SECRET,
      adminBaseUrl: env.AUTH_ADMIN_BASE_URL,
    });
  const appUrlForLinks = env.APP_URL ?? env.CORS_ORIGINS[0] ?? "";
  // Declared before the dispatcher it flushes through: called only once requests arrive.
  const staffEmail = createStaffNotifier({
    db: opts.db,
    directory,
    appUrl: appUrlForLinks,
    log: app.log,
    flush: (ids) => flushEmail(ids),
  });
  const leadHooks = createLeadHooks({ db: opts.db, log: app.log });
  const calendarTokenKey = env.CALENDAR_TOKEN_KEY
    ? Buffer.from(env.CALENDAR_TOKEN_KEY, "base64")
    : undefined;
  const intakesService = createIntakesService(
    intakesRepo,
    projectsRepo,
    provisioner,
    presigner,
    staffEmail.projectCreated,
    leadHooks,
    calendarTokenKey && deriveKey(calendarTokenKey, "intake-link-token")
  );
  const presignerFor =
    opts.presignerFor ?? ((keyPrefix: string) => presignerFromEnv(env, keyPrefix));
  const googleCalendar =
    opts.googleCalendar ??
    (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_OAUTH_REDIRECT_URI
      ? createGoogleCalendar({
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI,
        })
      : undefined);
  const calendarRepo = createCalendarRepository(opts.db);
  const booking =
    googleCalendar && calendarTokenKey
      ? createBooking({
          calendar: calendarRepo,
          intakes: intakesRepo,
          google: googleCalendar,
          tokenKey: calendarTokenKey,
          appUrl: appUrlForLinks,
        })
      : undefined;
  await app.register(publicIntakeRoutes, {
    service: createPublicIntakeService(
      intakesRepo,
      presignerFor,
      { maxBytes: env.UPLOAD_MAX_BYTES, allowedTypes: env.UPLOAD_ALLOWED_TYPES },
      staffEmail.intakeSubmitted,
      booking,
      leadHooks
    ),
  });
  await app.register(intakeRoutes, { service: intakesService });
  await app.register(leadRoutes, {
    service: createLeadsService(createLeadsRepository(opts.db), intakesService, {
      appUrl: appUrlForLinks,
    }),
  });
  await app.register(calendarRoutes, {
    service: createCalendarService({
      repo: calendarRepo,
      ...(googleCalendar &&
        calendarTokenKey && { google: googleCalendar, tokenKey: calendarTokenKey }),
    }),
    appUrl: appUrlForLinks,
  });
  const milestonesRepo = createMilestonesRepository(opts.db);
  const tasksRepo = createTasksRepository(opts.db);
  const uatRepo = createUatRepository(opts.db);

  // A milestone decision and a UAT write touch several tables: run them in one transaction, on
  // services built over the transaction's connection.
  const appUrl = env.CORS_ORIGINS[0];
  const emailAppUrl = env.APP_URL ?? appUrl ?? "";
  // Emails go out within the request (no background jobs): best effort, bounded by a deadline.
  // A request only sends its own rows; the crons drain the rest with a longer budget (the
  // function's maxDuration in vercel.json is 60s).
  const EMAIL_REQUEST_BUDGET_MS = 8000;
  const EMAIL_CRON_BUDGET_MS = 45_000;
  const flushEmail = async (ids?: string[], deadlineMs = EMAIL_REQUEST_BUDGET_MS) => {
    try {
      await dispatcher.flush({ ...(ids && { ids }), deadlineMs });
    } catch (err) {
      app.log.error({ err: (err as Error).name }, "email flush failed");
    }
  };
  // On the root connection the notifier sends right away; inside a transaction it only enqueues,
  // collects the new row ids, and `atomicMail` sends exactly those after commit.
  const notifierOn = (d: Db, collect?: string[]) =>
    createEmailNotifier({
      db: d,
      appUrl: emailAppUrl,
      log: app.log,
      ...(d === opts.db && !collect && { flush: flushEmail }),
      ...(collect && { collect: (ids: string[]) => void collect.push(...ids) }),
    });
  const letterheadPresigner = (opts.presignerFor ?? ((p: string) => presignerFromEnv(env, p)))(
    "letterheads"
  );
  const letterheadFor = async (orgId: string) => {
    const row = await createLetterheadRepository(opts.db).forDocument(orgId, "invoice");
    return row ? { id: row.id, s3Key: row.s3Key, layout: row.layout as LetterheadLayout } : null;
  };
  const payLinksOn = (d: Db) =>
    paymentsEnabled(env)
      ? createPayLinks(createPaymentsRepository(d), {
          secret: env.PAY_LINK_SECRET as string,
          appUrl: env.APP_URL as string,
        })
      : undefined;
  const billingOn = (d: Db) => {
    const act = createActivityRecorder(createActivitiesRepository(d));
    const bRepo = createBillingRepository(d);
    const pRepo = createProjectsRepository(d);
    const invoices = createInvoicesService(bRepo, pRepo, act, {
      letterheadFor,
      email: notifierOn(d),
      payLinks: payLinksOn(d),
    });
    return { invoices, triggers: createBillingTriggers(bRepo, invoices) };
  };
  const wire = (d: Db, emailIds?: string[]) => {
    const act = createActivityRecorder(createActivitiesRepository(d));
    const pRepo = createProjectsRepository(d);
    const mRepo = createMilestonesRepository(d);
    const uRepo = createUatRepository(d);
    const hooks = createUatHooks(uRepo, pRepo, createTasksRepository(d), act);
    const milestones = createMilestonesService(
      mRepo,
      pRepo,
      act,
      hooks,
      billingOn(d).triggers,
      notifierOn(d, emailIds)
    );
    return { milestones, uat: createUatService(uRepo, milestones, mRepo, pRepo, act, { appUrl }) };
  };
  const atomic = <T>(fn: (s: ReturnType<typeof wire>) => Promise<T>): Promise<T> =>
    opts.db.transaction((tx) => fn(wire(tx as unknown as Db)));
  /** `atomic`, then send the emails it queued once they are committed (a submit, or a UAT write that submits). */
  const atomicMail = async <T>(fn: (s: ReturnType<typeof wire>) => Promise<T>): Promise<T> => {
    const ids: string[] = [];
    const result = await opts.db.transaction((tx) => fn(wire(tx as unknown as Db, ids)));
    if (ids.length > 0) await flushEmail(ids);
    return result;
  };

  const milestonesService: MilestonesService = {
    ...createMilestonesService(
      milestonesRepo,
      projectsRepo,
      activity,
      createUatHooks(uatRepo, projectsRepo, tasksRepo, activity)
    ),
    submit: (...a) => atomicMail((s) => s.milestones.submit(...a)),
    approve: (...a) => atomic((s) => s.milestones.approve(...a)),
    requestChanges: (...a) => atomic((s) => s.milestones.requestChanges(...a)),
  };
  const uatService: UatService = {
    ...wire(opts.db).uat,
    create: (...a) => atomicMail((s) => s.uat.create(...a)),
    update: (...a) => atomicMail((s) => s.uat.update(...a)),
    setResult: (...a) => atomicMail((s) => s.uat.setResult(...a)),
  };
  await app.register(notificationRoutes, {
    service: createNotificationsService(
      activitiesRepo,
      createHomeRepository(opts.db),
      (caller) => intakesService.pending(caller),
      (caller) => uatService.upcoming(caller)
    ),
  });
  await app.register(activityRoutes, {
    service: createActivitiesService(activitiesRepo, projectsRepo),
  });
  const billingTriggers = billingOn(opts.db).triggers;
  await app.register(projectRoutes, {
    service: createProjectsService(
      projectsRepo,
      activity,
      provisioner,
      billingTriggers.onStatusChange,
      staffEmail.projectCreated,
      createLeadLinker(opts.db, app.log)
    ),
  });
  await app.register(milestoneRoutes, { service: milestonesService });
  const billingInvoices = billingOn(opts.db).invoices;
  await app.register(billingRoutes, {
    billing: createBillingService(createBillingRepository(opts.db), projectsRepo),
    invoices: billingInvoices,
    slips: createSlipsService(
      createBillingRepository(opts.db),
      createAttachmentsRepository(opts.db),
      billingInvoices
    ),
  });
  const paymentsRepo = createPaymentsRepository(opts.db);
  const paymentsConfig = paymentsEnabled(env)
    ? {
        key: Buffer.from(env.PAYMENT_CREDENTIALS_KEY as string, "base64"),
        publicApiUrl: env.PUBLIC_API_URL as string,
        appUrl: env.APP_URL as string,
      }
    : undefined;
  const gatewayService = createGatewayService(paymentsRepo, {
    config: paymentsConfig,
    fetch: opts.midtransFetch,
    log: app.log,
  });
  await app.register(paymentGatewayRoutes, { service: gatewayService });
  const documentsService = createDocumentsService({
    letterheads: createLetterheadRepository(opts.db),
    billing: createBillingRepository(opts.db),
    invoices: billingOn(opts.db).invoices,
    presigner: letterheadPresigner,
    authIssuer: env.AUTH_ISSUER,
  });
  await app.register(documentRoutes, { service: documentsService });
  // Recording a payment touches the payment, invoice, term, attempt and outbox: one transaction,
  // and the staff email goes out once it is committed.
  const settlement = createSettlement({
    repo: paymentsRepo,
    gateways: gatewayService,
    atomic: async (fn) => {
      const ids: string[] = [];
      const result = await opts.db.transaction((t) => {
        const tx = t as unknown as Db;
        return fn({
          repo: createPaymentsRepository(tx),
          invoices: billingOn(tx).invoices,
          notify: async (notice) => {
            ids.push(...(await staffEmail.onlinePayment(notice, tx)));
          },
        });
      });
      if (ids.length > 0) await flushEmail(ids);
      return result;
    },
    log: app.log,
  });
  await app.register(midtransWebhookRoutes, { service: settlement });
  await app.register(publicPayRoutes, {
    service: createPayService({
      settlement,
      repo: paymentsRepo,
      billing: createBillingRepository(opts.db),
      invoices: billingOn(opts.db).invoices,
      documents: documentsService,
      gateways: gatewayService,
      config: paymentsConfig,
      authIssuer: env.AUTH_ISSUER,
      fetch: opts.midtransFetch,
      log: app.log,
    }),
  });
  const emailRepo = createEmailRepository(opts.db);
  const emailJobs = {
    appUrl: emailAppUrl,
    ...(env.EMAIL_LINK_SECRET && { linkSecret: env.EMAIL_LINK_SECRET }),
  };
  await app.register(emailRoutes, {
    service: createEmailPreferencesService(emailRepo, env.EMAIL_LINK_SECRET),
  });
  const dispatcher = createEmailDispatcher({
    enabled: env.EMAIL_ENABLED,
    repo: emailRepo,
    transport: opts.emailTransport ?? createEmailTransport(env, app.log),
    relevance: createRelevance(opts.db, payLinksOn(opts.db)),
    invoicePdf: (orgId, id) => documentsService.renderIssuedInvoicePdf(orgId, id),
    orgLogo: (slug) => fetchLogo(env.AUTH_ISSUER, slug),
    poweredByLogo: POWERED_BY_LOGO,
    from: env.EMAIL_FROM,
    dailyBudget: env.EMAIL_DAILY_BUDGET,
    log: app.log,
  });
  await app.register(uatRoutes, { service: uatService });
  await app.register(noteRoutes, {
    service: createNotesService(
      createNotesRepository(opts.db),
      projectsRepo,
      activity,
      activitiesRepo
    ),
  });
  await app.register(taskRoutes, {
    service: createTasksService(tasksRepo, milestonesRepo, projectsRepo, activity),
  });

  await app.register(projectAttachmentRoutes, {
    service: createAttachmentsService(
      createAttachmentsRepository(opts.db),
      presigner,
      milestonesRepo,
      projectsRepo,
      activity
    ),
  });

  await app.register(insightsRoutes, {
    service: createInsightsService(createInsightsRepository(opts.db), projectsRepo),
  });
  const updatesService = createUpdatesService(createUpdatesRepository(opts.db), projectsRepo);
  await app.register(updateRoutes, { service: updatesService });
  await app.register(homeRoutes, {
    service: createHomeService(createHomeRepository(opts.db), activitiesRepo, updatesService),
  });
  await app.register(cronRoutes, {
    secret: env.CRON_SECRET,
    jobs: {
      daily: async () => {
        const today = utcToday();
        const snapshots = await takeDailySnapshots(opts.db, today);
        await billingTriggers.runDaily(jakartaToday());
        // Reconcile even when email is off: rows wait as pending and go out once it is on.
        await reconcileActionEmails(opts.db, emailRepo, jakartaToday(), emailJobs);
        await staffEmail.reconcile();
        if (env.EMAIL_ENABLED)
          await enqueueReminders(opts.db, emailRepo, jakartaToday(), emailJobs);
        await flushEmail(undefined, EMAIL_CRON_BUDGET_MS);
        return snapshots;
      },
      weekly: async () => {
        const weekStart = previousMonday(utcToday());
        const generated = await generateWeeklyUpdates(opts.db, weekStart);
        if (env.EMAIL_ENABLED) {
          await enqueueWeeklySummaries(opts.db, emailRepo, weekStart, emailJobs);
        }
        await flushEmail(undefined, EMAIL_CRON_BUDGET_MS);
        return generated;
      },
    },
  });

  if (env.REPORTS_SECRET) {
    await app.register(reportRoutes, {
      secret: env.REPORTS_SECRET,
      service: createReportsService(
        createReportsRepository(opts.db),
        createHomeRepository(opts.db)
      ),
    });
  }

  const { closeDb } = opts;
  if (closeDb) app.addHook("onClose", async () => closeDb());

  return app;
}
