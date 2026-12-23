import { describe, expect, it } from "vitest";
import {
  type PlaybookPlatform,
  playbookToTemplates,
  renderTemplatesFile,
} from "../to-templates.js";

const pkg = (over: Partial<PlaybookPlatform["playbooks"][number]> = {}) => ({
  slug: "tumbuh",
  name: "Omza Tumbuh",
  summary: "Toko yang sedang tumbuh.",
  phases: [{ title: "Persiapan", goal: "Bahan lengkap.", steps: [{ title: "Kumpulkan bahan" }] }],
  ...over,
});
const platform = (over: Partial<PlaybookPlatform> = {}): PlaybookPlatform => ({
  slug: "omza",
  name: "Omza",
  checkedOn: "2026-12-20",
  playbooks: [pkg()],
  ...over,
});

describe("playbookToTemplates", () => {
  it("maps a playbook package to a template", () => {
    expect(playbookToTemplates([platform()])).toEqual([
      {
        id: "omza-tumbuh",
        name: "Setup Omza Tumbuh",
        description: "Toko yang sedang tumbuh.",
        milestones: [
          {
            title: "Persiapan",
            description: "Bahan lengkap.",
            tasks: [{ title: "Kumpulkan bahan", internal: true }],
          },
        ],
      },
    ]);
  });

  it("throws when a package has no phases", () => {
    expect(() => playbookToTemplates([platform({ playbooks: [pkg({ phases: [] })] })])).toThrow(
      /omza-tumbuh.*no phases/
    );
  });

  it("throws on duplicate ids", () => {
    expect(() => playbookToTemplates([platform(), platform()])).toThrow(/duplicate.*omza-tumbuh/);
  });

  it("throws when a generated id is already taken by a hand-written template", () => {
    expect(() => playbookToTemplates([platform()], ["omza-tumbuh"])).toThrow(
      /duplicate.*omza-tumbuh/
    );
  });

  it("throws when a task title exceeds 200 chars", () => {
    const phases = [{ title: "P", goal: "G", steps: [{ title: "x".repeat(201) }] }];
    expect(() => playbookToTemplates([platform({ playbooks: [pkg({ phases })] })])).toThrow(/200/);
  });

  it("throws when a milestone title exceeds 150 chars", () => {
    const phases = [{ title: "x".repeat(151), goal: "G", steps: [{ title: "T" }] }];
    expect(() => playbookToTemplates([platform({ playbooks: [pkg({ phases })] })])).toThrow(/150/);
  });

  it("throws when a milestone description exceeds 2000 chars", () => {
    const phases = [{ title: "P", goal: "x".repeat(2001), steps: [{ title: "T" }] }];
    expect(() => playbookToTemplates([platform({ playbooks: [pkg({ phases })] })])).toThrow(/2000/);
  });

  it("throws when the template name exceeds 150 chars", () => {
    expect(() =>
      playbookToTemplates([platform({ playbooks: [pkg({ name: "x".repeat(150) })] })])
    ).toThrow(/150/);
  });
});

describe("renderTemplatesFile", () => {
  it("renders a module that exports PLAYBOOK_TEMPLATES with the checked-on dates", () => {
    const out = renderTemplatesFile(playbookToTemplates([platform()]), { Omza: "2026-12-20" });
    expect(out).toContain("export const PLAYBOOK_TEMPLATES = [");
    expect(out).toContain("as const satisfies readonly ProjectTemplate[]");
    expect(out).toContain("Omza: checked 2026-12-20");
    expect(out).toContain('"omza-tumbuh"');
    expect(out).toContain("pnpm sync:playbook");
  });
});
