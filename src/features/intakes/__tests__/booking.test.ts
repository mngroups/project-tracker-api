import type { DevIssuer } from "@mono/server-kit/dev";
import { eq } from "drizzle-orm";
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
  emailOutbox,
  intakeLinks,
  intakes,
  leadActivities,
  leads,
} from "../../../db/schema/index.js";
import { GoogleCalendarError } from "../../../integrations/google/calendar.js";
import { encryptToken } from "../../../integrations/google/crypto.js";
import type { GoogleCalendarClient } from "../../calendar/service.js";
import { createIntakesRepository } from "../repository.js";
import { FULL_ANSWERS } from "./fixtures.js";

const KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const KEY = Buffer.from(KEY_B64, "base64");
const REVOKED = "Akses Google Calendar dicabut, hubungkan ulang";
const TAKEN = "Jadwal ini baru saja terisi, pilih jadwal lain";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let events: Record<string, unknown>[];
let google: {
  accessToken: (...a: unknown[]) => Promise<string>;
  insertEvent: (...a: unknown[]) => unknown;
  freeBusy: (...a: unknown[]) => unknown;
};

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina" });
});
afterAll(() => issuer.app.close());
afterEach(() => app.close());

async function boot(opts: { connected?: boolean; google?: boolean } = {}) {
  const { connected = true, google: withGoogle = true } = opts;
  events = [];
  google = {
    freeBusy: async () => [],
    accessToken: async () => "access",
    insertEvent: async (_t: unknown, _c: unknown, e: unknown) => {
      events.push(e as Record<string, unknown>);
      return { id: `evt-${events.length}` };
    },
  };
  const fake = {
    accessToken: (...a: unknown[]) => (google.accessToken as (...x: unknown[]) => unknown)(...a),
    insertEvent: (...a: unknown[]) => google.insertEvent(...a),
    freeBusy: (...a: unknown[]) => google.freeBusy(...a),
  } as unknown as GoogleCalendarClient;
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), {
      TRUST_PROXY: "true",
      APP_URL: "https://app.test",
      EMAIL_ENABLED: "true",
      EMAIL_LINK_SECRET: "x".repeat(32),
      ...(withGoogle && {
        GOOGLE_CLIENT_ID: "cid",
        GOOGLE_CLIENT_SECRET: "sec",
        GOOGLE_OAUTH_REDIRECT_URI: "https://api.test/cb",
        CALENDAR_TOKEN_KEY: KEY_B64,
      }),
    }),
    db,
    closeDb: test.close,
    provisioner: fakeProvisioner(),
    presignerFor: fakePresignerFor() as unknown as (p: string) => Presigner,
    directory: fakeDirectory([
      { userId: "mk", name: "Sari", email: "sari@org.id", permissions: ["project.intake:manage"] },
    ]),
    emailTransport: { send: async () => ({ id: "re_1" }) },
    ...(withGoogle && { googleCalendar: fake }),
  });
  if (connected) {
    await db.insert(calendarConnections).values({
      orgId: ORG_A,
      googleEmail: "mira@gmail.com",
      refreshTokenEnc: encryptToken("refresh", KEY),
      connectedBy: "pm-1",
      workDays: [1, 2, 3, 4, 5, 6, 7],
    });
  }
}

let ip = 0;
const anon = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({
    method,
    url,
    payload,
    headers: { "x-forwarded-for": `10.2.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` },
  });
const manage = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(pm), payload });

async function link(kind: "public" | "website" | "booking" = "public"): Promise<string> {
  return (await manage("POST", "/v1/intake-links", { kind })).json().data.token;
}
const lineOf = (m?: { data: unknown }) =>
  (m?.data as { meetingLine?: string } | undefined)?.meetingLine ?? "";
const intakeRepo = () => createIntakesRepository(db);
const slotsOf = async (token: string) =>
  (await anon("GET", `/v1/intake/${token}/slots`)).json().data;

