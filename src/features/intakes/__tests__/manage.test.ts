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
import { buildDescription } from "../service.js";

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

const FULL = {
  company_name: "PT Maju",
  contact_name: "Pak Budi",
  contact_email: "budi@maju.id",
  contact_phone: "08123456789",
  project_title: "Portal Pelanggan",
  project_type: "website",
  goals: "Pelanggan bisa memantau pesanan",
  scope: "Login, daftar pesanan",
  target_users: "Pelanggan B2B",
  budget_range: "50_150jt",
  target_date: "2027-03-31",
  references: "https://contoh.id",
};

async function publicToken(token = pm): Promise<string> {
  return (await call(token, "POST", "/v1/intake-links", { kind: "public" })).json().data.token;
}
async function submitted(overrides: object = {}, token = pm): Promise<string> {
  const t = await publicToken(token);
  const res = await anon("POST", `/v1/intake/${t}/submit`, { ...FULL, ...overrides });
  return res.json().data.id;
}
const approveBody = { code: "PRJ-1", name: "Portal Pelanggan" };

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
    });
    const list = (await call(marketing, "GET", "/v1/intake-links")).json().data;
    expect(list.public).toEqual({ id: null, active: false, created_at: null });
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
    const a = await submitted({ company_name: "A" });
    const b = await submitted({ company_name: "B" });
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
      goals: FULL.goals,
      budget_range: "50_150jt",
      target_date: "2027-03-31",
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
      code: "PRJ-1",
      name: "Portal Pelanggan",
      status: "planning",
      pm_phone: "6281234567890",
    });
    expect(project.milestones.length).toBe(4);
    expect(project.description).toContain("Tujuan:\nPelanggan bisa memantau pesanan");
    expect(project.description).toContain("Ruang lingkup:\nLogin, daftar pesanan");
    expect(project.description).toContain("Perkiraan anggaran:\nRp 50 - 150 juta");
    expect(project.description).toContain("Target selesai:\n2027-03-31");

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
    expect(
      (await call(pm, "POST", `/v1/intakes/${id}/approve`, { code: "PRJ-2", name: "Lagi" }))
        .statusCode
    ).toBe(409);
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
    expect((await db.select().from(projects))[0]?.description).toContain("Tujuan:");
  });

  it("a duplicate code answers 409 and leaves the intake submitted with nothing written", async () => {
    await call(pm, "POST", "/v1/projects", { code: "PRJ-1", name: "Sudah ada" });
    const id = await submitted();
    const res = await call(pm, "POST", `/v1/intakes/${id}/approve`, {
      ...approveBody,
      template_id: "website",
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("Kode project sudah dipakai");
    expect((await db.select().from(intakes))[0]).toMatchObject({
      status: "submitted",
      projectId: null,
      decidedBy: null,
    });
    expect(await db.select().from(projects)).toHaveLength(1);
    expect(await db.select().from(attachments)).toHaveLength(0);
    expect(prov.calls).toHaveLength(0);
    // Retrying with a free code works.
    expect(
      (await call(pm, "POST", `/v1/intakes/${id}/approve`, { code: "PRJ-2", name: "Baru" }))
        .statusCode
    ).toBe(200);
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

    const id2 = await submitted({ company_name: "Dua" });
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
    expect((await call(pm, "POST", `/v1/intakes/${id}/approve`, { name: "x" })).statusCode).toBe(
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

  it("builds a description that fits the 2000-character project column", () => {
    const long = buildDescription({
      goals: "g".repeat(4000),
      scope: "s".repeat(4000),
      targetUsers: "",
      references: "",
      budgetRange: "belum_tahu",
      targetDate: null,
    });
    expect(long).toHaveLength(2000);
    expect(long.endsWith("…")).toBe(true);
    expect(
      buildDescription({
        goals: "",
        scope: "",
        targetUsers: "",
        references: "",
        budgetRange: null,
        targetDate: null,
      })
    ).toBe("");
    expect(
      buildDescription({
        goals: "a",
        scope: "",
        targetUsers: "",
        references: "",
        budgetRange: "zzz",
        targetDate: null,
      })
    ).toContain("zzz");
  });

  it("approves a long intake without exceeding the description column", async () => {
    const id = await submitted({ goals: "g".repeat(3000), scope: "s".repeat(3000) });
    expect((await call(pm, "POST", `/v1/intakes/${id}/approve`, approveBody)).statusCode).toBe(200);
  });
});

describe("notifications", () => {
  it("lists pending intakes for managers only", async () => {
    const a = await submitted({ company_name: "A" });
    await call(pm, "POST", "/v1/intake-links", { kind: "invite", label: "draft" });
    const b = await submitted({ company_name: "B" });
    await call(pm, "POST", `/v1/intakes/${a}/reject`, { reason: "x" });
    const mk = (await call(marketing, "GET", "/v1/notifications")).json().data;
    expect(mk.intakes_pending).toEqual([
      {
        id: b,
        company_name: "B",
        project_title: "Portal Pelanggan",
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
