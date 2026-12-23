import { FULL_ANSWERS } from "../../__tests__/fixtures.js";
import { buildDraftSchema, buildSubmitSchema, sanitizeAnswers } from "../answers.js";
import { DISCOVERY_V1 } from "../discovery-v1.js";
import { CURRENT_FORM_VERSION, formFor, promote, suggestedTemplate } from "../index.js";
import { allQuestions, isVisible, OTHER_VALUE } from "../spec.js";

const submit = buildSubmitSchema(DISCOVERY_V1);
const draft = buildDraftSchema(DISCOVERY_V1);
const issuesOf = (a: object) => {
  const r = submit.safeParse(a);
  return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
};

describe("the Discovery spec", () => {
  const qs = allQuestions(DISCOVERY_V1);

  it("has six steps and unique question ids", () => {
    expect(DISCOVERY_V1.steps.map((s) => s.title)).toEqual([
      "Informasi dasar",
      "Bisnis & tujuan",
      "Target audience",
      "Kebutuhan & arah brand",
      "Aset & konten",
      "Timeline, budget & referensi",
    ]);
    expect(new Set(qs.map((q) => q.id)).size).toBe(qs.length);
  });

  it("is internally consistent", () => {
    for (const q of qs) {
      if (["single", "multi", "checklist_assets", "priority_per_choice"].includes(q.type)) {
        expect(q.options?.length, q.id).toBeGreaterThan(0);
      }
      if (q.showIf) {
        const src = qs.find((x) => x.id === q.showIf?.question);
        expect(src, q.id).toBeTruthy();
        const values = new Set(src?.options?.map((o) => o.value));
        for (const v of q.showIf.values) expect(values.has(v), `${q.id}:${v}`).toBe(true);
      }
      if (q.type === "priority_per_choice") {
        expect(qs.find((x) => x.id === q.priorityOf)?.type).toBe("multi");
      }
    }
  });

  it("keeps every section of the original questionnaire", () => {
    const ids = qs.map((q) => q.id);
    for (const id of [
      "business_name",
      "about_business",
      "vision",
      "main_goals",
      "main_problem",
      "audience_traits",
      "services",
      "brand_personality",
      "desired_experience",
      "assets",
      "target_launch",
      "budget",
      "references",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it("resolves the form by version, falling back to the current one", () => {
    expect(formFor("discovery-v1")).toBe(DISCOVERY_V1);
    expect(formFor("retired")).toBe(formFor(CURRENT_FORM_VERSION));
  });
});

describe("validation", () => {
  it("accepts a complete set of answers", () => {
    expect(issuesOf(FULL_ANSWERS)).toEqual([]);
  });

  it("requires every visible required question", () => {
    expect(issuesOf({})).toEqual(
      expect.arrayContaining(["business_name", "email", "services", "budget", "target_launch"])
    );
    // Required questions of hidden conditionals are not required.
    expect(issuesOf({})).not.toContain("web_platform");
    expect(issuesOf({})).not.toContain("interior_condition");
    expect(issuesOf({})).not.toContain("branding_type");
  });

  it("shows a conditional question only when its service is chosen", () => {
    const qs = allQuestions(DISCOVERY_V1);
    const platform = qs.find((q) => q.id === "web_platform");
    const interior = qs.find((q) => q.id === "interior_condition");
    if (!platform || !interior) throw new Error("spec changed");
    expect(isVisible(platform, { services: ["mobile_app"] })).toBe(true);
    expect(isVisible(platform, { services: ["interior"] })).toBe(false);
    expect(isVisible(platform, {})).toBe(false);
    expect(isVisible(interior, { services: ["website", "interior"] })).toBe(true);
    expect(isVisible(platform, { services: "website" })).toBe(true);
    const { web_platform: _p, ...rest } = FULL_ANSWERS;
    expect(issuesOf(rest)).toEqual(["web_platform"]);
    expect(
      issuesOf({ ...rest, services: ["interior"], service_priority: { interior: "wajib" } })
    ).toEqual(["interior_condition"]);
  });

  it("checks option membership, and Lainnya needs its text", () => {
    expect(issuesOf({ ...FULL_ANSWERS, meeting_media: "telepati" })).toEqual(["meeting_media"]);
    expect(issuesOf({ ...FULL_ANSWERS, meeting_media: OTHER_VALUE })).toEqual(["meeting_media"]);
    expect(issuesOf({ ...FULL_ANSWERS, main_goals: ["penjualan", "gratis"] })).toEqual([
      "main_goals",
    ]);
    expect(issuesOf({ ...FULL_ANSWERS, main_goals: [OTHER_VALUE] })).toEqual(["main_goals_other"]);
    expect(
      issuesOf({ ...FULL_ANSWERS, main_goals: [OTHER_VALUE], main_goals_other: "Ekspansi" })
    ).toEqual([]);
    expect(issuesOf({ ...FULL_ANSWERS, how_found: OTHER_VALUE, how_found_other: "Teman" })).toEqual(
      []
    );
    expect(issuesOf({ ...FULL_ANSWERS, how_found: "radio" })).toEqual(["how_found"]);
  });

  it("needs a priority for each chosen service", () => {
    expect(issuesOf({ ...FULL_ANSWERS, service_priority: {} })).toEqual(["service_priority"]);
    expect(issuesOf({ ...FULL_ANSWERS, service_priority: { website: "x" } })).toEqual([
      "service_priority",
    ]);
    expect(
      issuesOf({
        ...FULL_ANSWERS,
        services: ["website", "interior"],
        interior_condition: "baru",
        service_priority: { website: "wajib" },
      })
    ).toEqual(["service_priority"]);
  });

  it("checks the launch date, assets links, email and phone", () => {
    expect(issuesOf({ ...FULL_ANSWERS, target_launch: { flexible: true } })).toEqual([]);
    expect(issuesOf({ ...FULL_ANSWERS, target_launch: { flexible: false } })).toEqual([
      "target_launch",
    ]);
    expect(
      issuesOf({ ...FULL_ANSWERS, target_launch: { flexible: false, date: "2027-02-30" } })
    ).toEqual(["target_launch"]);
    expect(
      issuesOf({ ...FULL_ANSWERS, assets: { logo: { link: "" }, copy: { link: "http://x.id/a" } } })
    ).toEqual([]);
    expect(issuesOf({ ...FULL_ANSWERS, assets: { logo: { link: "ftp://x" } } })).toEqual([
      "assets.logo.link",
    ]);
    expect(issuesOf({ ...FULL_ANSWERS, assets: { rahasia: { link: "" } } })).toEqual(["assets"]);
    expect(issuesOf({ ...FULL_ANSWERS, email: "a@b" })).toEqual(["email"]);
    expect(issuesOf({ ...FULL_ANSWERS, whatsapp: "ab" })).toEqual(["whatsapp"]);
  });

  it("enforces length limits and trims, drops unknown keys and lowercases emails", () => {
    expect(draft.safeParse({ business_name: "x".repeat(151) }).success).toBe(false);
    expect(draft.safeParse({ vision: "x".repeat(2001) }).success).toBe(false);
    expect(draft.safeParse({ main_goals_other: "x".repeat(201) }).success).toBe(false);
    expect(draft.safeParse({ services: Array(21).fill("a") }).success).toBe(false);
    expect(draft.safeParse({ services: "website" }).success).toBe(false);
    expect(draft.safeParse({ target_launch: { flexible: "ya" } }).success).toBe(false);
    const ok = draft.parse({
      business_name: "  PT A  ",
      email: " A@B.ID ",
      hack: 1,
      assets: { logo: {} },
    });
    expect(ok).toEqual({ business_name: "PT A", email: "a@b.id", assets: { logo: { link: "" } } });
  });
});

describe("sanitizeAnswers and promote", () => {
  it("drops answers of hidden questions and stale priorities", () => {
    const out = sanitizeAnswers(DISCOVERY_V1, {
      ...FULL_ANSWERS,
      interior_city: "Bandung",
      service_priority: { website: "wajib", interior: "wajib" },
      main_goals_other: "tidak dipakai",
    });
    expect(out).not.toHaveProperty("interior_city");
    expect(out).not.toHaveProperty("main_goals_other");
    expect(out.service_priority).toEqual({ website: "wajib" });
  });

  it("promotes the list columns", () => {
    expect(promote(FULL_ANSWERS)).toEqual({
      companyName: "PT Maju",
      contactName: "Pak Budi",
      contactEmail: "budi@maju.id",
      contactPhone: "08123456789",
      projectTitle: "Website – PT Maju",
      services: ["website"],
    });
    expect(promote({})).toMatchObject({ projectTitle: "", services: [] });
    expect(promote({ services: ["x"], business_name: "A" }).projectTitle).toBe("x – A");
    expect(promote({ business_name: "x".repeat(400) }).projectTitle).toHaveLength(150);
  });

  it("maps services to templates, first mapped one wins", () => {
    expect(suggestedTemplate(["website"])).toBe("website");
    expect(suggestedTemplate(["lainnya", "mobile_app", "website"])).toBe("pengembangan-aplikasi");
    expect(suggestedTemplate(["branding"])).toBe("branding");
    expect(suggestedTemplate(["interior"])).toBe("interior");
    expect(suggestedTemplate(["lainnya"])).toBeNull();
    expect(suggestedTemplate([])).toBeNull();
  });

  it("prefers the setup template of the chosen e-commerce platform", () => {
    expect(suggestedTemplate(["website"], "omza")).toBe("omza-mulai");
    expect(suggestedTemplate(["website"], "shopify")).toBe("shopify-mulai");
    expect(suggestedTemplate(["website"], "belum_tahu")).toBe("website");
    expect(suggestedTemplate(["branding"], undefined)).toBe("branding");
    expect(suggestedTemplate([], 42)).toBeNull();
  });
});