const person = (n: number, over: Record<string, unknown> = {}) => ({
  ...FULL_ANSWERS,
  business_name: `PT ${n}`,
  contact_name: `Orang ${n}`,
  email: `orang${n}@maju.id`,
  whatsapp: `0812000000${n}`,
  ...over,
});
const submit = (token: string, answers: object, form_version = "discovery-v2") =>
  anon("POST", `/v1/intake/${token}/submit`, { form_version, answers });
const withoutPrefs = ({ meeting_days: _d, meeting_times: _t, ...rest }: Record<string, unknown>) =>
  rest;

describe("GET slots", () => {
  it("lists ISO slots with the slot length", async () => {
    await boot();
    const d = await slotsOf(await link());
    expect(d.available).toBe(true);
    expect(d.slot_minutes).toBe(60);
    expect(d.slots.length).toBeGreaterThan(10);
    expect(d.slots[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:00:00\+07:00$/);
  });

  it("refuses website links", async () => {
    await boot();
    const res = await anon("GET", `/v1/intake/${await link("website")}/slots`);
    expect(res.statusCode).toBe(409);
  });

  it("answers available:false without a connection, and without Google configured", async () => {
    await boot({ connected: false });
    expect((await slotsOf(await link())).available).toBe(false);
    await app.close();
    await boot({ google: false });
    expect(await slotsOf(await link())).toEqual({ available: false, slot_minutes: 0, slots: [] });
  });

  it("is rate limited to 10 per minute per IP", async () => {
    await boot();
    const token = await link();
    const get = () =>
      app.inject({
        method: "GET",
        url: `/v1/intake/${token}/slots`,
        headers: { "x-forwarded-for": "10.9.9.9" },
      });
    for (let i = 0; i < 10; i++) expect((await get()).statusCode).toBe(200);
    expect((await get()).statusCode).toBe(429);
  });
});

describe("booking on submit", () => {
  it("stores the meeting, creates the event and tells Marketing", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    const res = await submit(
      token,
      person(1, { meeting_slot: slot, meeting_media: "google_meet" })
    );
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row?.meetingStart?.getTime()).toBe(new Date(slot as string).getTime());
    expect(row?.meetingEnd?.getTime()).toBe(new Date(slot as string).getTime() + 3_600_000);
    expect(row).toMatchObject({ bookingStatus: "booked", calendarEventId: "evt-1" });
    expect(events[0]).toMatchObject({
      summary: "Discovery: PT 1",
      attendeeEmail: "orang1@maju.id",
      meet: true,
      requestId: row?.id,
    });
    expect(events[0]?.description).toContain(`https://app.test/calon-project/${row?.id}`);
    expect(events[0]?.description).toContain("Google Meet");
    const [mail] = await db.select().from(emailOutbox);
    expect(lineOf(mail)).toMatch(/^Jadwal discovery: .* WIB$/);
  });

  it("does not ask for a Meet link for other media, and accepts a slot without day/time", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    const a = withoutPrefs(person(2, { meeting_slot: slot, meeting_media: "zoom" }));
    expect((await submit(token, a)).statusCode).toBe(200);
    expect(events[0]?.meet).toBe(false);
  });

  it("gives the second of two simultaneous submits a 409 and keeps one intake", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    const [a, b] = await Promise.all([
      submit(token, person(3, { meeting_slot: slot })),
      submit(token, person(4, { meeting_slot: slot })),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const loser = a.statusCode === 409 ? a : b;
    expect(loser.json().message).toBe(TAKEN);
    expect(await db.select().from(intakes)).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it("rejects a slot that is not in the free list", async () => {
    await boot();
    const token = await link();
    const res = await submit(token, person(7, { meeting_slot: "2030-01-01T10:00:00+07:00" }));
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe(TAKEN);
    expect(await db.select().from(intakes)).toHaveLength(0);
  });

  it("allows one future booking per email or WhatsApp", async () => {
    await boot();
    const token = await link();
    const [first, second, third] = (await slotsOf(token)).slots as string[];
    expect((await submit(token, person(8, { meeting_slot: first }))).statusCode).toBe(200);
    const byEmail = await submit(
      token,
      person(9, { meeting_slot: second, email: "orang8@maju.id" })
    );
    expect(byEmail.statusCode).toBe(409);
    expect(byEmail.json().message).toMatch(/^Anda sudah punya jadwal discovery pada .* WIB$/);
    const byPhone = await submit(
      token,
      person(9, { meeting_slot: third, whatsapp: "+62 812-0000-008".replace("+62 ", "0") })
    );
    expect(byPhone.statusCode).toBe(409);
  });

  it("leaves the submission intact when Google fails, and flags it in the email", async () => {
    await boot();
    google.insertEvent = async () => {
      throw new GoogleCalendarError("boom", "failed");
    };
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    expect((await submit(token, person(10, { meeting_slot: slot }))).statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row).toMatchObject({
      status: "submitted",
      bookingStatus: "failed",
      calendarEventId: null,
    });
    const [mail] = await db.select().from(emailOutbox);
    expect(lineOf(mail)).toContain("belum masuk Google Calendar");
    const [conn] = await db.select().from(calendarConnections);
    expect(conn?.lastError).toBeNull();
  });

  it("records the revoked copy when the token is revoked at booking time", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    google.insertEvent = async () => {
      throw new GoogleCalendarError("revoked", "revoked");
    };
    expect((await submit(token, person(11, { meeting_slot: slot }))).statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row?.bookingStatus).toBe("failed");
    const [conn] = await db.select().from(calendarConnections);
    expect(conn?.lastError).toBe(REVOKED);
  });

  it("fetches the access token once per submit and reuses it for the event", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    let calls = 0;
    const seen: unknown[] = [];
    google.accessToken = async () => `access-${++calls}`;
    google.freeBusy = async (t: unknown) => {
      seen.push(t);
      return [];
    };
    const insert = google.insertEvent;
    google.insertEvent = async (t: unknown, ...rest: unknown[]) => {
      seen.push(t);
      return insert(t, ...rest);
    };
    expect((await submit(token, person(40, { meeting_slot: slot }))).statusCode).toBe(200);
    expect(calls).toBe(1);
    expect(seen).toEqual(["access-1", "access-1"]);
    expect((await db.select().from(intakes))[0]?.bookingStatus).toBe("booked");
  });
});

