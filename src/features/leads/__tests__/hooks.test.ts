import type { DevIssuer } from "@mono/server-kit/dev";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  fakeDirectory,
  fakePresignerFor,
  fakeProvisioner,
  ORG_A,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import {
  calendarConnections,
  intakes,
  leadActivities,
  leads,
  projects,
} from "../../../db/schema/index.js";
import { encryptToken } from "../../../integrations/google/crypto.js";
import type { GoogleCalendarClient } from "../../calendar/service.js";
import { FULL_ANSWERS } from "../../intakes/__tests__/fixtures.js";
import { createIntakesRepository } from "../../intakes/repository.js";
import { createLeadHooks } from "../hooks.js";

const KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const KEY = Buffer.from(KEY_B64, "base64");

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina" });
});
afterAll(() => issuer.app.close());
beforeEach(async () => {
  const google = {
    freeBusy: async () => [],
    accessToken: async () => "access",
    insertEvent: async () => ({ id: "evt-1" }),
  } as unknown as GoogleCalendarClient;
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), {
      TRUST_PROXY: "true",
      GOOGLE_CLIENT_ID: "cid",
      GOOGLE_CLIENT_SECRET: "sec",
      GOOGLE_OAUTH_REDIRECT_URI: "https://api.test/cb",
      CALENDAR_TOKEN_KEY: KEY_B64,
    }),
    db,
    closeDb: test.close,
    provisioner: fakeProvisioner(),
    presignerFor: fakePresignerFor() as unknown as (p: string) => Presigner,
    directory: fakeDirectory([]),
    googleCalendar: google,
  });
  await db.insert(calendarConnections).values({
    orgId: ORG_A,
    googleEmail: "mira@gmail.com",
    refreshTokenEnc: encryptToken("refresh", KEY),
    connectedBy: "pm-1",
    workDays: [1, 2, 3, 4, 5, 6, 7],
  });
});
afterEach(() => app.close());

let ip = 0;
const anon = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({
    method,
    url,
    payload,
    headers: { "x-forwarded-for": `10.3.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` },
  });
const manage = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(pm), payload });

const link = async (kind: "public" | "website" = "public"): Promise<string> =>
  (await manage("POST", "/v1/intake-links", { kind })).json().data.token;
const submit = (token: string, answers: object, form_version = "discovery-v2") =>
  anon("POST", `/v1/intake/${token}/submit`, { form_version, answers });
const person = (over: Record<string, unknown> = {}) => ({
  ...FULL_ANSWERS,
  email: "budi@maju.id",
  whatsapp: "081234567890",
  ...over,
});
const newLead = async (body: object = {}) =>
  (await manage("POST", "/v1/leads", { name: "Budi", source: "instagram", ...body })).json().data;
const leadRow = async (id: string) =>
  (await db.select().from(leads).where(eq(leads.id, id)))[0] as typeof leads.$inferSelect;
const bodies = async (leadId: string) =>
  (await db.select().from(leadActivities).where(eq(leadActivities.leadId, leadId)))
    .filter((a) => a.createdBy === "system" && a.createdByName === "Sistem")
    .map((a) => `${a.kind}:${a.body}`);
const slotOf = async (token: string) =>
  ((await anon("GET", `/v1/intake/${token}/slots`)).json().data.slots as string[])[0] as string;

describe("website lead", () => {
  it("always creates a lead with the source, platform and contact", async () => {
    const token = await link("website");
    const res = await submit(
      token,
      {
        contact_name: "Sari",
        whatsapp: "0811000111",
        email: "Sari@Toko.id",
        business_name: "Toko Sari",
        services: ["website"],
        platform: "omza",
      },
      "website-lead-v1"
    );
    expect(res.statusCode).toBe(200);
    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({
      name: "Sari",
      businessName: "Toko Sari",
      whatsapp: "0811000111",
      source: "website",
      platform: "omza",
      stage: "new",
      services: ["website"],
      ownerId: null,
    });
    const [intake] = await db.select().from(intakes);
    expect(intake?.leadId).toBe(lead?.id);
    expect(await bodies(lead?.id as string)).toEqual(["system:Masuk dari form website"]);
  });

  it("ignores a platform that is not omza or shopify", async () => {
    await submit(
      await link("website"),
      { contact_name: "Sari", services: ["website"], platform: "belum_tahu" },
      "website-lead-v1"
    );
    expect((await db.select().from(leads))[0]?.platform).toBeNull();
  });
});

