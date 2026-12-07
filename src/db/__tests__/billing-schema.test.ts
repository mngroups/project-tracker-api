import { createTestDb } from "../../__tests__/db.js";
import { ORG_A } from "../../__tests__/helpers.js";
import type { Db } from "../client.js";
import { invoices, paymentTerms, projects } from "../schema/index.js";

let db: Db;
let close: () => Promise<void>;
let projectId: string;
let termId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  const [p] = await db
    .insert(projects)
    .values({ orgId: ORG_A, code: "P", name: "P", createdBy: "u" })
    .returning();
  projectId = p!.id;
  const [t] = await db
    .insert(paymentTerms)
    .values({ orgId: ORG_A, projectId, position: 0, label: "DP", amount: 100, trigger: "manual" })
    .returning();
  termId = t!.id;
});
afterEach(() => close());

const invoice = (status: "draft" | "void") => ({
  orgId: ORG_A,
  projectId,
  termId,
  status,
  subtotal: 100,
  dpp: 0,
  ppn: 0,
  total: 100,
  ppnEnabled: false,
  createdBy: "u",
});

describe("billing schema", () => {
  it("allows only one non-void invoice per term", async () => {
    await db.insert(invoices).values(invoice("draft"));
    await expect(db.insert(invoices).values(invoice("draft"))).rejects.toThrow();
  });

  it("allows a new draft next to a voided invoice of the same term", async () => {
    await db.insert(invoices).values(invoice("void"));
    await expect(db.insert(invoices).values(invoice("draft"))).resolves.toBeDefined();
  });

  it("allows one retainer term per project and period", async () => {
    const term = {
      orgId: ORG_A,
      projectId,
      position: 1,
      label: "Retainer",
      amount: 100,
      trigger: "manual" as const,
      period: "2026-12",
    };
    await db.insert(paymentTerms).values(term);
    await expect(db.insert(paymentTerms).values(term)).rejects.toThrow();
  });
});
