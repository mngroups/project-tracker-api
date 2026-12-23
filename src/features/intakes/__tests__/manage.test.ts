import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  fakePresignerFor,
  fakeProvisioner,
  ORG_B,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import {
  activities,
  attachments,
  intakes,
  projectMembers,
  projects,
} from "../../../db/schema/index.js";
import { ProvisioningError } from "../../../integrations/auth-provisioning.js";
import { projectCodeYear } from "../../projects/repository.js";
import { formFor } from "../forms/index.js";
import { buildDescription } from "../service.js";
import { submitBody } from "./fixtures.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let prov: ReturnType<typeof fakeProvisioner>;
let pm: string;
let marketing: string;
let client: string;
let pmB: string;

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina PM" });
  marketing = await tokenFor(issuer, ["project:view", "project.intake:manage"], {
    sub: "mk-1",
    name: "Mira",
  });
  client = await tokenFor(issuer, ["project:view", "project.milestone:approve"], { sub: "c-1" });
  pmB = await tokenFor(issuer, ["project:all"], { sub: "pm-b", orgId: ORG_B, name: "PM B" });
});
beforeEach(async () => {
  const test = await createTestDb();
  db = test.db;
  prov = fakeProvisioner();
  app = await buildApp({
    env: testEnv(issuer.issuer()),
    db,
    closeDb: test.close,
    provisioner: prov,
    presignerFor: fakePresignerFor() as unknown as (p: string) => Presigner,
    presigner: {
      stat: async () => null,
      presignDownload: async (p: { key: string }) => ({
        url: `https://s3.test/${p.key}`,
        expires_in: 300,
      }),
    } as unknown as Presigner,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

type Method = "GET" | "POST";
const call = (token: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(token), payload });
const anon = (method: Method | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { "x-forwarded-for": "198.51.100.1" } });

const FULL = submitBody();

async function publicToken(token = pm): Promise<string> {
  return (await call(token, "POST", "/v1/intake-links", { kind: "public" })).json().data.token;
}
async function submitted(overrides: Record<string, unknown> = {}, token = pm): Promise<string> {
  const t = await publicToken(token);
  const res = await anon("POST", `/v1/intake/${t}/submit`, submitBody(overrides));
  return res.json().data.id;
}
const approveBody = { name: "Portal Pelanggan" };

describe("permissions", () => {
  it("a client (view only) is refused on every manage route", async () => {
    const id = await submitted();
    const checks: [Method, string, object?][] = [
      ["GET", "/v1/intakes"],
      ["GET", `/v1/intakes/${id}`],
      ["GET", `/v1/intakes/${id}/files/${id}/download`],
      ["GET", "/v1/intake-links"],
      ["POST", "/v1/intake-links", { kind: "public" }],
      ["POST", `/v1/intake-links/${id}/revoke`, {}],
      ["POST", `/v1/intakes/${id}/reject`, { reason: "x" }],
      ["POST", `/v1/intakes/${id}/approve`, approveBody],
    ];
    for (const [m, url, body] of checks)
      expect((await call(client, m, url, body)).statusCode, url).toBe(403);
  });

  it("Marketing lists and rejects but cannot approve", async () => {
    const id = await submitted();
    expect((await call(marketing, "GET", "/v1/intakes")).statusCode).toBe(200);
    const approve = await call(marketing, "POST", `/v1/intakes/${id}/approve`, approveBody);
    expect(approve.statusCode).toBe(403);
    expect((await db.select().from(projects)).length).toBe(0);
    const reject = await call(marketing, "POST", `/v1/intakes/${id}/reject`, {
      reason: "Di luar layanan",
    });
    expect(reject.statusCode).toBe(200);
  });
});

describe("links", () => {
  it("creates an invite with a prefilled draft and returns the token once", async () => {
    const res = await call(marketing, "POST", "/v1/intake-links", {
      kind: "invite",
      label: "Pak Budi",
      contact_name: "Budi",
      contact_email: " BUDI@Maju.ID ",
      company_name: "PT Maju",
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const d = res.json().data;
    expect(d.token).toHaveLength(43);
    const [row] = await db.select().from(intakes);
    expect(row).toMatchObject({
      id: d.intake_id,
      status: "draft",
      companyName: "PT Maju",
      contactName: "Budi",
      contactEmail: "budi@maju.id",
      projectTitle: "PT Maju",
      answers: { business_name: "PT Maju", contact_name: "Budi", email: "budi@maju.id" },
    });
    const list = (await call(marketing, "GET", "/v1/intake-links")).json().data;
    expect(list.public).toEqual({ id: null, active: false, created_at: null, token: null });
    expect(list.invites).toHaveLength(1);
    expect(list.invites[0]).toMatchObject({
      id: d.id,
      label: "Pak Budi",
      intake_status: "draft",
      revoked_at: null,
    });
    expect(JSON.stringify(list)).not.toContain(d.token);
  });

  it("requires a label for an invite", async () => {
    expect((await call(pm, "POST", "/v1/intake-links", { kind: "invite" })).statusCode).toBe(422);
    expect((await call(pm, "POST", "/v1/intake-links", { kind: "other" })).statusCode).toBe(422);
  });

  it("rotates the public link and reports it as active without the token", async () => {
    const t1 = await publicToken();
    const t2 = await publicToken();
    expect(t1).not.toBe(t2);
    const list = (await call(pm, "GET", "/v1/intake-links")).json().data;
    expect(list.public.active).toBe(true);
    expect(list.public.created_at).toBeTruthy();
    expect(JSON.stringify(list)).not.toContain(t2);
  });

  it("reports the website link apart from the public one, without the token", async () => {
    const before = (await call(pm, "GET", "/v1/intake-links")).json().data;
    expect(before.website).toEqual({ id: null, active: false, created_at: null, token: null });
    const res = await call(pm, "POST", "/v1/intake-links", { kind: "website" });
    expect(res.json().data).toMatchObject({ kind: "website", intake_id: null });
    const list = (await call(pm, "GET", "/v1/intake-links")).json().data;
    expect(list.website).toMatchObject({ id: res.json().data.id, active: true });
    expect(list.public.active).toBe(false);
    expect(list.invites).toEqual([]);
    expect(JSON.stringify(list)).not.toContain(res.json().data.token);
  });

  it("revokes (idempotently), answers 404 for another org's link", async () => {
    const link = (await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "X" })).json()
      .data;
    expect((await call(pm, "POST", `/v1/intake-links/${link.id}/revoke`, {})).statusCode).toBe(200);
    expect((await call(pm, "POST", `/v1/intake-links/${link.id}/revoke`, {})).statusCode).toBe(200);
    expect((await anon("GET", `/v1/intake/${link.token}`)).statusCode).toBe(410);
    expect((await call(pmB, "POST", `/v1/intake-links/${link.id}/revoke`, {})).statusCode).toBe(
      404
    );
    const other = (
      await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "Y" })
    ).json().data;
    expect((await call(pmB, "POST", `/v1/intake-links/${other.id}/revoke`, {})).statusCode).toBe(
      404
    );
    expect((await anon("GET", `/v1/intake/${other.token}`)).statusCode).toBe(200);
    expect((await call(pmB, "GET", "/v1/intake-links")).json().data.invites).toEqual([]);
  });
});

