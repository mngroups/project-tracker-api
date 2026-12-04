import { createTestDb } from "../../../__tests__/db.js";
import type { Db } from "../../../db/client.js";
import { projects } from "../../../db/schema/index.js";
import {
  createProjectsRepository,
  escapeLike,
  formatProjectCode,
  insertProjectTree,
  projectCodeYear,
} from "../repository.js";

const ORG_A = "00000000-0000-4000-8000-00000000000a";
const ORG_B = "00000000-0000-4000-8000-00000000000b";

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDb());
});
afterEach(() => close());

const org = (orgId: string) => ({ orgId, userId: "u", scope: "org" as const });

const seed = (orgId: string, code: string, name = code, extra: object = {}) =>
  db
    .insert(projects)
    .values({ orgId, code, name, createdBy: "u", ...extra })
    .returning()
    .then((r) => r[0] as typeof projects.$inferSelect);

describe("projects repository", () => {
  it("findProject is org-scoped and skips archived rows", async () => {
    const repo = createProjectsRepository(db);
    const p = await seed(ORG_A, "A-1");
    const archived = await seed(ORG_A, "A-2", "x", { archivedAt: new Date() });
    expect((await repo.findProject(org(ORG_A), p.id))?.code).toBe("A-1");
    expect(await repo.findProject(org(ORG_B), p.id)).toBeNull();
    expect(await repo.findProject(org(ORG_A), archived.id)).toBeNull();
  });

  it("searches name or code, treating LIKE wildcards literally", async () => {
    const repo = createProjectsRepository(db);
    await seed(ORG_A, "PRJ-1", "Diskon 50%");
    await seed(ORG_A, "PRJ-2", "Diskon 500");
    const find = async (search: string) =>
      (await repo.list(org(ORG_A), { offset: 0, limit: 10, search })).rows.map((r) => r.code);
    expect(await find("50%")).toEqual(["PRJ-1"]);
    expect(await find("prj-2")).toEqual(["PRJ-2"]);
  });

  it("touch bumps updated_at", async () => {
    const repo = createProjectsRepository(db);
    const p = await seed(ORG_A, "A-1", "x", { updatedAt: new Date(2020, 0, 1) });
    await repo.touch(ORG_A, p.id);
    expect((await repo.findProject(org(ORG_A), p.id))?.updatedAt.getFullYear()).toBeGreaterThan(
      2020
    );
  });
});

describe("escapeLike", () => {
  it("escapes LIKE wildcards and the escape character", () => {
    expect(escapeLike("50%_a\\b")).toBe("50\\%\\_a\\\\b");
  });
});

describe("project codes", () => {
  const values = (orgId: string) => ({ orgId, name: "x", createdBy: "u" });
  const now = new Date("2026-12-31T18:00:00Z"); // already 2027 in Jakarta

  it("numbers per org and per Jakarta year, skipping codes in other shapes", async () => {
    expect(projectCodeYear(now)).toBe("2027");
    expect(formatProjectCode("2027", 1234)).toBe("PRJ-2027-1234");
    await seed(ORG_A, "PRJ-2027-041");
    await seed(ORG_A, "PRJ-2026-900");
    await seed(ORG_A, "PRJ-2027-ABC");
    await seed(ORG_A, "LAMA-1");
    expect((await insertProjectTree(db, values(ORG_A), [], now)).code).toBe("PRJ-2027-042");
    expect((await insertProjectTree(db, values(ORG_B), [], now)).code).toBe("PRJ-2027-001");
  });

  /** `db` whose first `failures` savepoints throw `error` before running. */
  function flaky(failures: number, error: unknown): Db {
    let left = failures;
    return new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "transaction") return Reflect.get(target, prop, receiver);
        return (fn: Parameters<Db["transaction"]>[0]) => {
          if (left-- > 0) return Promise.reject(error);
          return target.transaction(fn);
        };
      },
    });
  }
  const taken = { code: "23505" };

  it("retries a code taken by a concurrent create", async () => {
    const row = await insertProjectTree(flaky(2, taken), values(ORG_A), [], now);
    expect(row.code).toBe("PRJ-2027-001");
  });

  it("gives up after five clashes and rethrows anything else at once", async () => {
    await expect(insertProjectTree(flaky(5, taken), values(ORG_A), [], now)).rejects.toBe(taken);
    const boom = new Error("boom");
    await expect(insertProjectTree(flaky(1, boom), values(ORG_A), [], now)).rejects.toBe(boom);
    expect(await db.select().from(projects)).toHaveLength(0);
  });
});