describe("public discovery", () => {
  it("links to an open lead by email, in any case, without creating a second", async () => {
    const lead = await newLead({ email: "BUDI@maju.id" });
    expect((await submit(await link(), person())).statusCode).toBe(200);
    expect(await db.select().from(leads)).toHaveLength(1);
    const [intake] = await db.select().from(intakes);
    expect(intake?.leadId).toBe(lead.id);
    expect((await leadRow(lead.id)).stage).toBe("discovery_done");
    expect(await bodies(lead.id)).toContain("system:Mengisi formulir discovery");
    expect(await bodies(lead.id)).toContain("stage_change:Tahap: Baru → Discovery selesai");
  });

  it("links by WhatsApp when the lead has another spelling", async () => {
    const lead = await newLead({ whatsapp: "6281234567890", name: "Budi" });
    await submit(await link(), person({ email: "lain@maju.id", whatsapp: "081234567890" }));
    expect(await db.select().from(leads)).toHaveLength(1);
    expect((await db.select().from(intakes))[0]?.leadId).toBe(lead.id);
  });

  it("creates a new lead when the matching one is won", async () => {
    const won = await newLead({ email: "budi@maju.id" });
    await db.update(leads).set({ stage: "won" }).where(eq(leads.id, won.id));
    await submit(await link(), person({ how_found: "instagram" }));
    const all = await db.select().from(leads);
    expect(all).toHaveLength(2);
    const fresh = all.find((l) => l.id !== won.id);
    expect(fresh).toMatchObject({ source: "instagram", stage: "discovery_done", ownerId: null });
    expect((await db.select().from(intakes))[0]?.leadId).toBe(fresh?.id);
    expect((await leadRow(won.id)).stage).toBe("won");
    const notes = await db
      .select()
      .from(leadActivities)
      .where(eq(leadActivities.leadId, fresh?.id as string));
    expect(notes.map((n) => n.body)).toContain(
      "Pernah jadi calon client sebelumnya (Jadi project)"
    );
  });

  it("notes an earlier lost lead on the new one", async () => {
    const lost = await newLead({ whatsapp: "6281234567890" });
    await db.update(leads).set({ stage: "lost", lostReason: "Mahal" }).where(eq(leads.id, lost.id));
    await submit(await link(), person({ email: "baru@maju.id", whatsapp: "081234567890" }));
    const fresh = (await db.select().from(leads)).find((l) => l.id !== lost.id);
    const notes = await db
      .select()
      .from(leadActivities)
      .where(eq(leadActivities.leadId, fresh?.id as string));
    expect(notes.map((n) => n.body)).toContain("Pernah jadi calon client sebelumnya (Batal)");
  });

  it.each(["threads", "tiktok", "komunitas"])(
    "maps how_found %s to the lead source",
    async (src) => {
      await submit(await link(), person({ how_found: src }));
      expect((await db.select().from(leads))[0]?.source).toBe(src);
    }
  );

  it("falls back to source lainnya for an unknown how_found", async () => {
    await submit(await link(), person({ how_found: "google" }));
    expect((await db.select().from(leads))[0]?.source).toBe("lainnya");
  });

  it("with a booking, ends at discovery_scheduled and logs it", async () => {
    const token = await link();
    const slot = await slotOf(token);
    await submit(token, person({ meeting_slot: slot, meeting_media: "zoom" }));
    const [lead] = await db.select().from(leads);
    expect(lead?.stage).toBe("discovery_scheduled");
    const log = await bodies(lead?.id as string);
    expect(log.some((b) => b.startsWith("system:Discovery dijadwalkan "))).toBe(true);
    expect(log).not.toContain("stage_change:Tahap: Baru → Discovery selesai");
  });

  it("a booking never pulls a proposal lead backward", async () => {
    const lead = await newLead({ email: "budi@maju.id" });
    await db.update(leads).set({ stage: "proposal" }).where(eq(leads.id, lead.id));
    const token = await link();
    await submit(token, person({ meeting_slot: await slotOf(token) }));
    expect((await leadRow(lead.id)).stage).toBe("proposal");
    expect((await bodies(lead.id)).some((b) => b.includes("Discovery dijadwalkan"))).toBe(true);
  });
});

describe("invite", () => {
  it("keeps the lead and moves it to discovery_done", async () => {
    const lead = await newLead({ email: "x@y.id", platform: "shopify" });
    const { token } = (await manage("POST", `/v1/leads/${lead.id}/invite`, {})).json().data;
    expect((await submit(token, person({ email: "other@maju.id" }))).statusCode).toBe(200);
    expect(await db.select().from(leads)).toHaveLength(1);
    const [intake] = await db.select().from(intakes);
    expect(intake?.leadId).toBe(lead.id);
    expect((await leadRow(lead.id)).stage).toBe("discovery_done");

    const list = (await manage("GET", "/v1/intakes")).json().data.items;
    expect(list[0].lead_id).toBe(lead.id);
    // No platform answer: the template follows the lead's platform.
    const detail = (await manage("GET", `/v1/intakes/${intake?.id}`)).json().data;
    expect(detail.lead_id).toBe(lead.id);
    expect(detail.suggested_template_id).toBe("shopify-mulai");
  });
});

