import type { DevIssuer } from "@mono/server-kit/dev";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  fakePresignerFor,
  fakeProvisioner,
  ORG_A,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner, redactIntakeUrl } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { intakeAttachments, intakeLinks, intakes } from "../../../db/schema/index.js";
import { DISCOVERY_V1 } from "../forms/discovery-v1.js";
import { allQuestions } from "../forms/spec.js";
import { publicIntakeRoutes } from "../public-routes.js";
import type { PublicIntakeService } from "../public-service.js";
import { hashToken } from "../repository.js";
import { submitBody } from "./fixtures.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let pmB: string;
const presignerFor = fakePresignerFor();
const REQUIRED = allQuestions(DISCOVERY_V1)
  .filter((q) => q.required)
  .map((q) => q.id);

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina" });
  pmB = await tokenFor(issuer, ["project:all"], { sub: "pm-b", orgId: ORG_B });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), { TRUST_PROXY: "true" }),
    db,
    closeDb: test.close,
    provisioner: fakeProvisioner(),
    presignerFor: presignerFor as unknown as (p: string) => Presigner,
    // The listing/download routes need a presigner too.
    presigner: {
      stat: async () => null,
      presignDownload: async () => ({ url: "", expires_in: 1 }),
    } as unknown as Presigner,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const manage = (token: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });
// Each call comes from its own client IP (the app trusts the proxy header in these tests), so the
// per-IP throttle never interferes; the throttle itself is tested separately.
let ipCounter = 0;
const anon = (method: "GET" | "PUT" | "POST", url: string, payload?: object) =>
  app.inject({
    method,
    url,
    payload,
    headers: {
      "x-forwarded-for": `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`,
    },
  });

const FULL = submitBody();

async function invite(extra: object = {}, token = pm) {
  const res = await manage(token, "POST", "/v1/intake-links", {
    kind: "invite",
    label: "Budi",
    ...extra,
  });
  return res.json().data as { id: string; token: string; intake_id: string };
}
async function publicLink(token = pm) {
  return (await manage(token, "POST", "/v1/intake-links", { kind: "public" })).json().data as {
    id: string;
    token: string;
  };
}

describe("token handling", () => {
  it("answers 404 for an unknown token and 410 for a revoked one, on every route", async () => {
    const calls: ["GET" | "PUT" | "POST", string, object?][] = [
      ["GET", "/v1/intake/nope"],
      ["PUT", "/v1/intake/nope", { answers: {} }],
      ["POST", "/v1/intake/nope/submit", FULL],
      [
        "POST",
        "/v1/intake/nope/files/presign",
        { filename: "a.pdf", content_type: "application/pdf", size: 10 },
      ],
      ["POST", "/v1/intake/nope/files", { upload_uuid: "u", s3_key: "k", file_name: "a.pdf" }],
    ];
    for (const [method, url, body] of calls) {
      const res = await anon(method, url, body);
      expect(res.statusCode, url).toBe(404);
      expect(res.json().message).toBe("Link tidak ditemukan");
    }
    const link = await invite();
    await manage(pm, "POST", `/v1/intake-links/${link.id}/revoke`, {});
    for (const [method, url, body] of calls) {
      const res = await anon(method, url.replace("nope", link.token), body);
      expect(res.statusCode, url).toBe(410);
      expect(res.json().message).toBe("Link sudah tidak berlaku");
    }
  });

  it("stores only the token hash (32 random bytes, base64url)", async () => {
    const link = await invite();
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await db.select().from(intakeLinks);
    expect(row?.tokenHash).toBe(hashToken(link.token));
    expect(JSON.stringify(row)).not.toContain(link.token);
  });

  it("derives the org from the token only, never from the request", async () => {
    const a = await invite({}, pm);
    const b = await invite({ label: "B" }, pmB);
    const res = await anon("GET", `/v1/intake/${b.token}?org_id=${ORG_A}`);
    expect(res.statusCode).toBe(200);
    const [rowB] = await db.select().from(intakeLinks);
    expect([a.id, b.id]).toContain(rowB?.id);
    const body = res.json().data;
    expect(JSON.stringify(body)).not.toContain(ORG_A);
    expect(JSON.stringify(body)).not.toContain(ORG_B);
    expect(body.label).toBe("B");
    // Submitting through B's token lands in org B.
    await anon("PUT", `/v1/intake/${b.token}`, { answers: { business_name: "B Corp" } });
    const rows = await db.select().from(intakes);
    expect(rows.find((r) => r.companyName === "B Corp")?.orgId).toBe(ORG_B);
  });
});

