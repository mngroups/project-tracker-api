import { createTestDb } from "../../../__tests__/db.js";
import { CRON_TEST_SECRET, startTestIssuer, testEnv } from "../../../__tests__/helpers.js";
import { buildApp } from "../../../app.js";
import { progressSnapshots } from "../../../db/schema/index.js";

describe("cron endpoints", () => {
  it("reject a missing or wrong secret, accept the right one", async () => {
    const issuer = await startTestIssuer();
    const test = await createTestDb();
    const app = await buildApp({
      env: testEnv(issuer.issuer()),
      db: test.db,
      closeDb: test.close,
    });
    try {
      for (const url of ["/internal/cron/daily", "/internal/cron/weekly"]) {
        expect((await app.inject({ url })).statusCode).toBe(401);
        const wrong = { authorization: "Bearer nope" };
        expect((await app.inject({ url, headers: wrong })).statusCode).toBe(401);
        const ok = await app.inject({
          url,
          headers: { authorization: `Bearer ${CRON_TEST_SECRET}` },
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().data).toEqual({ processed: 0 });
      }
      expect(await test.db.select().from(progressSnapshots)).toHaveLength(0);
    } finally {
      await app.close();
      await issuer.app.close();
    }
  });
});