describe("list and detail", () => {
  it("lists newest first with counts per status, filterable; drafts of live invites only", async () => {
    const a = await submitted({ business_name: "A" });
    const b = await submitted({ business_name: "B" });
    const live = (
      await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "Live" })
    ).json().data;
    const dead = (
      await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "Dead" })
    ).json().data;
    await call(pm, "POST", `/v1/intake-links/${dead.id}/revoke`, {});
    await call(pm, "POST", `/v1/intakes/${a}/reject`, { reason: "Tidak sesuai" });

    const all = (await call(marketing, "GET", "/v1/intakes")).json().data;
    expect(all.counts).toEqual({ draft: 1, submitted: 1, approved: 0, rejected: 1 });
    expect(all.items.map((i: { id: string }) => i.id)).toContain(live.intake_id);
    expect(all.items.map((i: { id: string }) => i.id)).not.toContain(dead.intake_id);
    const only = (await call(marketing, "GET", "/v1/intakes?status=submitted")).json().data;
    expect(only.items.map((i: { id: string }) => i.id)).toEqual([b]);
    expect(only.counts.rejected).toBe(1);
    expect(only.items[0]).toMatchObject({
      company_name: "B",
      link_kind: "public",
      files_count: 0,
      project_id: null,
    });
    expect((await call(marketing, "GET", "/v1/intakes?status=bad")).statusCode).toBe(422);
    // Submitted rows first (newest activity), org B sees nothing.
    expect((await call(pmB, "GET", "/v1/intakes")).json().data.items).toEqual([]);
  });

  it("returns the full intake with files, and 404 across orgs", async () => {
    const link = (
      await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "Budi" })
    ).json().data;
    const pre = (
      await anon("POST", `/v1/intake/${link.token}/files/presign`, {
        filename: "brief.pdf",
        content_type: "application/pdf",
        size: 10,
      })
    ).json().data;
    await anon("POST", `/v1/intake/${link.token}/files`, {
      upload_uuid: pre.upload_uuid,
      s3_key: pre.s3_key,
      file_name: "brief.pdf",
    });
    await anon("POST", `/v1/intake/${link.token}/submit`, FULL);

    const d = (await call(pm, "GET", `/v1/intakes/${link.intake_id}`)).json().data;
    expect(d).toMatchObject({
      status: "submitted",
      company_name: "PT Maju",
      form_version: "discovery-v2",
      services: ["website"],
      suggested_template_id: "website",
      answers: FULL.answers,
      link_label: "Budi",
      link_kind: "invite",
      reject_reason: null,
      project_id: null,
      files_count: 1,
    });
    expect(d.files).toHaveLength(1);
    const dl = await call(
      pm,
      "GET",
      `/v1/intakes/${link.intake_id}/files/${d.files[0].id}/download`
    );
    expect(dl.json().data).toEqual({ url: `https://s3.test/${pre.s3_key}`, expires_in: 300 });

    expect((await call(pmB, "GET", `/v1/intakes/${link.intake_id}`)).statusCode).toBe(404);
    expect(
      (await call(pmB, "GET", `/v1/intakes/${link.intake_id}/files/${d.files[0].id}/download`))
        .statusCode
    ).toBe(404);
    const none = "00000000-0000-4000-8000-000000000999";
    expect((await call(pm, "GET", `/v1/intakes/${none}`)).statusCode).toBe(404);
    expect(
      (await call(pm, "GET", `/v1/intakes/${link.intake_id}/files/${none}/download`)).statusCode
    ).toBe(404);
  });
});