describe("revoked refresh token", () => {
  async function revoke() {
    google.accessToken = async () => {
      throw new GoogleCalendarError("revoked", "revoked");
    };
  }

  it("answers available:false, shows the error and keeps the slot as a failed booking", async () => {
    await boot();
    await revoke();
    const token = await link();
    expect((await slotsOf(token)).available).toBe(false);
    const [conn] = await db.select().from(calendarConnections);
    expect(conn?.lastError).toBe(REVOKED);
    const res = await submit(token, person(12, { meeting_slot: "2030-01-01T10:00:00+07:00" }));
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row?.meetingStart?.getTime()).toBe(new Date("2030-01-01T10:00:00+07:00").getTime());
    expect(row?.meetingEnd?.getTime()).toBe(new Date("2030-01-01T11:00:00+07:00").getTime());
    expect(row?.bookingStatus).toBe("failed");
    expect(events).toHaveLength(0);
    const [mail] = await db.select().from(emailOutbox);
    expect(lineOf(mail)).toContain("belum masuk Google Calendar");
  });

  it("keeps a slot submitted without day and time when Google is revoked at submit", async () => {
    await boot();
    await revoke();
    const res = await submit(
      await link(),
      withoutPrefs(person(13, { meeting_slot: "2030-01-01T10:00:00+07:00" }))
    );
    expect(res.statusCode).toBe(200);
    expect((await db.select().from(intakes))[0]?.bookingStatus).toBe("failed");
  });

  it("keeps the slot as a failed booking when Google times out at submit", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    google.freeBusy = async () => {
      throw new GoogleCalendarError("timeout", "failed");
    };
    expect((await submit(token, person(41, { meeting_slot: slot }))).statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row?.meetingStart?.getTime()).toBe(new Date(slot as string).getTime());
    expect(row?.bookingStatus).toBe("failed");
    expect(events).toHaveLength(0);
  });

  it("keeps the slot as a failed booking when the calendar is not connected", async () => {
    await boot({ connected: false });
    const res = await submit(
      await link(),
      withoutPrefs(person(42, { meeting_slot: "2030-01-01T10:00:00+07:00" }))
    );
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row?.meetingStart).not.toBeNull();
    expect(row?.bookingStatus).toBe("failed");
  });

  it("still answers 409 when two unverified submits want the same slot", async () => {
    await boot();
    await revoke();
    const token = await link();
    const slot = "2030-01-01T10:00:00+07:00";
    expect((await submit(token, person(43, { meeting_slot: slot }))).statusCode).toBe(200);
    const second = await submit(token, person(44, { meeting_slot: slot }));
    expect(second.statusCode).toBe(409);
    expect(await db.select().from(intakes)).toHaveLength(1);
  });

  it("clears the error once Google answers again", async () => {
    await boot();
    await db.update(calendarConnections).set({ lastError: REVOKED });
    await slotsOf(await link());
    const [conn] = await db.select().from(calendarConnections);
    expect(conn?.lastError).toBeNull();
  });

  it("marks an unreachable Google as a plain failure", async () => {
    await boot();
    google.accessToken = async () => {
      throw new Error("network");
    };
    await slotsOf(await link());
    const [conn] = await db.select().from(calendarConnections);
    expect(conn?.lastError).toBe("Google Calendar tidak bisa dihubungi");
  });
});