describe("invite link", () => {
  it("GET returns the form spec, the prefilled answers and no org data", async () => {
    const link = await invite({ company_name: "PT Maju", contact_email: "A@B.ID" });
    const res = await anon("GET", `/v1/intake/${link.token}`);
    expect(res.headers["cache-control"]).toBe("no-store");
    const d = res.json().data;
    expect(d).toMatchObject({
      kind: "invite",
      label: "Budi",
      status: "draft",
      files: [],
      form_version: "discovery-v2",
      answers: { business_name: "PT Maju", email: "a@b.id" },
    });
    expect(d.templates).toBeUndefined();
    expect(d.form.id).toBe("discovery-v2");
    expect(d.form.steps).toHaveLength(6);
    const qs = d.form.steps.flatMap((s: { questions: { id: string }[] }) => s.questions);
    const svc = qs.find((q: { id: string }) => q.id === "services");
    expect(svc).toMatchObject({ type: "multi", required: true, allow_other: true });
    expect(qs.find((q: { id: string }) => q.id === "web_platform").show_if).toEqual({
      question: "services",
      values: ["website", "mobile_app"],
    });
    expect(qs.find((q: { id: string }) => q.id === "service_priority").priority_of).toBe(
      "services"
    );
  });

  it("round-trips a draft: keys merge, unknown keys are dropped, promoted columns follow", async () => {
    const { token } = await invite();
    const put = await anon("PUT", `/v1/intake/${token}`, {
      answers: { business_name: "PT Maju", vision: "Tujuan", services: ["website"], hack: "x" },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().data.answers).toEqual({
      business_name: "PT Maju",
      vision: "Tujuan",
      services: ["website"],
    });
    await anon("PUT", `/v1/intake/${token}`, {
      answers: {
        vision: "Tujuan baru",
        email: "Budi@Maju.ID",
        whatsapp: "0812",
        services: ["interior", "lainnya"],
        services_other: "Foto",
      },
    });
    const got = (await anon("GET", `/v1/intake/${token}`)).json().data;
    expect(got.answers).toMatchObject({
      business_name: "PT Maju",
      vision: "Tujuan baru",
      email: "budi@maju.id",
    });
    const row = (await db.select().from(intakes))[0];
    expect(row).toMatchObject({
      companyName: "PT Maju",
      contactEmail: "budi@maju.id",
      contactPhone: "0812",
      projectTitle: "Interior – PT Maju",
      services: ["interior", "lainnya"],
      status: "draft",
    });
    // "Lainnya" first becomes the title; an empty business name leaves just the service.
    await anon("PUT", `/v1/intake/${token}`, {
      answers: { services: ["lainnya"], business_name: "" },
    });
    expect((await db.select().from(intakes))[0]?.projectTitle).toBe("Foto");
    await anon("PUT", `/v1/intake/${token}`, {
      answers: { services: ["lainnya"], services_other: "" },
    });
    expect((await db.select().from(intakes))[0]?.projectTitle).toBe("Lainnya");
    await anon("PUT", `/v1/intake/${token}`, { answers: { services: [] } });
    expect((await db.select().from(intakes))[0]?.projectTitle).toBe("");
  });

  it("submits once; later PUT and submit give 409", async () => {
    const { token } = await invite();
    await anon("PUT", `/v1/intake/${token}`, { answers: { business_name: "Draf" } });
    const sub = await anon("POST", `/v1/intake/${token}/submit`, FULL);
    expect(sub.statusCode).toBe(200);
    expect(sub.json().data.status).toBe("submitted");
    const stored = (await db.select().from(intakes))[0];
    expect(stored).toMatchObject({
      status: "submitted",
      companyName: "PT Maju",
      contactEmail: "budi@maju.id",
      contactPhone: "08123456789",
      projectTitle: "Website – PT Maju",
      services: ["website"],
      formVersion: "discovery-v2",
    });
    expect(stored?.answers).toEqual(FULL.answers);
    expect(stored?.submittedAt).toBeInstanceOf(Date);

    const again = await anon("POST", `/v1/intake/${token}/submit`, FULL);
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toBe("Formulir sudah dikirim");
    const late = await anon("PUT", `/v1/intake/${token}`, { answers: { vision: "ubah" } });
    expect(late.statusCode).toBe(409);
    expect((await anon("GET", `/v1/intake/${token}`)).json().data.status).toBe("submitted");
  });

  it("validates the draft and the submission", async () => {
    const { token } = await invite();
    const put = (answers: object) => anon("PUT", `/v1/intake/${token}`, { answers });
    expect((await put({ vision: "x".repeat(2001) })).statusCode).toBe(422);
    expect((await put({ business_name: "x".repeat(151) })).statusCode).toBe(422);
    expect((await put({ services: "website" })).statusCode).toBe(422);
    expect((await put({ email: "", meeting_media: "" })).statusCode).toBe(200);
    // Asset links are checked on drafts too: staff open them.
    const badLink = await put({ assets: { logo: { link: "javascript:alert(1)" } } });
    expect(badLink.statusCode).toBe(422);
    expect(JSON.stringify(badLink.json())).toContain("Tautan harus diawali");
    expect(
      (await put({ assets: { logo: { link: "https://drive.example/x" }, copy: { link: "" } } }))
        .statusCode
    ).toBe(200);
    expect((await db.select().from(intakes))[0]?.answers).not.toHaveProperty(
      "assets.logo.link",
      "javascript:alert(1)"
    );
    // A draft is lenient: a half-typed email and an unknown option are accepted.
    expect((await put({ email: "bud", meeting_media: "telepati" })).statusCode).toBe(200);

    const submit = (answers: object) => anon("POST", `/v1/intake/${token}/submit`, { answers });
    for (const field of Object.keys(FULL.answers)) {
      const { [field as keyof typeof FULL.answers]: _omit, ...rest } = FULL.answers;
      const res = await submit(rest);
      const required = REQUIRED.includes(field);
      expect(res.statusCode, field).toBe(required ? 422 : 200);
      if (!required) await db.update(intakes).set({ status: "draft", submittedAt: null });
    }
    const bad = async (patch: object) => (await submit({ ...FULL.answers, ...patch })).statusCode;
    expect(await bad({ email: "x" })).toBe(422);
    expect(await bad({ whatsapp: "abc" })).toBe(422);
    expect(await bad({ vision: "   " })).toBe(422);
    expect(await bad({ meeting_media: "telepati" })).toBe(422);
    expect(await bad({ main_goals: ["penjualan", "gratis"] })).toBe(422);
    expect(await bad({ main_goals: ["lainnya"] })).toBe(422);
    expect(await bad({ services: ["website", "kapal"] })).toBe(422);
    expect(await bad({ service_priority: {} })).toBe(422);
    expect(await bad({ service_priority: { website: "penting" } })).toBe(422);
    expect(await bad({ target_launch: { flexible: false } })).toBe(422);
    expect(await bad({ target_launch: { flexible: false, date: "31-03-2027" } })).toBe(422);
    expect(await bad({ assets: { drone: { link: "" } } })).toBe(422);
    expect(await bad({ assets: { logo: { link: "javascript:alert(1)" } } })).toBe(422);
    expect(await bad({ assets: { logo: { link: "not a url" } } })).toBe(422);
    expect((await db.select().from(intakes))[0]?.status).toBe("draft");
  });

  it("a hidden required question is not required; hidden answers are not stored", async () => {
    const { token } = await invite();
    const { web_platform: _w, ...noPlatform } = FULL.answers;
    // Website chosen: platform is required.
    expect(
      (await anon("POST", `/v1/intake/${token}/submit`, { answers: noPlatform })).statusCode
    ).toBe(422);
    // Branding only: platform is hidden, branding_type is required instead; stale answers drop.
    const branding = {
      ...noPlatform,
      services: ["branding"],
      service_priority: { branding: "pelengkap", website: "wajib" },
      branding_type: "refresh",
      interior_city: "Bandung",
      key_features: "tidak relevan",
      assets: { logo: { link: "https://drive.example/logo" } },
    };
    const { branding_type: _b, ...noBranding } = branding;
    expect(
      (await anon("POST", `/v1/intake/${token}/submit`, { answers: noBranding })).statusCode
    ).toBe(422);
    expect(
      (await anon("POST", `/v1/intake/${token}/submit`, { answers: branding })).statusCode
    ).toBe(200);
    const stored = (await db.select().from(intakes))[0];
    expect(stored?.answers).toMatchObject({
      services: ["branding"],
      service_priority: { branding: "pelengkap" },
      branding_type: "refresh",
      assets: { logo: { link: "https://drive.example/logo" } },
    });
    expect(stored?.answers).not.toHaveProperty("interior_city");
    expect(stored?.answers).not.toHaveProperty("key_features");
    expect(stored?.projectTitle).toBe("Branding – PT Maju");
  });

  it("keeps the 'Lainnya' text only while Lainnya is chosen, and a flexible launch has no date", async () => {
    const { token } = await invite();
    const res = await anon("POST", `/v1/intake/${token}/submit`, {
      answers: {
        ...FULL.answers,
        main_goals: ["penjualan"],
        main_goals_other: "tidak dipakai",
        success_metrics: ["lainnya"],
        success_metrics_other: "NPS",
        target_launch: { flexible: true, date: "2027-01-01" },
      },
    });
    expect(res.statusCode).toBe(200);
    const a = (await db.select().from(intakes))[0]?.answers;
    expect(a).toMatchObject({
      success_metrics: ["lainnya"],
      success_metrics_other: "NPS",
      target_launch: { flexible: true },
    });
    expect(a).not.toHaveProperty("main_goals_other");
    expect((a as { target_launch: object }).target_launch).toEqual({ flexible: true });
  });

  it("drops a honeypot submission silently without storing anything", async () => {
    const { token } = await invite();
    const res = await anon("POST", `/v1/intake/${token}/submit`, {
      ...FULL,
      website: "http://spam",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("submitted");
    const row = (await db.select().from(intakes))[0];
    expect(row).toMatchObject({ status: "draft", companyName: "", answers: {} });
    // The real person can still submit afterwards.
    expect((await anon("POST", `/v1/intake/${token}/submit`, FULL)).statusCode).toBe(200);
  });
});

describe("public link", () => {
  it("GET has no answers; PUT and files give 409", async () => {
    const { token } = await publicLink();
    const d = (await anon("GET", `/v1/intake/${token}`)).json().data;
    expect(d).toMatchObject({ kind: "public", answers: {}, status: null, files: [] });
    expect(d.form.steps).toHaveLength(6);
    expect(
      (await anon("PUT", `/v1/intake/${token}`, { answers: { vision: "x" } })).statusCode
    ).toBe(409);
    const pre = await anon("POST", `/v1/intake/${token}/files/presign`, {
      filename: "a.pdf",
      content_type: "application/pdf",
      size: 10,
    });
    expect(pre.statusCode).toBe(409);
    const com = await anon("POST", `/v1/intake/${token}/files`, {
      upload_uuid: "u",
      s3_key: "k",
      file_name: "a.pdf",
    });
    expect(com.statusCode).toBe(409);
  });

  it("creates a new submitted intake on every submit", async () => {
    const { token } = await publicLink();
    const a = await anon("POST", `/v1/intake/${token}/submit`, FULL);
    const b = await anon("POST", `/v1/intake/${token}/submit`, FULL);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(a.json().data.id).not.toBe(b.json().data.id);
    const rows = await db.select().from(intakes);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "submitted" && r.orgId === ORG_A)).toBe(true);
  });

  it("honeypot on the public link stores nothing", async () => {
    const { token } = await publicLink();
    const res = await anon("POST", `/v1/intake/${token}/submit`, { ...FULL, website: "x" });
    expect(res.statusCode).toBe(200);
    expect(await db.select().from(intakes)).toHaveLength(0);
  });

  it("rotating revokes the old link; at most one live public link exists", async () => {
    const first = await publicLink();
    const second = await publicLink();
    expect((await anon("GET", `/v1/intake/${first.token}`)).statusCode).toBe(410);
    expect((await anon("GET", `/v1/intake/${second.token}`)).statusCode).toBe(200);
    const live = (await db.select().from(intakeLinks)).filter(
      (l) => l.kind === "public" && !l.revokedAt
    );
    expect(live).toHaveLength(1);
    // The database refuses a second live public link outright.
    await expect(
      db
        .insert(intakeLinks)
        .values({ orgId: ORG_A, kind: "public", tokenHash: "h2", createdBy: "x" })
    ).rejects.toThrow();
    // Another org may have its own.
    expect((await publicLink(pmB)).token).toBeTruthy();
  });
});

describe("website link", () => {
  const websiteLink = async (token = pm) =>
    (await manage(token, "POST", "/v1/intake-links", { kind: "website" })).json().data as {
      id: string;
      token: string;
    };
  const LEAD = {
    form_version: "website-lead-v1",
    answers: {
      business_name: "Kopi Senja",
      contact_name: "Budi",
      email: "budi@kopi.id",
      whatsapp: "081234567890",
      services: ["website"],
      message: "Butuh website katalog",
    },
  };
  const send = (token: string, body: object = LEAD) =>
    anon("POST", `/v1/intake/${token}/submit`, body);

  it("stores website leads and labels them as coming from the website", async () => {
    const { token } = await websiteLink();
    expect((await send(token)).statusCode).toBe(200);
    expect((await send(token)).statusCode).toBe(200);
    const list = (await manage(pm, "GET", "/v1/intakes")).json().data;
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toMatchObject({ company_name: "Kopi Senja", link_kind: "website" });
  });

  it("keeps working when the public link is replaced, and the reverse", async () => {
    const site = await websiteLink();
    await publicLink();
    const shared = await publicLink();
    expect((await send(site.token)).statusCode).toBe(200);
    const replaced = await websiteLink();
    expect((await send(site.token)).statusCode).toBe(410);
    expect((await send(replaced.token)).statusCode).toBe(200);
    expect((await anon("GET", `/v1/intake/${shared.token}`)).statusCode).toBe(200);
  });

  it("accepts only the website form, and no page, draft or files", async () => {
    const { token } = await websiteLink();
    expect((await send(token, FULL)).statusCode).toBe(409);
    expect((await anon("GET", `/v1/intake/${token}`)).statusCode).toBe(409);
    expect((await anon("PUT", `/v1/intake/${token}`, { answers: {} })).statusCode).toBe(409);
    const pre = await anon("POST", `/v1/intake/${token}/files/presign`, {
      filename: "a.pdf",
      content_type: "application/pdf",
      size: 10,
    });
    expect(pre.statusCode).toBe(409);
    expect(await db.select().from(intakes)).toHaveLength(0);
  });

  it("honeypot stores nothing", async () => {
    const { token } = await websiteLink();
    expect((await send(token, { ...LEAD, website: "x" })).statusCode).toBe(200);
    expect(await db.select().from(intakes)).toHaveLength(0);
  });

  it("allows one live website link per org, enforced by the database", async () => {
    await websiteLink();
    await expect(
      db
        .insert(intakeLinks)
        .values({ orgId: ORG_A, kind: "website", tokenHash: "h3", createdBy: "x" })
    ).rejects.toThrow();
    expect((await websiteLink(pmB)).token).toBeTruthy();
  });
});

describe("files on an invite", () => {
  const body = { filename: "brief.pdf", content_type: "application/pdf", size: 100 };

  async function upload(token: string) {
    const pre = await anon("POST", `/v1/intake/${token}/files/presign`, body);
    const p = pre.json().data;
    return anon("POST", `/v1/intake/${token}/files`, {
      upload_uuid: p.upload_uuid,
      s3_key: p.s3_key,
      file_name: "brief.pdf",
    });
  }

  it("presigns under intake/<id>/ and commits, listing the file", async () => {
    const link = await invite();
    const pre = await anon("POST", `/v1/intake/${link.token}/files/presign`, body);
    expect(pre.statusCode).toBe(200);
    expect(pre.json().data.s3_key).toMatch(
      new RegExp(`^intake/${link.intake_id}/up-\\d+/brief.pdf$`)
    );
    const res = await upload(link.token);
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({
      file_name: "brief.pdf",
      content_type: "application/pdf",
      size: 1234,
    });
    const got = (await anon("GET", `/v1/intake/${link.token}`)).json().data;
    expect(got.files).toHaveLength(1);
    expect(Object.keys(got.files[0]).sort()).toEqual(["content_type", "file_name", "id", "size"]);
  });

  it("rejects keys that are not this intake's, missing objects and duplicates", async () => {
    const a = await invite();
    const b = await invite({ label: "B" });
    const pre = (await anon("POST", `/v1/intake/${a.token}/files/presign`, body)).json().data;
    const commit = (token: string, extra: object) =>
      anon("POST", `/v1/intake/${token}/files`, {
        upload_uuid: pre.upload_uuid,
        s3_key: pre.s3_key,
        file_name: "x.pdf",
        ...extra,
      });
    // Another invite's token cannot claim A's key.
    expect((await commit(b.token, {})).statusCode).toBe(422);
    expect((await commit(a.token, { upload_uuid: "other" })).statusCode).toBe(422);
    expect((await commit(a.token, { s3_key: "uploads/x/y.pdf" })).statusCode).toBe(422);
    expect(
      (await commit(a.token, { upload_uuid: "z", s3_key: `intake/${a.intake_id}/z/missing.pdf` }))
        .statusCode
    ).toBe(422);
    expect((await commit(a.token, {})).statusCode).toBe(201);
    const dup = await commit(a.token, {});
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toBe("File sudah tersimpan");
  });

  it("allows at most 5 files and none after submit", async () => {
    const { token } = await invite();
    for (let i = 0; i < 5; i++) expect((await upload(token)).statusCode).toBe(201);
    const pre = await anon("POST", `/v1/intake/${token}/files/presign`, body);
    expect(pre.statusCode).toBe(422);
    expect(pre.json().message).toBe("Maksimal 5 berkas");
    // A presign obtained earlier cannot slip a 6th in.
    const rows = await db.select().from(intakeAttachments);
    expect(rows).toHaveLength(5);
    const extra = await anon("POST", `/v1/intake/${token}/files`, {
      upload_uuid: "late",
      s3_key: `intake/${(await db.select().from(intakes))[0]?.id}/late/a.pdf`,
      file_name: "a.pdf",
    });
    expect(extra.statusCode).toBe(422);
    await anon("POST", `/v1/intake/${token}/submit`, FULL);
    const id = (await db.select().from(intakes))[0]?.id;
    const afterSubmit = await anon("POST", `/v1/intake/${token}/files`, {
      upload_uuid: "late",
      s3_key: `intake/${id}/late/a.pdf`,
      file_name: "a.pdf",
    });
    expect(afterSubmit.statusCode).toBe(409);
    expect((await anon("POST", `/v1/intake/${token}/files/presign`, body)).statusCode).toBe(409);
  });

  it("refuses a commit when the intake was submitted in between", async () => {
    const { token, intake_id } = await invite();
    const pre = (await anon("POST", `/v1/intake/${token}/files/presign`, body)).json().data;
    await db.update(intakes).set({ status: "submitted" });
    const res = await anon("POST", `/v1/intake/${token}/files`, {
      upload_uuid: pre.upload_uuid,
      s3_key: pre.s3_key,
      file_name: "x.pdf",
    });
    expect(res.statusCode).toBe(409);
    expect(intake_id).toBeTruthy();
  });
});

describe("hardening", () => {
  it("declares public + rate limit config and hides the routes from the spec", async () => {
    const seen: { url: string; config: Record<string, unknown>; hide?: boolean }[] = [];
    const probe = Fastify();
    probe.addHook("onRoute", (r) => {
      if (r.method === "HEAD") return;
      seen.push({
        url: `${String(r.method)} ${r.url}`,
        config: (r.config ?? {}) as Record<string, unknown>,
        hide: (r.schema as { hide?: boolean } | undefined)?.hide,
      });
    });
    probe.setValidatorCompiler(validatorCompiler);
    probe.setSerializerCompiler(serializerCompiler);
    await probe.register(publicIntakeRoutes, { service: {} as PublicIntakeService });
    expect(seen.map((r) => r.url).sort()).toEqual([
      "GET /v1/intake/:token",
      "GET /v1/intake/:token/slots",
      "POST /v1/intake/:token/files",
      "POST /v1/intake/:token/files/presign",
      "POST /v1/intake/:token/submit",
      "PUT /v1/intake/:token",
    ]);
    const expected: Record<string, number> = {
      "GET /v1/intake/:token": 60,
      "GET /v1/intake/:token/slots": 10,
      "PUT /v1/intake/:token": 60,
      "POST /v1/intake/:token/files/presign": 30,
      "POST /v1/intake/:token/files": 30,
      "POST /v1/intake/:token/submit": 10,
    };
    for (const r of seen) {
      expect(r.config.public, r.url).toBe(true);
      const rl = r.config.rateLimit as {
        max: number | ((req: object) => number);
        timeWindow: string;
      };
      expect(rl.timeWindow, r.url).toBe("1 minute");
      if (typeof rl.max === "function") {
        // The submit route picks its budget from the body's form_version.
        expect(rl.max({ body: {} }), r.url).toBe(expected[r.url]);
        expect(rl.max({}), r.url).toBe(expected[r.url]);
        expect(rl.max({ body: { form_version: "website-lead-v1" } }), r.url).toBe(60);
      } else {
        expect(rl.max, r.url).toBe(expected[r.url]);
      }
      expect(r.hide, r.url).toBe(true);
    }
    await app.ready();
    expect(JSON.stringify(app.swagger())).not.toContain("/v1/intake/{token}");
  });

  it("throttles an IP after 60 reads and keys by the forwarded client IP behind a proxy", async () => {
    const test = await createTestDb();
    const proxied = await buildApp({
      env: testEnv(issuer.issuer(), { TRUST_PROXY: "true" }),
      db: test.db,
      closeDb: test.close,
      provisioner: fakeProvisioner(),
    });
    try {
      const get = (ip: string) =>
        proxied.inject({
          method: "GET",
          url: "/v1/intake/unknown",
          headers: { "x-forwarded-for": ip },
        });
      for (let i = 0; i < 60; i++) expect((await get("203.0.113.7")).statusCode).toBe(404);
      expect((await get("203.0.113.7")).statusCode).toBe(429);
      expect((await get("203.0.113.8")).statusCode).toBe(404);
    } finally {
      await proxied.close();
    }
  });

  it("ignores a bearer token on public routes", async () => {
    const link = await publicLink();
    const res = await app.inject({
      method: "GET",
      url: `/v1/intake/${link.token}`,
      headers: bearer(pm),
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("logging", () => {
  it("never writes the raw token (or an org id) to the logs", async () => {
    const lines: string[] = [];
    const test = await createTestDb();
    const logged = await buildApp({
      env: { ...testEnv(issuer.issuer(), { TRUST_PROXY: "true" }), LOG_LEVEL: "trace" },
      db: test.db,
      closeDb: test.close,
      provisioner: fakeProvisioner(),
      presignerFor: presignerFor as unknown as (p: string) => Presigner,
      logStream: { write: (m) => void lines.push(m) },
    });
    try {
      const link = (
        await logged.inject({
          method: "POST",
          url: "/v1/intake-links",
          headers: bearer(pm),
          payload: { kind: "invite", label: "Log" },
        })
      ).json().data as { token: string };
      const t = link.token;
      const ip = { "x-forwarded-for": "192.0.2.9" };
      const req = (method: "GET" | "PUT" | "POST", url: string, payload?: object) =>
        logged.inject({ method, url, payload, headers: ip });
      await req("GET", `/v1/intake/${t}`);
      await req("GET", `/v1/intake/${t}?x=1`);
      await req("PUT", `/v1/intake/${t}`, { contact_email: "bukan" });
      await req("POST", `/v1/intake/${t}/submit`, {});
      await req("POST", `/v1/intake/${t}/files/presign`, {
        filename: "a.pdf",
        content_type: "application/pdf",
        size: 5,
      });
      await req("POST", `/v1/intake/${t}/files`, { upload_uuid: "u", s3_key: "k", file_name: "a" });
      await req("GET", `/v1/intake/${t}/nothing-here`);
      await req("GET", "/v1/intake/unknown-token-value");
      const out = lines.join("");
      expect(out).toContain("/v1/intake/:token");
      expect(out).not.toContain(t);
      expect(out).not.toContain("unknown-token-value");
      expect(out).toContain("/v1/intake/:token/submit");
    } finally {
      await logged.close();
    }
  });
});

describe("redactIntakeUrl", () => {
  it("replaces only the token segment", () => {
    expect(redactIntakeUrl("/v1/intake/abc")).toBe("/v1/intake/:token");
    expect(redactIntakeUrl("/v1/intake/abc/files/presign?x=1")).toBe(
      "/v1/intake/:token/files/presign?x=1"
    );
    expect(redactIntakeUrl("/v1/intakes/abc")).toBe("/v1/intakes/abc");
  });
});

describe("website-lead-v1 submit", () => {
  const LEAD = {
    contact_name: "Ana",
    whatsapp: "6281234567890",
    business_name: "Kopi Ana",
    services: ["website"],
    product_type: "fnb",
    source: "ecommerce",
    locale: "id",
    environment: "production",
  };
  const lead = (extra: object = {}) => ({
    form_version: "website-lead-v1",
    answers: LEAD,
    ...extra,
  });

  it("stores a lead from a public link under its own form version", async () => {
    const { token } = await publicLink();
    const res = await anon("POST", `/v1/intake/${token}/submit`, lead());
    expect(res.statusCode).toBe(200);
    const row = (await db.select().from(intakes))[0];
    expect(row).toMatchObject({
      status: "submitted",
      formVersion: "website-lead-v1",
      companyName: "Kopi Ana",
      contactPhone: "6281234567890",
      projectTitle: "Website – Kopi Ana",
    });
    expect(row?.answers).toEqual(LEAD);
  });

  it("suggests the setup template of the platform the lead picked", async () => {
    const { token } = await publicLink();
    const sent = lead({ answers: { ...LEAD, platform: "shopify" } });
    expect((await anon("POST", `/v1/intake/${token}/submit`, sent)).statusCode).toBe(200);
    const id = (await db.select().from(intakes))[0]?.id;
    const d = (await manage(pm, "GET", `/v1/intakes/${id}`)).json().data;
    expect(d.suggested_template_id).toBe("shopify-mulai");
  });

  it("refuses an invite link and stores nothing new", async () => {
    const { token } = await invite();
    const res = await anon("POST", `/v1/intake/${token}/submit`, lead());
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("Formulir ini tidak bisa dikirim lewat tautan ini");
    expect(await db.select().from(intakes)).toMatchObject([{ status: "draft", answers: {} }]);
  });

  it("validates against the current form (discovery-v2) when no form_version is sent", async () => {
    const { token } = await publicLink();
    expect((await anon("POST", `/v1/intake/${token}/submit`, { answers: LEAD })).statusCode).toBe(
      422
    );
    expect((await anon("POST", `/v1/intake/${token}/submit`, FULL)).statusCode).toBe(200);
    expect((await db.select().from(intakes))[0]?.formVersion).toBe("discovery-v2");
  });

  it("rejects an unknown form_version and an invalid lead", async () => {
    const { token } = await publicLink();
    expect(
      (await anon("POST", `/v1/intake/${token}/submit`, lead({ form_version: "nope" }))).statusCode
    ).toBe(422);
    expect(
      (
        await anon(
          "POST",
          `/v1/intake/${token}/submit`,
          lead({ answers: { ...LEAD, product_type: "weapons" } })
        )
      ).statusCode
    ).toBe(422);
    expect(await db.select().from(intakes)).toHaveLength(0);
  });

  it("drops a honeypot lead silently", async () => {
    const { token } = await publicLink();
    const res = await anon("POST", `/v1/intake/${token}/submit`, lead({ website: "x" }));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("submitted");
    expect(await db.select().from(intakes)).toHaveLength(0);
  });

  it("allows 60 lead submits per minute per IP, but only 10 for discovery", async () => {
    const test = await createTestDb();
    const proxied = await buildApp({
      env: testEnv(issuer.issuer(), { TRUST_PROXY: "true" }),
      db: test.db,
      closeDb: test.close,
      provisioner: fakeProvisioner(),
    });
    try {
      const post = (ip: string, payload: object) =>
        proxied.inject({
          method: "POST",
          url: "/v1/intake/unknown/submit",
          headers: { "x-forwarded-for": ip },
          payload,
        });
      for (let i = 0; i < 10; i++) expect((await post("198.51.100.1", FULL)).statusCode).toBe(404);
      expect((await post("198.51.100.1", FULL)).statusCode).toBe(429);
      for (let i = 0; i < 60; i++) {
        expect((await post("198.51.100.2", lead())).statusCode).toBe(404);
      }
      expect((await post("198.51.100.2", lead())).statusCode).toBe(429);
    } finally {
      await proxied.close();
    }
  });
});
