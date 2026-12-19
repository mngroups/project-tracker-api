import type { DevIssuer } from "@mono/server-kit/dev";
import type { FastifyInstance } from "fastify";
import { createTestDb } from "../../../__tests__/db.js";
import {
  bearer,
  CRON_TEST_SECRET,
  fakeDirectory,
  fakePresignerFor,
  fakeProvisioner,
  startTestIssuer,
  testEnv,
  tokenFor,
} from "../../../__tests__/helpers.js";
import { buildApp, type Presigner } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import { emailOutbox } from "../../../db/schema/index.js";
import type { EmailTransport, OutgoingEmail } from "../../../integrations/email/transport.js";
import { submitBody } from "../../intakes/__tests__/fixtures.js";

let issuer: DevIssuer;
let app: FastifyInstance;
let db: Db;
let pm: string;
let sent: OutgoingEmail[];
let directory: ReturnType<typeof fakeDirectory>;

const transport: EmailTransport = {
  async send(m) {
    sent.push(m);
    return { id: `re_${sent.length}` };
  },
};

beforeAll(async () => {
  issuer = await startTestIssuer();
  pm = await tokenFor(issuer, ["project:all"], { sub: "pm-1", name: "Rina" });
});
beforeEach(async () => {
  sent = [];
  directory = fakeDirectory([
    { userId: "pm-1", name: "Rina", email: "rina@org.id", permissions: ["project:all"] },
    {
      userId: "pm-2",
      name: "Dodi",
      email: "dodi@org.id",
      permissions: ["project:manage", "project:view"],
    },
    {
      userId: "mkt-1",
      name: "Sari",
      email: "sari@org.id",
      permissions: ["project.intake:manage", "project:view"],
    },
    {
      userId: "team-1",
      name: "Tono",
      email: "tono@org.id",
      permissions: ["project.internal:view", "project:view"],
    },
  ]);
  const test = await createTestDb();
  db = test.db;
  app = await buildApp({
    env: testEnv(issuer.issuer(), {
      EMAIL_ENABLED: "true",
      EMAIL_LINK_SECRET: "x".repeat(32),
      APP_URL: "https://app.test",
    }),
    db,
    closeDb: test.close,
    emailTransport: transport,
    directory,
    provisioner: fakeProvisioner(),
    presignerFor: fakePresignerFor() as unknown as (p: string) => Presigner,
  });
});
afterEach(() => app.close());
afterAll(() => issuer.app.close());

const call = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: bearer(pm), payload });
const anon = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
const outbox = () => db.select().from(emailOutbox);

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

async function websiteLead(): Promise<string> {
  const link = (await call("POST", "/v1/intake-links", { kind: "website" })).json().data;
  const res = await anon(`/v1/intake/${link.token}/submit`, {
    form_version: "website-lead-v1",
    answers: LEAD,
  });
  expect(res.statusCode).toBe(200);
  return res.json().data.id as string;
}