describe("compatibility", () => {
  it("still submits a discovery-v1 invite with day and time and no slot", async () => {
    await boot();
    const inv = (await manage("POST", "/v1/intake-links", { kind: "invite", label: "Budi" })).json()
      .data;
    await db.update(intakes).set({ formVersion: "discovery-v1" });
    const got = await anon("GET", `/v1/intake/${inv.token}`);
    expect(got.json().data.form.id).toBe("discovery-v1");
    const res = await submit(inv.token, person(14), "discovery-v1");
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(intakes).where(eq(intakes.id, inv.intake_id));
    expect(row).toMatchObject({
      status: "submitted",
      formVersion: "discovery-v1",
      meetingStart: null,
    });
  });

  it("books a v2 invite, and exposes the meeting to staff", async () => {
    await boot();
    const inv = (await manage("POST", "/v1/intake-links", { kind: "invite", label: "Budi" })).json()
      .data;
    expect((await anon("GET", `/v1/intake/${inv.token}`)).json().data.form.id).toBe("discovery-v2");
    const [slot] = (await slotsOf(inv.token)).slots as string[];
    expect((await submit(inv.token, person(15, { meeting_slot: slot }))).statusCode).toBe(200);
    const detail = (await manage("GET", `/v1/intakes/${inv.intake_id}`)).json().data;
    expect(new Date(detail.meeting_start).getTime()).toBe(new Date(slot as string).getTime());
    expect(detail.booking_status).toBe("booked");
    expect(detail.meeting_end).toBeTruthy();
    const list = (await manage("GET", "/v1/intakes")).json().data.items;
    expect(list[0].booking_status).toBe("booked");
  });

  it("drops the slot when Google is not configured at all", async () => {
    await boot({ google: false });
    const token = await link();
    const res = await submit(token, person(16, { meeting_slot: "2030-01-01T10:00:00+07:00" }));
    expect(res.statusCode).toBe(200);
    expect((await db.select().from(intakes))[0]?.meetingStart).toBeNull();
  });

  it("rejects a slot that is not an ISO datetime with offset", async () => {
    await boot();
    const res = await submit(await link(), person(17, { meeting_slot: "besok sore" }));
    expect(res.statusCode).toBe(422);
  });
});