describe("invite without a lead", () => {
  const plainInvite = async () =>
    (await manage("POST", "/v1/intake-links", { kind: "invite", label: "Pak Budi" })).json().data
      .token as string;

  it("matches an open lead by email", async () => {
    const lead = await newLead({ email: "budi@maju.id" });
    await submit(await plainInvite(), person());
    expect(await db.select().from(leads)).toHaveLength(1);
    expect((await db.select().from(intakes))[0]?.leadId).toBe(lead.id);
    expect((await leadRow(lead.id)).stage).toBe("discovery_done");
  });

  it("creates a lead when none matches", async () => {
    await submit(await plainInvite(), person({ how_found: "referral" }));
    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({ source: "referral", stage: "discovery_done" });
    expect((await db.select().from(intakes))[0]?.leadId).toBe(lead?.id);
  });
});

describe("decisions", () => {
  const invited = async () => {
    const lead = await newLead({ email: "x@y.id" });
    const { token } = (await manage("POST", `/v1/leads/${lead.id}/invite`, {})).json().data;
    await submit(token, person());
    const [intake] = await db.select().from(intakes);
    return { lead, intakeId: intake?.id as string };
  };

  it("approve makes the lead won with the project", async () => {
    const { lead, intakeId } = await invited();
    const res = await manage("POST", `/v1/intakes/${intakeId}/approve`, { name: "Portal" });
    expect(res.statusCode).toBe(200);
    const [project] = await db.select().from(projects);
    const row = await leadRow(lead.id);
    expect(row).toMatchObject({ stage: "won", projectId: project?.id });
    expect(await bodies(lead.id)).toContain(`system:Jadi project ${project?.code}`);
  });

  it("a failing approve leaves the lead stage unchanged", async () => {
    const { lead, intakeId } = await invited();
    const repo = createIntakesRepository(db);
    const hooks = createLeadHooks({ db });
    await expect(
      repo.approve({
        orgId: ORG_A,
        intakeId,
        caller: { userId: "pm-1", userName: "Rina", roleLabel: "PM" },
        // Too long for the column: the insert fails after the claim and the hook never runs.
        project: { orgId: ORG_A, name: "x".repeat(400), createdBy: "pm-1" },
        plan: [],
        afterApprove: (tx, { project }) => hooks.onApproved(ORG_A, intakeId, project.id, tx),
      })
    ).rejects.toThrow();
    expect((await leadRow(lead.id)).stage).toBe("discovery_done");
    expect((await db.select().from(intakes))[0]?.status).toBe("submitted");
    expect(await db.select().from(projects)).toHaveLength(0);
  });

  it("a lead failure inside approve is logged and the approve still stands", async () => {
    const { lead, intakeId } = await invited();
    await db.execute(sql`drop table lead_activities`);
    const res = await manage("POST", `/v1/intakes/${intakeId}/approve`, { name: "Portal" });
    expect(res.statusCode).toBe(200);
    expect(await db.select().from(projects)).toHaveLength(1);
    expect((await leadRow(lead.id)).stage).toBe("discovery_done");
  });

  it("reject only writes the activity", async () => {
    const { lead, intakeId } = await invited();
    const res = await manage("POST", `/v1/intakes/${intakeId}/reject`, { reason: "Di luar scope" });
    expect(res.statusCode).toBe(200);
    expect((await leadRow(lead.id)).stage).toBe("discovery_done");
    expect(await bodies(lead.id)).toContain("system:Formulir ditolak: Di luar scope");
  });
});

describe("failures", () => {
  it("a hook that throws still gives the website submit a 200", async () => {
    await db.execute(sql`drop table lead_activities`);
    const res = await submit(
      await link("website"),
      { contact_name: "Sari", services: ["website"] },
      "website-lead-v1"
    );
    expect(res.statusCode).toBe(200);
    expect(await db.select().from(intakes)).toHaveLength(1);
    expect(await db.select().from(leads)).toHaveLength(0);
  });

  it("logs with ids only, falling back to console.error without a logger", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await db.execute(sql`drop table intakes cascade`);
    const id = "00000000-0000-0000-0000-000000000001";
    await createLeadHooks({ db }).onRejected(ORG_A, id, "secret reason");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("secret reason");
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ orgId: ORG_A, intakeId: id });
    spy.mockRestore();
  });
});
