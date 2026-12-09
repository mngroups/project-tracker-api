import { eq } from "drizzle-orm";
import { createTestDb } from "../../../__tests__/db.js";
import { ORG_A } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { emailOutbox, projects } from "../../../db/schema/index.js";
import { EmailSendError, type OutgoingEmail } from "../../../integrations/email/transport.js";
import { createEmailDispatcher, type Relevance } from "../dispatcher.js";
import { createEmailRepository, type NewEmail } from "../repository.js";

let db: Db;
let close: () => Promise<void>;
let projectId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  const [p] = await db
    .insert(projects)
    .values({ orgId: ORG_A, code: "P1", name: "Website", createdBy: "u" })
    .returning();
  projectId = (p as { id: string }).id;
});
afterEach(() => close());

const NOW = new Date("2026-12-09T03:00:00Z"); // 10:00 WIB

function approval(key: string, overrides: Partial<NewEmail> = {}): NewEmail {
  return {
    orgId: ORG_A,
    projectId,
    kind: "approval_request",
    dedupeKey: key,
    recipients: ["client@x.id"],
    data: {
      kind: "approval_request",
      projectName: "Website",
      milestoneTitle: "Desain",
      submittedOn: "2026-12-09",
      href: "https://app.test/x",
      fromName: "PT Acme",
      replyTo: "pm@acme.id",
      milestoneId: "m1",
    },
    ...overrides,
  };
}
function invoice(key: string): NewEmail {
  return {
    orgId: ORG_A,
    projectId,
    kind: "invoice_issued",
    dedupeKey: key,
    recipients: ["finance@x.id"],
    data: {
      kind: "invoice_issued",
      projectName: "Website",
      invoiceNumber: "INV/1",
      total: 100,
      outstanding: 100,
      dueDate: "2026-12-23",
      bank: null,
      href: "https://app.test/i",
      fromName: "PT Acme",
      replyTo: null,
      invoiceId: "i1",
    },
  };
}
function weekly(key: string): NewEmail {
  return {
    orgId: ORG_A,
    projectId,
    kind: "weekly_summary",
    dedupeKey: key,
    recipients: ["client@x.id"],
    data: {
      kind: "weekly_summary",
      projectName: "Website",
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
      summary: {
        tasks_done: 0,
        files_added: 0,
        milestones: [],
        progress: 10,
        progress_delta: null,
        forecast: null,
        empty: true,
      },
      openInvoices: [],
      href: "https://app.test/p",
      unsubscribeHref: "https://app.test/email/berhenti?t=tok",
      oneClickHref: "https://app.test/email/unsubscribe?t=tok",
      fromName: "PT Acme",
      replyTo: null,
    },
  };
}

function setup(opts: {
  send?: (e: OutgoingEmail) => Promise<{ id: string }>;
  relevance?: Relevance;
  dailyBudget?: number;
  enabled?: boolean;
  now?: Date;
  pdf?: { filename: string; pdf: Buffer } | null;
}) {
  const sent: OutgoingEmail[] = [];
  const invoicePdf = vi.fn(async () =>
    opts.pdf === undefined ? { filename: "INV-1.pdf", pdf: Buffer.from("%PDF") } : opts.pdf
  );
  const log = { info: vi.fn(), error: vi.fn() };
  const repo = createEmailRepository(db);
  const dispatcher = createEmailDispatcher({
    enabled: opts.enabled ?? true,
    repo,
    transport: {
      send:
        opts.send ??
        (async (e) => {
          sent.push(e);
          return { id: `re_${sent.length}` };
        }),
    },
    relevance: opts.relevance ?? (async () => ({ send: true })),
    invoicePdf,
    from: "notifikasi@mngroup.id",
    dailyBudget: opts.dailyBudget ?? 90,
    now: () => opts.now ?? NOW,
    log,
  });
  return { repo, dispatcher, sent, invoicePdf, log };
}

const rows = () => db.select().from(emailOutbox).orderBy(emailOutbox.dedupeKey);

describe("email repository", () => {
  it("enqueue twice with the same dedupe key inserts once", async () => {
    const repo = createEmailRepository(db);
    expect(await repo.enqueue([approval("a")])).toHaveLength(1);
    expect(await repo.enqueue([approval("a")])).toEqual([]);
    expect(await rows()).toHaveLength(1);
  });

  it("enqueue drops rows without recipients", async () => {
    const repo = createEmailRepository(db);
    expect(await repo.enqueue([approval("a", { recipients: [] })])).toEqual([]);
    expect(await rows()).toHaveLength(0);
  });
});

