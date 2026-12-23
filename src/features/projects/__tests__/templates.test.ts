import { describe, expect, it } from "vitest";
import { PLAYBOOK_TEMPLATES } from "../templates.generated.js";
import { PROJECT_TEMPLATE_IDS, PROJECT_TEMPLATES } from "../templates.js";

describe("project templates", () => {
  it("includes the 8 playbook templates after the hand-written ones", () => {
    const ids = PROJECT_TEMPLATES.map((t) => t.id);
    expect(ids.slice(5)).toEqual([
      "shopify-mulai",
      "shopify-brand",
      "shopify-custom",
      "shopify-rawat-toko",
      "omza-mulai",
      "omza-tumbuh",
      "omza-multi-channel",
      "omza-jual-putus",
    ]);
    expect(ids).toHaveLength(13);
    expect(PROJECT_TEMPLATE_IDS).toEqual(ids);
  });

  it("has unique template ids", () => {
    const ids = PROJECT_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("marks every playbook task internal", () => {
    for (const t of PLAYBOOK_TEMPLATES)
      for (const m of t.milestones) for (const k of m.tasks) expect(k.internal).toBe(true);
  });
});
