import { createTestDb } from "../../../__tests__/db.js";
import type { Caller } from "../../../auth-context.js";
import { createLeadLinker } from "../link.js";

const caller = {
  orgId: "00000000-0000-4000-8000-000000000001",
  userId: "pm-1",
  userName: "Rina",
} as Caller;

describe("createLeadLinker.link", () => {
  it("never throws once the project exists: a failure is logged with ids only", async () => {
    const test = await createTestDb();
    const error = vi.fn();
    const linker = createLeadLinker(test.db, { error });
    const leadId = "00000000-0000-4000-8000-0000000000aa";
    const projectId = "00000000-0000-4000-8000-0000000000bb";

    await expect(linker.link(caller, leadId, projectId)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      { orgId: caller.orgId, leadId, projectId, err: expect.anything() },
      "lead link failed"
    );
    await test.close();
  });
});