describe("reject", () => {
  it("records the reason and decider; only submitted can be rejected", async () => {
    const id = await submitted();
    expect((await call(pm, "POST", `/v1/intakes/${id}/reject`, { reason: "  " })).statusCode).toBe(
      422
    );
    expect(
      (await call(pm, "POST", `/v1/intakes/${id}/reject`, { reason: "Anggaran tidak cocok" }))
        .statusCode
    ).toBe(200);
    const d = (await call(pm, "GET", `/v1/intakes/${id}`)).json().data;
    expect(d).toMatchObject({
      status: "rejected",
      reject_reason: "Anggaran tidak cocok",
      decided_by_name: "Rina PM",
    });
    expect(d.decided_at).toBeTruthy();
    expect(
      (await call(pm, "POST", `/v1/intakes/${id}/reject`, { reason: "lagi" })).statusCode
    ).toBe(409);
    expect((await call(pm, "POST", `/v1/intakes/${id}/approve`, approveBody)).statusCode).toBe(409);
    expect((await call(pmB, "POST", `/v1/intakes/${id}/reject`, { reason: "x" })).statusCode).toBe(
      404
    );
  });

  it("a draft cannot be rejected or approved", async () => {
    const link = (await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "D" })).json()
      .data;
    expect(
      (await call(pm, "POST", `/v1/intakes/${link.intake_id}/reject`, { reason: "x" })).statusCode
    ).toBe(409);
    expect(
      (await call(pm, "POST", `/v1/intakes/${link.intake_id}/approve`, approveBody)).statusCode
    ).toBe(409);
  });
});