describe("slot uniqueness at the database", () => {
  const AT = new Date("2030-01-07T03:00:00Z");
  const values = (n: number) => ({
    answers: {},
    formVersion: "discovery-v2",
    contactEmail: `u${n}@x.id`,
    meetingStart: AT,
    meetingEnd: new Date(AT.getTime() + 3_600_000),
  });

  it("insertSubmitted: the second write of the same org and start is a 409", async () => {
    await boot();
    const repo = intakeRepo();
    const { link } = await repo.createInvite(ORG_A, "pm-1", "x", {});
    await repo.insertSubmitted(ORG_A, link.id, values(1));
    await expect(repo.insertSubmitted(ORG_A, link.id, values(2))).rejects.toMatchObject({
      code: 409,
      message: TAKEN,
    });
    expect(await db.select().from(intakes).where(eq(intakes.status, "submitted"))).toHaveLength(1);
  });

  it("submitDraft: an invite draft hitting a taken slot is a 409 and stays a draft", async () => {
    await boot();
    const repo = intakeRepo();
    const first = await repo.createInvite(ORG_A, "pm-1", "a", {});
    const second = await repo.createInvite(ORG_A, "pm-1", "b", {});
    await repo.submitDraft(ORG_A, first.intake.id, values(1));
    await expect(repo.submitDraft(ORG_A, second.intake.id, values(2))).rejects.toMatchObject({
      code: 409,
      message: TAKEN,
    });
    const [row] = await db.select().from(intakes).where(eq(intakes.id, second.intake.id));
    expect(row?.status).toBe("draft");
  });
});

describe("takenSlots and phone matching", () => {
  it("keeps a slot out of the list after approval, even if its event was never created", async () => {
    await boot();
    const token = await link();
    const [slot] = (await slotsOf(token)).slots as string[];
    google.insertEvent = async () => {
      throw new GoogleCalendarError("boom", "failed");
    };
    expect((await submit(token, person(20, { meeting_slot: slot }))).statusCode).toBe(200);
    await db.update(intakes).set({ status: "approved" });
    const after = (await slotsOf(token)).slots as string[];
    expect(after).not.toContain(slot);
    expect(after.length).toBeGreaterThan(5);
  });

  it("treats +62, 62 and 0 spellings of one WhatsApp number as the same person", async () => {
    await boot();
    const token = await link();
    const slots = (await slotsOf(token)).slots as string[];
    expect(
      (await submit(token, person(21, { meeting_slot: slots[0], whatsapp: "+62 812-5550-001" })))
        .statusCode
    ).toBe(200);
    for (const [i, wa] of ["62 8125550001", "0812 5550 001", "+628125550001"].entries()) {
      const res = await submit(token, person(30 + i, { meeting_slot: slots[i + 1], whatsapp: wa }));
      expect(res.statusCode, wa).toBe(409);
      expect(res.json().message).toMatch(/^Anda sudah punya jadwal discovery pada/);
    }
  });
});

