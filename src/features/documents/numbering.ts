import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { type DocType, documentCounters } from "../../db/schema/index.js";

/**
 * The next document number, e.g. `INV/2026/12/0001`: one sequence per org, type and year;
 * the month printed is the issue month. The upsert is atomic, so concurrent calls never collide.
 */
export async function nextNumber(
  db: Db,
  orgId: string,
  docType: DocType,
  prefix: string,
  issueDate: string
): Promise<string> {
  const [year, month] = issueDate.split("-") as [string, string];
  const [row] = await db
    .insert(documentCounters)
    .values({ orgId, docType, year: Number(year), last: 1 })
    .onConflictDoUpdate({
      target: [documentCounters.orgId, documentCounters.docType, documentCounters.year],
      set: { last: sql`${documentCounters.last} + 1` },
    })
    .returning({ last: documentCounters.last });
  return `${prefix}/${year}/${month}/${String(row?.last ?? 1).padStart(4, "0")}`;
}