describe("approve", () => {
  async function withFile(): Promise<string> {
    const link = (
      await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "Budi" })
    ).json().data;
    const pre = (
      await anon("POST", `/v1/intake/${link.token}/files/presign`, {
        filename: "brief.pdf",
        content_type: "application/pdf",
        size: 10,
      })
    ).json().data;
    await anon("POST", `/v1/intake/${link.token}/files`, {
      upload_uuid: pre.upload_uuid,
      s3_key: pre.s3_key,
      file_name: "brief.pdf",
    });
    await anon("POST", `/v1/intake/${link.token}/submit`, FULL);
    return link.intake_id;
  }

  it("creates the project from the template, moves files, adds the client, marks approved", async () => {
    const id = await withFile();
    const res = await call(pm, "POST", `/v1/intakes/${id}/approve`, {
      ...approveBody,
      template_id: "website",
      pm_name: "Rina",
      pm_phone: "0812 3456 7890",
      start_date: "2027-01-01",
      target_date: "2027-03-31",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const data = res.json().data;
    expect(data.client_access).toBe("granted");
    expect(data.client).toEqual({
      user_id: "u-budi@maju.id",
      email: "budi@maju.id",
      created: true,
      temporary_password: "Sementara-1234",
    });
    expect(prov.calls).toEqual([
      { orgId: expect.any(String), email: "budi@maju.id", name: "Pak Budi" },
    ]);

    const project = (await call(pm, "GET", `/v1/projects/${data.project_id}`)).json().data;
    expect(project).toMatchObject({
      code: `PRJ-${projectCodeYear(new Date())}-001`,
      name: "Portal Pelanggan",
      status: "planning",
      pm_phone: "6281234567890",
    });
    expect(project.milestones.length).toBe(4);
    expect(project.description).toContain("Ringkasan Discovery");
    expect(project.description).toContain(
      "Tujuan:\nMeningkatkan penjualan\nPelanggan bisa memantau pesanan"
    );
    expect(project.description).toContain("- Website / Platform digital (Wajib)");
    expect(project.description).toContain("Anggaran:\nRp 25 - 75 juta");
    expect(project.description).toContain("Target peluncuran:\n2027-03-31");
    // Staff see where the project came from; a client does not.
    expect(project.intake_id).toBe(id);
    expect((await db.select().from(projects))[0]?.intakeId).toBe(id);

    const files = await db.select().from(attachments);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      projectId: data.project_id,
      fileName: "brief.pdf",
      uploadedByName: "Pak Budi",
      isInternal: false,
    });
    const intake = (await call(pm, "GET", `/v1/intakes/${id}`)).json().data;
    expect(intake).toMatchObject({
      status: "approved",
      project_id: data.project_id,
      decided_by_name: "Rina PM",
      files_count: 1,
    });
    const act = (await db.select().from(activities)).find(
      (a) => a.type === "project_created_from_intake"
    );
    expect(act).toMatchObject({
      projectId: data.project_id,
      actorName: "Rina PM",
      isInternal: true,
    });
    expect((await db.select().from(projectMembers))[0]).toMatchObject({
      userId: "u-budi@maju.id",
      projectId: data.project_id,
    });

    // The client can now see the project; a second approve is refused.
    const clientToken = await tokenFor(issuer, ["project:view"], { sub: "u-budi@maju.id" });
    expect((await call(clientToken, "GET", "/v1/projects")).json().data.total).toBe(1);
    const asClient = await call(clientToken, "GET", `/v1/projects/${data.project_id}`);
    expect(asClient.json().data.intake_id).toBeNull();
    // Tim cannot open the intake, so gets no link; Marketing and PM can.
    const tim = await tokenFor(issuer, ["project:view", "project.internal:view"], { sub: "tim-1" });
    const intakeIdOf = async (t: string) =>
      (await call(t, "GET", `/v1/projects/${data.project_id}`)).json().data.intake_id;
    expect(await intakeIdOf(tim)).toBeNull();
    expect(await intakeIdOf(marketing)).toBe(id);
    expect(await intakeIdOf(pm)).toBe(id);
    expect((await call(pm, "POST", `/v1/intakes/${id}/approve`, { name: "Lagi" })).statusCode).toBe(
      409
    );
  });

  it("pre-selects the template from the services and creates branding/interior milestones", async () => {
    const id = await submitted({
      services: ["branding", "interior"],
      service_priority: { branding: "wajib", interior: "pelengkap" },
      branding_type: "baru",
      interior_condition: "baru",
      web_platform: "web",
    });
    const d = (await call(pm, "GET", `/v1/intakes/${id}`)).json().data;
    expect(d.suggested_template_id).toBe("branding");
    expect(d.services).toEqual(["branding", "interior"]);
    // Hidden conditionals were dropped on submit.
    expect(d.answers.web_platform).toBeUndefined();
    const titles = async (template_id: string, code: string) => {
      const res = await call(pm, "POST", `/v1/intakes/${id}/approve`, {
        name: code,
        template_id,
        create_client_account: false,
      });
      return res;
    };
    const res = await titles("branding", "BR-1");
    const p = (await call(pm, "GET", `/v1/projects/${res.json().data.project_id}`)).json().data;
    expect(p.milestones.map((m: { title: string }) => m.title)).toEqual([
      "Discovery & riset",
      "Konsep & moodboard",
      "Desain identitas",
      "Brand guideline & serah terima",
    ]);
    const id2 = await submitted({
      services: ["interior"],
      service_priority: { interior: "wajib" },
      interior_condition: "renovasi",
    });
    expect((await call(pm, "GET", `/v1/intakes/${id2}`)).json().data.suggested_template_id).toBe(
      "interior"
    );
    const r2 = await call(pm, "POST", `/v1/intakes/${id2}/approve`, {
      name: "IN",
      template_id: "interior",
      create_client_account: false,
    });
    const p2 = (await call(pm, "GET", `/v1/projects/${r2.json().data.project_id}`)).json().data;
    expect(p2.milestones.map((m: { title: string }) => m.title)).toEqual([
      "Survei & brief",
      "Konsep & layout",
      "Desain detail & RAB",
      "Pelaksanaan",
      "Serah terima",
    ]);
    const id3 = await submitted({
      services: ["lainnya"],
      services_other: "Fotografi",
      service_priority: { lainnya: "wajib" },
    });
    expect(
      (await call(pm, "GET", `/v1/intakes/${id3}`)).json().data.suggested_template_id
    ).toBeNull();
    const id4 = await submitted({
      services: ["mobile_app"],
      service_priority: { mobile_app: "wajib" },
    });
    expect((await call(pm, "GET", `/v1/intakes/${id4}`)).json().data.suggested_template_id).toBe(
      "pengembangan-aplikasi"
    );
  });

  it("skips the client account when asked", async () => {
    const id = await submitted();
    const res = await call(pm, "POST", `/v1/intakes/${id}/approve`, {
      ...approveBody,
      create_client_account: false,
    });
    expect(res.json().data).toMatchObject({ client: null, client_access: "skipped" });
    expect(prov.calls).toHaveLength(0);
    expect(await db.select().from(projectMembers)).toHaveLength(0);
    expect((await db.select().from(projects))[0]?.description).toContain("Ringkasan Discovery");
  });

  it("numbers the new project after the org's existing ones", async () => {
    const year = projectCodeYear(new Date());
    await call(pm, "POST", "/v1/projects", { name: "Sudah ada" });
    const id = await submitted();
    const res = await call(pm, "POST", `/v1/intakes/${id}/approve`, {
      ...approveBody,
      code: "MANUAL",
      create_client_account: false,
    });
    expect(res.statusCode).toBe(200);
    const project = (await call(pm, "GET", `/v1/projects/${res.json().data.project_id}`)).json();
    expect(project.data.code).toBe(`PRJ-${year}-002`);
  });

  it("keeps the project when provisioning fails and reports the reason", async () => {
    const id = await submitted();
    prov.state.fail = new ProvisioningError("x", "app_not_enabled", 403);
    const res = await call(pm, "POST", `/v1/intakes/${id}/approve`, approveBody);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      client: null,
      client_access: "failed",
      reason: "app_not_enabled",
    });
    expect(await db.select().from(projects)).toHaveLength(1);
    expect((await db.select().from(intakes))[0]?.status).toBe("approved");
    expect(await db.select().from(projectMembers)).toHaveLength(0);

    const id2 = await submitted({ business_name: "Dua" });
    prov.state.fail = null;
    prov.provisionClient = async () => {
      throw new Error("jaringan");
    };
    const res2 = await call(pm, "POST", `/v1/intakes/${id2}/approve`, {
      code: "PRJ-9",
      name: "Dua",
    });
    expect(res2.json().data).toMatchObject({ client_access: "failed", reason: "unknown" });
    prov.state.fail = new ProvisioningError("x");
  });

  it("validates the approve body and is org-scoped", async () => {
    const id = await submitted();
    expect((await call(pm, "POST", `/v1/intakes/${id}/approve`, { name: "" })).statusCode).toBe(
      422
    );
    expect(
      (await call(pm, "POST", `/v1/intakes/${id}/approve`, { ...approveBody, template_id: "nope" }))
        .statusCode
    ).toBe(422);
    expect(
      (
        await call(pm, "POST", `/v1/intakes/${id}/approve`, {
          ...approveBody,
          start_date: "2027-02-01",
          target_date: "2027-01-01",
        })
      ).statusCode
    ).toBe(422);
    expect((await call(pmB, "POST", `/v1/intakes/${id}/approve`, approveBody)).statusCode).toBe(
      404
    );
    expect(await db.select().from(projects)).toHaveLength(0);
  });

  it("builds the Ringkasan Discovery digest and cuts it at 2000 characters", () => {
    const spec = formFor("discovery-v1");
    const text = buildDescription(spec, {
      ...FULL.answers,
      main_goals: ["brand_image", "lainnya"],
      main_goals_other: "Ekspansi",
      success_target: "100 lead",
      services: ["website", "lainnya"],
      services_other: "Fotografi",
      service_priority: { website: "wajib", lainnya: "pelengkap" },
      budget: "lt_25jt",
      target_launch: { flexible: true },
    });
    expect(text.startsWith("Ringkasan Discovery\n\nTujuan:\n")).toBe(true);
    expect(text).toContain("Memperkuat brand image, Ekspansi\nPelanggan bisa memantau pesanan");
    expect(text).toContain("Ukuran keberhasilan:\nOmzet, 100 lead");
    expect(text).toContain("- Website / Platform digital (Wajib)\n- Fotografi (Pelengkap)");
    expect(text).toContain("Anggaran:\nKurang dari Rp 25 juta");
    expect(text).toContain("Target peluncuran:\nFleksibel");
    expect(buildDescription(spec, { ...FULL.answers, target_launch: undefined })).not.toContain(
      "Target peluncuran"
    );
    const long = buildDescription(spec, { vision: "g".repeat(4000) });
    expect(long).toHaveLength(2000);
    expect(long.endsWith("…")).toBe(true);
    // Unknown option values and no answers at all are tolerated.
    expect(buildDescription(spec, { services: ["zzz"], budget: "zzz" })).toContain("zzz");
    expect(buildDescription(spec, {})).toBe("");
  });

  it("approves a long intake without exceeding the description column", async () => {
    const id = await submitted({
      vision: "g".repeat(2000),
      needs_detail: "s".repeat(2000),
      about_business: "a",
    });
    expect((await call(pm, "POST", `/v1/intakes/${id}/approve`, approveBody)).statusCode).toBe(200);
  });
});

describe("notifications", () => {
  it("lists pending intakes for managers only", async () => {
    const a = await submitted({ business_name: "A" });
    await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "draft" });
    const b = await submitted({ business_name: "B" });
    await call(pm, "POST", `/v1/intakes/${a}/reject`, { reason: "x" });
    const mk = (await call(marketing, "GET", "/v1/notifications")).json().data;
    expect(mk.intakes_pending).toEqual([
      {
        id: b,
        company_name: "B",
        project_title: "Website – B",
        submitted_at: expect.any(String),
        href: `/calon-project/${b}`,
      },
    ]);
    expect((await call(pm, "GET", "/v1/notifications")).json().data.intakes_pending).toHaveLength(
      1
    );
    expect((await call(client, "GET", "/v1/notifications")).json().data.intakes_pending).toEqual(
      []
    );
    expect((await call(pmB, "GET", "/v1/notifications")).json().data.intakes_pending).toEqual([]);
  });
});