describe("a calon project comes in", () => {
  it("emails Marketing and the Project Managers, never the rest of the team", async () => {
    const id = await websiteLead();
    const [row] = await outbox();
    expect(row).toMatchObject({
      kind: "intake_submitted",
      intakeId: id,
      projectId: null,
      status: "sent",
      // Dodi manages projects but holds no calon project permission.
      recipients: ["rina@org.id", "sari@org.id"],
    });
    expect(directory.state.calls).toEqual([
      { orgId: expect.any(String), permission: "project.intake:manage" },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Calon project baru: Website – Kopi Ana");
    expect(sent[0]?.text).toContain(`https://app.test/calon-project/${id}`);
    expect(sent[0]?.text).toContain("Formulir website");
    expect(sent[0]?.text).not.toContain("Balas email ini");
  });

  it("lets Marketing reply to the lead when the form had an email", async () => {
    const link = (await call("POST", "/v1/intake-links", { kind: "public" })).json().data;
    const res = await anon(`/v1/intake/${link.token}/submit`, submitBody());
    expect(res.statusCode).toBe(200);
    expect(sent[0]?.replyTo).toBe("budi@maju.id");
    expect(sent[0]?.text).toContain("Tautan umum");
  });

  it("emails once an invite's draft is submitted", async () => {
    const inv = (await call("POST", "/v1/intake-links", { kind: "invite", label: "Budi" })).json()
      .data;
    expect(await outbox()).toHaveLength(0);
    await anon(`/v1/intake/${inv.token}/submit`, submitBody());
    expect(await outbox()).toMatchObject([{ kind: "intake_submitted", intakeId: inv.intake_id }]);
    expect(sent[0]?.text).toContain("Undangan");
  });

  it("sends nothing for a bot that filled the honeypot", async () => {
    const link = (await call("POST", "/v1/intake-links", { kind: "public" })).json().data;
    await anon(`/v1/intake/${link.token}/submit`, { ...submitBody(), website: "spam" });
    expect(await outbox()).toHaveLength(0);
    expect(directory.state.calls).toHaveLength(0);
  });

  it("still takes the lead when the auth service is down, and the daily job catches up", async () => {
    directory.state.down = true;
    const id = await websiteLead();
    expect(await outbox()).toHaveLength(0);
    directory.state.down = false;
    const cron = await app.inject({
      method: "GET",
      url: "/internal/cron/daily",
      headers: { authorization: `Bearer ${CRON_TEST_SECRET}` },
    });
    expect(cron.statusCode).toBe(200);
    expect(await outbox()).toMatchObject([{ kind: "intake_submitted", intakeId: id }]);
    expect(sent).toHaveLength(1);
  });
});

describe("a project is created", () => {
  it("emails the other Project Managers, not the one who created it", async () => {
    const res = await call("POST", "/v1/projects", {
      code: "WEB",
      name: "Website Kopi",
      start_date: "2027-01-04",
    });
    const id = res.json().data.id as string;
    const [row] = await outbox();
    expect(row).toMatchObject({
      kind: "project_created",
      projectId: id,
      status: "sent",
      recipients: ["dodi@org.id"],
    });
    expect(sent[0]?.subject).toBe("Project baru: Website Kopi");
    expect(sent[0]?.text).toContain("Dibuat oleh: Rina");
    expect(sent[0]?.text).toContain("Mulai: 4 Januari 2027");
    expect(sent[0]?.text).toContain(`https://app.test/projects/${id}`);
  });

  it("says when the project came from an approved calon project", async () => {
    const intakeId = await websiteLead();
    sent = [];
    const res = await call("POST", `/v1/intakes/${intakeId}/approve`, { name: "Portal Kopi" });
    expect(res.statusCode).toBe(200);
    const projectId = res.json().data.project_id as string;
    const rows = await outbox();
    expect(rows.find((r) => r.kind === "project_created")).toMatchObject({
      projectId,
      recipients: ["dodi@org.id"],
    });
    expect(sent.map((m) => m.subject)).toEqual(["Project baru: Portal Kopi"]);
    expect(sent[0]?.text).toContain("Dari calon project");
  });

  it("catches up a project created while auth was down, still without its creator", async () => {
    directory.state.down = true;
    await call("POST", "/v1/projects", { code: "APP", name: "Aplikasi Kopi" });
    expect(await outbox()).toHaveLength(0);
    directory.state.down = false;
    await app.inject({
      method: "GET",
      url: "/internal/cron/daily",
      headers: { authorization: `Bearer ${CRON_TEST_SECRET}` },
    });
    expect(await outbox()).toMatchObject([
      { kind: "project_created", recipients: ["dodi@org.id"] },
    ]);
    expect(sent[0]?.text).toContain("Dibuat oleh: Rina");
  });

  it("sends nothing for an internal project", async () => {
    await call("POST", "/v1/projects", { name: "Riset", kind: "internal" });
    expect(await outbox()).toHaveLength(0);
  });
});
