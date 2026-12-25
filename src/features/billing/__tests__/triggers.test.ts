import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { callerFixture } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { invoices, milestones, projects } from "../../../db/schema/index.js";
import { createActivityRecorder } from "../../activities/recorder.js";
import { createActivitiesRepository } from "../../activities/repository.js";
import { createProjectsRepository } from "../../projects/repository.js";
import { createInvoicesService } from "../invoices.js";
import { createBillingRepository } from "../repository.js";
import { createBillingService } from "../service.js";
import { createBillingTriggers } from "../triggers.js";

let db: Db;
let close: () => Promise<void>;
let billing: ReturnType<typeof createBillingService>;
let triggers: ReturnType<typeof createBillingTriggers>;
const pm = callerFixture();

async function project(code: string, status: "planning" | "in_progress" = "planning") {
  const [p] = await db
    .insert(projects)
    .values({ orgId: pm.orgId, code, name: code, createdBy: "u", status })
    .returning();
  return p!.id;
}
const drafts = async (projectId: string) =>
  db.select().from(invoices).where(eq(invoices.projectId, projectId));

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  const repo = createBillingRepository(db);
  const projectsRepo = createProjectsRepository(db);
  billing = createBillingService(repo, projectsRepo);
  const inv = createInvoicesService(
    repo,
    projectsRepo,
    createActivityRecorder(createActivitiesRepository(db))
  );
  triggers = createBillingTriggers(repo, inv);
});
afterEach(() => close());

async function dpProject(
  middle:
    | { trigger: "date"; due_on: string }
    | { trigger: "milestone_approved"; milestone_id: string }
    | null
) {
  const id = await project("P");
  const [m] = await db
    .insert(milestones)
    .values({ orgId: pm.orgId, projectId: id, title: "Desain", position: 0 })
    .returning();
  await billing.putProjectBilling(pm, id, {
    contract_value: 1_000,
    ppn_enabled: false,
    pph23_enabled: false,
    billing_name: "K",
    billing_address: null,
    billing_npwp: null,
    billing_email: null,
  });
  await billing.applyPreset(pm, id, {
    scheme: "dp_terms",
    percents: [30, 40, 30],
    middle: [middle ?? { trigger: "milestone_approved", milestone_id: m!.id }],
  });
  return { id, milestoneId: m!.id };
}

describe("afterApprove", () => {
  it("drafts the term linked to the milestone, once", async () => {
    const { id, milestoneId } = await dpProject(null);
    await triggers.afterApprove(pm.orgId, milestoneId);
    await triggers.afterApprove(pm.orgId, milestoneId);
    const rows = await drafts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subtotal: 400, status: "draft" });
  });
});

describe("onStatusChange", () => {
  it("drafts start terms when work starts and final terms when it completes", async () => {
    const { id } = await dpProject(null);
    await triggers.onStatusChange(pm.orgId, id, "planning", "in_progress");
    expect((await drafts(id)).map((r) => r.subtotal)).toEqual([300]);
    await triggers.onStatusChange(pm.orgId, id, "in_progress", "completed");
    expect((await drafts(id)).map((r) => r.subtotal).sort()).toEqual([300, 300]);
  });

  it("ignores other transitions", async () => {
    const { id } = await dpProject(null);
    await triggers.onStatusChange(pm.orgId, id, "planning", "on_hold");
    expect(await drafts(id)).toHaveLength(0);
  });
});

describe("runDaily", () => {
  it("drafts date terms that fell due, only once", async () => {
    const { id } = await dpProject({ trigger: "date", due_on: "2026-12-10" });
    expect(await triggers.runDaily("2026-12-09")).toBe(0);
    expect(await triggers.runDaily("2026-12-15")).toBe(1);
    expect(await triggers.runDaily("2026-12-15")).toBe(0);
    expect((await drafts(id)).map((r) => r.subtotal)).toEqual([400]);
  });

  it("drafts a retainer once a month from its billing day while work is running", async () => {
    const running = await project("R", "in_progress");
    const planned = await project("Q");
    for (const id of [running, planned]) {
      await billing.applyPreset(pm, id, { scheme: "retainer", amount: 5_000, day: 5 });
    }
    expect(await triggers.runDaily("2026-12-03")).toBe(0);
    expect(await triggers.runDaily("2026-12-15")).toBe(1);
    expect(await triggers.runDaily("2026-12-16")).toBe(0);
    expect(await triggers.runDaily("2027-01-05")).toBe(1);
    expect(await drafts(planned)).toHaveLength(0);
    expect((await drafts(running)).map((r) => r.subtotal)).toEqual([5_000, 5_000]);
  });
});