describe("email dispatcher", () => {
  it("sends in priority order: invoice before approval before weekly", async () => {
    const { repo, dispatcher, sent } = setup({});
    await repo.enqueue([weekly("w"), approval("a"), invoice("i")]);
    expect(await dispatcher.flush()).toMatchObject({ sent: 3 });
    expect(sent.map((e) => e.subject)).toEqual([
      "Invoice INV/1 — Website",
      "Perlu persetujuan: Desain — Website",
      "Update mingguan Website — 30 November – 6 Desember 2026",
    ]);
    expect((await rows()).every((r) => r.status === "sent" && r.providerId)).toBe(true);
  });

  it("only sends the ids it is given", async () => {
    const { repo, dispatcher, sent } = setup({});
    const [id] = await repo.enqueue([approval("a")]);
    await repo.enqueue([approval("b")]);
    await dispatcher.flush({ ids: [id as string] });
    expect(sent).toHaveLength(1);
  });

  it("attaches the invoice PDF and uses the outbox id as idempotency key", async () => {
    const { repo, dispatcher, sent, invoicePdf } = setup({});
    const [id] = await repo.enqueue([invoice("i")]);
    await dispatcher.flush();
    expect(invoicePdf).toHaveBeenCalledWith(ORG_A, "i1");
    expect(sent[0]?.attachments).toEqual([{ filename: "INV-1.pdf", content: Buffer.from("%PDF") }]);
    expect(sent[0]?.idempotencyKey).toBe(id);
  });

  it("skips an invoice row when its PDF cannot be rendered (draft or void)", async () => {
    const { repo, dispatcher, sent } = setup({ pdf: null });
    await repo.enqueue([invoice("i")]);
    expect(await dispatcher.flush()).toMatchObject({ skipped: 1, sent: 0 });
    expect(sent).toHaveLength(0);
    expect((await rows())[0]).toMatchObject({ status: "skipped", lastError: "no_pdf" });
  });

  it("stops at the daily budget and defers the rest without counting an attempt", async () => {
    const { repo, dispatcher, sent } = setup({ dailyBudget: 2 });
    await repo.enqueue([approval("a"), approval("b"), approval("c")]);
    expect(await dispatcher.flush()).toMatchObject({ sent: 2, deferred: 1 });
    expect(sent).toHaveLength(2);
    const pending = (await rows()).filter((r) => r.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]?.attempts).toBe(0);
    // Same Jakarta day: still over budget.
    expect(await dispatcher.flush()).toMatchObject({ sent: 0, deferred: 1 });
  });

  it("a 429 defers without an attempt; other errors count; the 5th failure marks failed", async () => {
    let error = new EmailSendError("rate_limit_exceeded: slow", true);
    const { repo, dispatcher, log } = setup({
      send: async () => {
        throw error;
      },
    });
    const [id] = await repo.enqueue([approval("a")]);
    expect(await dispatcher.flush()).toMatchObject({ deferred: 1 });
    expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 0 });

    error = new EmailSendError("invalid_from_address: bad", false);
    for (let i = 1; i <= 4; i++) {
      await dispatcher.flush();
      expect((await rows())[0]).toMatchObject({ status: "pending", attempts: i });
    }
    expect(await dispatcher.flush()).toMatchObject({ failed: 1 });
    expect((await rows())[0]).toMatchObject({
      status: "failed",
      attempts: 5,
      lastError: "invalid_from_address: bad",
    });
    expect(log.error).toHaveBeenCalledWith({ outboxId: id }, "email failed");
  });

  it("skips rows past their max age and rows no longer relevant, without rendering a PDF", async () => {
    const { repo, dispatcher, sent, invoicePdf } = setup({
      relevance: async (row) => ({ send: row.dedupeKey !== "i" }),
    });
    await repo.enqueue([invoice("i"), approval("old")]);
    await db
      .update(emailOutbox)
      .set({ createdAt: new Date(NOW.getTime() - 4 * 86_400_000) })
      .where(eq(emailOutbox.dedupeKey, "old"));
    expect(await dispatcher.flush()).toMatchObject({ skipped: 2, sent: 0 });
    expect(sent).toHaveLength(0);
    expect(invoicePdf).not.toHaveBeenCalled();
    expect((await rows()).map((r) => [r.dedupeKey, r.status, r.lastError])).toEqual([
      ["i", "skipped", "irrelevant"],
      ["old", "skipped", "stale"],
    ]);
  });

  it("relevance can patch the data before rendering (live outstanding)", async () => {
    const { repo, dispatcher, sent } = setup({
      relevance: async () => ({ send: true, data: { outstanding: 40 } }),
    });
    await repo.enqueue([invoice("i")]);
    await dispatcher.flush();
    expect(sent[0]?.html).toContain("Sisa tagihan");
  });

  it("weekly summary carries List-Unsubscribe headers; action emails do not", async () => {
    const { repo, dispatcher, sent } = setup({});
    await repo.enqueue([weekly("w"), approval("a")]);
    await dispatcher.flush();
    const byKind = Object.fromEntries(sent.map((e) => [e.subject.split(" ")[0], e.headers]));
    expect(byKind.Update).toEqual({
      // RFC 8058: mail clients POST here, so it must be the endpoint that acts on a POST.
      "List-Unsubscribe": "<https://app.test/email/unsubscribe?t=tok>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(byKind.Perlu).toBeUndefined();
  });

  it("From is '<fromName> via Project Tracker <from>' and Reply-To is data.replyTo", async () => {
    const { repo, dispatcher, sent } = setup({});
    await repo.enqueue([approval("a"), invoice("i")]);
    await dispatcher.flush();
    expect(sent.map((e) => [e.from, e.replyTo, e.to])).toEqual([
      ['"PT Acme via Project Tracker" <notifikasi@mngroup.id>', undefined, ["finance@x.id"]],
      ['"PT Acme via Project Tracker" <notifikasi@mngroup.id>', "pm@acme.id", ["client@x.id"]],
    ]);
  });

  it("disabled dispatcher sends nothing and leaves rows pending", async () => {
    const { repo, dispatcher, sent } = setup({ enabled: false });
    await repo.enqueue([approval("a")]);
    expect(await dispatcher.flush()).toEqual({ sent: 0, skipped: 0, deferred: 0, failed: 0 });
    expect(sent).toHaveLength(0);
    expect((await rows())[0]?.status).toBe("pending");
  });

  it("stops when the deadline has passed", async () => {
    const { repo, dispatcher, sent } = setup({});
    await repo.enqueue([approval("a")]);
    expect(await dispatcher.flush({ deadlineMs: 0 })).toMatchObject({ sent: 0 });
    expect(sent).toHaveLength(0);
  });
});
