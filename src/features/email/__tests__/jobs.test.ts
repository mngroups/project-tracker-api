import { createTestDb } from "../../../__tests__/db.js";
import {
  addMember,
  CRON_TEST_SECRET,
  ORG_A,
  startTestIssuer,
  testEnv,
} from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import type { Db } from "../../../db/client.js";
import {
  activities,
  emailOutbox,
  emailPreferences,
  invoicePayments,
  invoices,
  milestones,
  projects,
  weeklyUpdates,
} from "../../../db/schema/index.js";
import { enqueueReminders, enqueueWeeklySummaries, reconcileActionEmails } from "../jobs.js";
import { createEmailRepository, type EmailRepository } from "../repository.js";
import { verifyPreferenceToken } from "../token.js";

const SECRET = "x".repeat(32);
const CTX = { appUrl: "https://app.test", linkSecret: SECRET };

let db: Db;
let close: () => Promise<void>;
let repo: EmailRepository;
let projectId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  repo = createEmailRepository(db);
  const [p] = await db
    .insert(projects)
    .values({ orgId: ORG_A, code: "P1", name: "Website", createdBy: "u" })
    .returning();
  projectId = (p as { id: string }).id;
  await addMember(db, projectId, "client-1");
});
afterEach(() => close());

const outbox = () => db.select().from(emailOutbox);

/** A milestone awaiting approval, submitted at 10:00 WIB on `submittedOn`. */
async function awaiting(submittedOn: string): Promise<string> {
  const [m] = await db
    .insert(milestones)
    .values({
      orgId: ORG_A,
      projectId,
      title: "Desain",
      position: 1,
      status: "awaiting_approval",
    })
    .returning();
  const mid = (m as { id: string }).id;
  const [a] = await db
    .insert(activities)
    .values({
      orgId: ORG_A,
      projectId,
      milestoneId: mid,
      type: "milestone_submitted",
      actorId: "pm-1",
      actorName: "PM",
      createdAt: new Date(`${submittedOn}T10:00:00+07:00`),
    })
    .returning();
  return (a as { id: string }).id;
}

async function invoice(
  status: "issued" | "partially_paid" | "paid" | "void" | "draft",
  dueDate: string,
  issueDate = "2026-12-01"
): Promise<string> {
  const [row] = await db
    .insert(invoices)
    .values({
      orgId: ORG_A,
      projectId,
      number: `INV/${Math.random().toString(36).slice(2, 8)}`,
      status,
      issueDate,
      dueDate,
      subtotal: 1000,
      dpp: 1000,
      ppn: 0,
      total: 1000,
      ppnEnabled: false,
      createdBy: "u",
    })
    .returning();
  return (row as { id: string }).id;
}

describe("approval reminders", () => {
  it("approval reminder on day 3 and 6, not 4", async () => {
    const act = await awaiting("2026-12-01");
    expect(await enqueueReminders(db, repo, "2026-12-03", CTX)).toBe(0);
    expect(await enqueueReminders(db, repo, "2026-12-04", CTX)).toBe(1);
    expect(await enqueueReminders(db, repo, "2026-12-05", CTX)).toBe(0);
    expect(await enqueueReminders(db, repo, "2026-12-07", CTX)).toBe(1);
    const keys = (await outbox()).map((r) => r.dedupeKey).sort();
    expect(keys).toEqual([
      `approval:${act}:remind:2026-12-04`,
      `approval:${act}:remind:2026-12-07`,
    ]);
    const [row] = await outbox();
    expect(row).toMatchObject({ kind: "approval_reminder", recipients: ["client-1@example.test"] });
    expect(row?.data).toMatchObject({ submittedOn: "2026-12-01", milestoneTitle: "Desain" });
  });
});

describe("invoice reminders", () => {
  it("invoice reminders on H-3, H and 1/8 days overdue; none for paid or void", async () => {
    const id = await invoice("issued", "2026-12-20");
    await invoice("paid", "2026-12-20");
    await invoice("void", "2026-12-20");
    await invoice("draft", "2026-12-20");
    const days = [
      "2026-12-16",
      "2026-12-17",
      "2026-12-20",
      "2026-12-21",
      "2026-12-22",
      "2026-12-28",
    ];
    for (const d of days) await enqueueReminders(db, repo, d, CTX);
    const rows = await outbox();
    expect(rows.map((r) => r.dedupeKey).sort()).toEqual([
      `invoice:${id}:due_soon`,
      `invoice:${id}:due_today`,
      `invoice:${id}:overdue:2026-12-21`,
      `invoice:${id}:overdue:2026-12-28`,
    ]);
    const overdue = rows.find((r) => r.dedupeKey.endsWith("2026-12-28"));
    expect(overdue?.data).toMatchObject({
      kind: "invoice_reminder",
      stage: "overdue",
      invoiceId: id,
    });
  });

  it("a partially paid invoice keeps its reminders", async () => {
    const id = await invoice("partially_paid", "2026-12-20");
    await db.insert(invoicePayments).values({
      orgId: ORG_A,
      invoiceId: id,
      paidOn: "2026-12-10",
      amountReceived: 400,
      recordedBy: "u",
      recordedByName: "U",
    });
    expect(await enqueueReminders(db, repo, "2026-12-20", CTX)).toBe(1);
  });

  it("running the daily job twice enqueues nothing new", async () => {
    await awaiting("2026-12-01");
    await invoice("issued", "2026-12-07");
    expect(await enqueueReminders(db, repo, "2026-12-04", CTX)).toBe(2);
    expect(await enqueueReminders(db, repo, "2026-12-04", CTX)).toBe(0);
    expect(await reconcileActionEmails(db, repo, "2026-12-04", CTX)).toBe(2);
    expect(await reconcileActionEmails(db, repo, "2026-12-04", CTX)).toBe(0);
    expect(await outbox()).toHaveLength(4);
  });
});

