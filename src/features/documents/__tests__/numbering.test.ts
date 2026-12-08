import { createTestDb } from "../../../__tests__/db.js";
import { ORG_A, ORG_B } from "../../../__tests__/helpers.js";
import type { Db } from "../../../db/client.js";
import { nextNumber } from "../numbering.js";

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(() => close());

describe("nextNumber", () => {
  it("counts per org and year, printing the month of issue", async () => {
    expect(await nextNumber(db, ORG_A, "invoice", "INV", "2026-12-07")).toBe("INV/2026/12/0001");
    expect(await nextNumber(db, ORG_A, "invoice", "INV", "2026-12-31")).toBe("INV/2026/12/0002");
    expect(await nextNumber(db, ORG_A, "invoice", "INV", "2027-01-02")).toBe("INV/2027/01/0001");
    expect(await nextNumber(db, ORG_B, "invoice", "MNX", "2026-12-07")).toBe("MNX/2026/12/0001");
  });

  it("never hands out the same number twice when called concurrently", async () => {
    const numbers = await Promise.all(
      Array.from({ length: 5 }, () => nextNumber(db, ORG_A, "invoice", "INV", "2026-12-07"))
    );
    expect(new Set(numbers).size).toBe(5);
  });
});