describe("booking link", () => {
  const bookingAnswers = (over: Record<string, unknown> = {}) => ({
    contact_name: "Dewi",
    business_name: "Toko Dewi",
    whatsapp: "081355500011",
    email: "dewi@toko.id",
    platform: "omza",
    how_found: "instagram",
    meeting_media: "google_meet",
    ...over,
  });
  const submitBooking = (token: string, answers: object) => submit(token, answers, "booking-v1");

  it("rotates like the others and reports its own status", async () => {
    await boot();
    const first = await manage("POST", "/v1/intake-links", { kind: "booking" });
    expect(first.json().data).toMatchObject({ kind: "booking", intake_id: null });
    const second = await manage("POST", "/v1/intake-links", { kind: "booking" });
    expect((await anon("GET", `/v1/intake/${first.json().data.token}`)).statusCode).toBe(410);
    const list = (await manage("GET", "/v1/intake-links")).json().data;
    expect(list.booking).toMatchObject({ id: second.json().data.id, active: true });
    expect(list.public.active).toBe(false);
  });

  it("serves the booking-v1 spec with empty answers", async () => {
    await boot();
    const res = await anon("GET", `/v1/intake/${await link("booking")}`);
    expect(res.statusCode).toBe(200);
    const d = res.json().data;
    expect(d).toMatchObject({
      kind: "booking",
      form_version: "booking-v1",
      answers: {},
      status: null,
      files: [],
    });
    expect(d.form).toMatchObject({
      id: "booking-v1",
      title: "Booking discovery Omza / Shopify",
      estimated_minutes: 2,
    });
    expect(d.form.steps.map((x: { title: string }) => x.title)).toEqual(["Data kamu", "Jadwal"]);
    const q = d.form.steps.flatMap((x: { questions: { id: string }[] }) => x.questions);
    expect(q.map((x: { id: string }) => x.id)).toEqual([
      "contact_name",
      "business_name",
      "whatsapp",
      "email",
      "platform",
      "how_found",
      "meeting_slot",
      "meeting_days",
      "meeting_times",
      "meeting_media",
    ]);
  });

  it("without a connected calendar takes day/time preferences and keeps the lead before discovery", async () => {
    await boot({ connected: false });
    const token = await link("booking");
    expect((await slotsOf(token)).available).toBe(false);
    const res = await submitBooking(
      token,
      bookingAnswers({ meeting_days: ["senin"], meeting_times: ["pagi"] })
    );
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row?.meetingStart).toBeNull();
    const [lead] = await db.select().from(leads);
    expect(lead?.stage).toBe("new");
    const notes = (await db.select().from(leadActivities)).map((a) => a.body);
    expect(notes).toContain("Booking discovery lewat link booking (jadwal belum dipilih)");
    // Without a slot the preferences are required.
    expect(
      (await submitBooking(token, bookingAnswers({ email: "x@y.id", whatsapp: "0811" }))).statusCode
    ).toBe(422);
  });

  it("lists free slots", async () => {
    await boot();
    const d = await slotsOf(await link("booking"));
    expect(d.available).toBe(true);
    expect(d.slots.length).toBeGreaterThan(10);
  });

  it("refuses drafts and file uploads with 409", async () => {
    await boot();
    const token = await link("booking");
    const copy = "Tautan ini hanya untuk booking discovery";
    const draft = await app.inject({
      method: "PUT",
      url: `/v1/intake/${token}`,
      payload: { answers: {} },
      headers: { "x-forwarded-for": "10.7.7.1" },
    });
    expect(draft.statusCode).toBe(409);
    expect(draft.json().message).toBe(copy);
    const presign = await anon("POST", `/v1/intake/${token}/files/presign`, {
      filename: "a.png",
      content_type: "image/png",
      size: 10,
    });
    expect(presign.statusCode).toBe(409);
    expect(presign.json().message).toBe(copy);
    const commit = await anon("POST", `/v1/intake/${token}/files`, {
      upload_uuid: "u",
      s3_key: "k",
      file_name: "a.png",
    });
    expect(commit.statusCode).toBe(409);
  });

  it("books: creates a lead in discovery_scheduled with platform and source", async () => {
    await boot();
    const token = await link("booking");
    const [slot] = (await slotsOf(token)).slots as string[];
    const res = await submitBooking(token, bookingAnswers({ meeting_slot: slot }));
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(intakes);
    expect(row).toMatchObject({
      formVersion: "booking-v1",
      contactName: "Dewi",
      companyName: "Toko Dewi",
      contactEmail: "dewi@toko.id",
      contactPhone: "081355500011",
      bookingStatus: "booked",
    });
    const [lead] = await db.select().from(leads);
    expect(lead).toMatchObject({
      id: row?.leadId,
      stage: "discovery_scheduled",
      platform: "omza",
      source: "instagram",
      name: "Dewi",
    });
    const notes = (await db.select().from(leadActivities)).map((a) => a.body);
    expect(notes).toContain("Booking discovery lewat link booking");
    expect(notes).not.toContain("Mengisi formulir discovery");
    expect(events[0]).toMatchObject({ attendeeEmail: "dewi@toko.id", meet: true });
  });

  it("links to the open lead of the same contact instead of creating another", async () => {
    await boot();
    const token = await link("booking");
    const slots = (await slotsOf(token)).slots as string[];
    const [existing] = await db
      .insert(leads)
      .values({
        orgId: ORG_A,
        name: "Dewi",
        whatsapp: "081355500011",
        email: "dewi@toko.id",
        source: "referral",
        createdBy: "pm-1",
      })
      .returning();
    await submitBooking(token, bookingAnswers({ meeting_slot: slots[0] }));
    const all = await db.select().from(leads);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: existing?.id, stage: "discovery_scheduled" });
  });

  it("rejects a missing slot, a missing platform and the other forms", async () => {
    await boot();
    const token = await link("booking");
    const [slot] = (await slotsOf(token)).slots as string[];
    expect((await submitBooking(token, bookingAnswers())).statusCode).toBe(422);
    expect(
      (await submitBooking(token, bookingAnswers({ meeting_slot: slot, platform: "" }))).statusCode
    ).toBe(422);
    expect(
      (await submit(token, person(5, { meeting_slot: slot }), "discovery-v2")).statusCode
    ).toBe(409);
    const pub = await link();
    expect((await submitBooking(pub, bookingAnswers({ meeting_slot: slot }))).statusCode).toBe(409);
  });

  it("is kept out of the Calon project list but reachable by id", async () => {
    await boot();
    const token = await link("booking");
    const [slot] = (await slotsOf(token)).slots as string[];
    await submitBooking(token, bookingAnswers({ meeting_slot: slot }));
    const [row] = await db.select().from(intakes);
    const list = (await manage("GET", "/v1/intakes")).json().data;
    expect(list.items).toEqual([]);
    expect(list.counts.submitted).toBe(0);
    const one = await manage("GET", `/v1/intakes/${row?.id}`);
    expect(one.statusCode).toBe(200);
    expect(one.json().data.form_version).toBe("booking-v1");
  });
});