describe("reconcile", () => {
  it("reconcile fills a missing invoice_issued row once", async () => {
    const recent = await invoice("issued", "2026-12-20", "2026-12-05");
    await invoice("issued", "2026-12-20", "2026-11-01"); // older than 7 days
    await invoice("draft", "2026-12-20", "2026-12-05");
    expect(await reconcileActionEmails(db, repo, "2026-12-09", CTX)).toBe(1);
    expect(await reconcileActionEmails(db, repo, "2026-12-09", CTX)).toBe(0);
    const [row] = await outbox();
    expect(row).toMatchObject({ kind: "invoice_issued", dedupeKey: `invoice:${recent}:issued` });
  });
});

describe("weekly summary", () => {
  const SUMMARY = {
    tasks_done: 2,
    files_added: 1,
    milestones: [],
    progress: 40,
    progress_delta: 10,
    forecast: null,
    empty: false,
  };

  it("weekly summary skips projects without a weekly_updates row and unsubscribed addresses", async () => {
    await addMember(db, projectId, "client-2");
    await addMember(db, projectId, "client-3");
    const [other] = await db
      .insert(projects)
      .values({ orgId: ORG_A, code: "P2", name: "Quiet", createdBy: "u" })
      .returning();
    await addMember(db, (other as { id: string }).id, "client-1");
    await db.insert(weeklyUpdates).values({
      orgId: ORG_A,
      projectId,
      weekStart: "2026-11-30",
      summaryClient: SUMMARY,
      summaryInternal: SUMMARY,
    });
    await db
      .insert(emailPreferences)
      .values({ orgId: ORG_A, email: "client-2@example.test", weeklySummary: false });
    await invoice("issued", "2026-12-20");

    expect(await enqueueWeeklySummaries(db, repo, "2026-11-30", CTX)).toBe(2);
    expect(await enqueueWeeklySummaries(db, repo, "2026-11-30", CTX)).toBe(0);
    const rows = await outbox();
    expect(rows.flatMap((r) => r.recipients).sort()).toEqual([
      "client-1@example.test",
      "client-3@example.test",
    ]);
    const row = rows.find((r) => r.recipients[0] === "client-1@example.test");
    expect(row?.projectId).toBe(projectId);
    const data = row?.data as {
      unsubscribeHref: string;
      oneClickHref: string;
      openInvoices: unknown[];
      weekEnd: string;
    };
    expect(data.oneClickHref).toBe(
      data.unsubscribeHref.replace("/email/berhenti?", "/email/unsubscribe?")
    );
    expect(data.weekEnd).toBe("2026-12-06");
    expect(data.openInvoices).toHaveLength(1);
    const token = new URL(data.unsubscribeHref).searchParams.get("t") ?? "";
    expect(data.unsubscribeHref.startsWith("https://app.test/email/berhenti?t=")).toBe(true);
    expect(verifyPreferenceToken(SECRET, token)).toEqual({
      orgId: ORG_A,
      email: "client-1@example.test",
    });
  });
});

describe("cron wiring", () => {
  it("nothing is enqueued for reminders or weekly when EMAIL_ENABLED is false", async () => {
    await awaiting("2026-12-01");
    const issuer = await startTestIssuer();
    const app = await buildApp({ env: testEnv(issuer.issuer()), db });
    try {
      for (const url of ["/internal/cron/daily", "/internal/cron/weekly"]) {
        const res = await app.inject({
          url,
          headers: { authorization: `Bearer ${CRON_TEST_SECRET}` },
        });
        expect(res.statusCode).toBe(200);
      }
      // Reconcile still runs: the awaiting milestone's missing approval row is filled (not sent).
      const rows = await outbox();
      expect(rows.map((r) => r.kind)).toEqual(["approval_request"]);
      expect(rows[0]?.status).toBe("pending");
    } finally {
      await app.close();
      await issuer.app.close();
    }
  });
});
