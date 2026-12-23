import { type BackfillIntake, groupIntakes, planLead } from "../backfill.js";

let n = 0;
const intake = (over: Partial<BackfillIntake> = {}): BackfillIntake => ({
  id: `i${++n}`,
  orgId: "o1",
  status: "submitted",
  formVersion: "discovery-v2",
  contactName: "Budi",
  companyName: "PT Maju",
  contactEmail: "",
  contactPhone: "",
  services: [],
  projectId: null,
  platform: null,
  createdAt: new Date(2026, 0, n),
  ...over,
});

describe("groupIntakes", () => {
  it("chains A-B by email and B-C by phone into one group", () => {
    const a = intake({ contactEmail: "A@x.id" });
    const b = intake({ contactEmail: "a@x.id", contactPhone: "+62 812-345" });
    const c = intake({ contactPhone: "0812345" });
    const d = intake({ contactEmail: "other@x.id", contactPhone: "0899" });
    const groups = groupIntakes([a, b, c, d]).map((g) => g.map((i) => i.id).sort());
    expect(groups).toHaveLength(2);
    expect(groups).toContainEqual([a.id, b.id, c.id].sort());
    expect(groups).toContainEqual([d.id]);
  });

  it("never joins intakes without contact details, nor across orgs", () => {
    const groups = groupIntakes([
      intake(),
      intake(),
      intake({ contactEmail: "a@x.id" }),
      intake({ contactEmail: "a@x.id", orgId: "o2" }),
    ]);
    expect(groups).toHaveLength(4);
  });
});

describe("planLead", () => {
  it("is discovery_done without an approved intake, from the newest intake", () => {
    const old = intake({ contactName: "Lama", contactEmail: "a@x.id" });
    const fresh = intake({ contactName: "Baru", contactEmail: "a@x.id", status: "rejected" });
    expect(planLead([old, fresh])).toMatchObject({
      name: "Baru",
      email: "a@x.id",
      stage: "discovery_done",
      projectId: null,
      source: "lainnya",
    });
  });

  it("is won with the project of the newest approved intake", () => {
    const a1 = intake({ status: "approved", projectId: "p1" });
    const a2 = intake({ status: "approved", projectId: "p2" });
    const r = intake({ status: "rejected" });
    expect(planLead([a1, a2, r])).toMatchObject({ stage: "won", projectId: "p2" });
  });

  it("is website when any intake is a website lead, and takes a platform", () => {
    const w = intake({ formVersion: "website-lead-v1", platform: "shopify" });
    const d = intake();
    expect(planLead([d, w])).toMatchObject({ source: "website", platform: "shopify" });
  });

  it("falls back to the company name, then a placeholder", () => {
    expect(planLead([intake({ contactName: "" })]).name).toBe("PT Maju");
    expect(planLead([intake({ contactName: "", companyName: "" })]).name).toBe("Tanpa nama");
  });
});