describe("active org links", () => {
  it("shows the live public, website and booking links again, never a revoked one", async () => {
    await boot({ connected: false });
    const pub1 = await link("public");
    const pub2 = await link("public");
    const site = await link("website");
    const book = await link("booking");
    const list = (await manage("GET", "/v1/intake-links")).json().data;
    expect(list.public).toMatchObject({ active: true, token: pub2 });
    expect(list.website).toMatchObject({ active: true, token: site });
    expect(list.booking).toMatchObject({ active: true, token: book });
    expect(JSON.stringify(list)).not.toContain(pub1);
    // Stored sealed, never as the raw token.
    const rows = await db.select().from(intakeLinks);
    expect(rows.every((r) => r.tokenSealed !== null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(book);
  });

  it("answers token null for a link made before sealing, or a revoked one", async () => {
    await boot({ connected: false });
    const t = await link("booking");
    await db.update(intakeLinks).set({ tokenSealed: null });
    let list = (await manage("GET", "/v1/intake-links")).json().data;
    expect(list.booking).toMatchObject({ active: true, token: null });
    expect(JSON.stringify(list)).not.toContain(t);
    list = (await manage("GET", "/v1/intake-links")).json().data;
    expect(list.public).toEqual({ id: null, active: false, created_at: null, token: null });
  });

  it("answers token null when the sealed value does not open", async () => {
    await boot({ connected: false });
    await link("website");
    await db.update(intakeLinks).set({ tokenSealed: encryptToken("x", Buffer.alloc(32, 1)) });
    const list = (await manage("GET", "/v1/intake-links")).json().data;
    expect(list.website).toMatchObject({ active: true, token: null });
  });
});
