import { buildSubmitSchema } from "../answers.js";
import { promote } from "../index.js";
import { WEBSITE_LEAD_V1 } from "../website-lead-v1.js";

const submit = buildSubmitSchema(WEBSITE_LEAD_V1);

const ECOMMERCE = {
  contact_name: "Ana",
  whatsapp: "6281234567890",
  business_name: "Kopi Ana",
  services: ["website"],
  product_type: "fnb",
  source: "ecommerce",
  locale: "id",
  environment: "production",
};
const KONTAK = {
  contact_name: "Ana",
  email: "ana@kopi.id",
  project_type: "company_profile",
  message: "Mohon penawaran",
  services: ["website"],
};

describe("the website lead spec", () => {
  it("accepts an ecommerce lead", () => {
    expect(submit.safeParse(ECOMMERCE).success).toBe(true);
  });

  it("accepts a kontak lead with only the basics", () => {
    expect(submit.safeParse(KONTAK).success).toBe(true);
  });

  it("rejects a missing contact_name", () => {
    const { contact_name: _, ...rest } = KONTAK;
    expect(submit.safeParse(rest).success).toBe(false);
  });

  it("rejects missing services", () => {
    const { services: _, ...rest } = KONTAK;
    expect(submit.safeParse(rest).success).toBe(false);
  });

  it("rejects a product_type that is not an option", () => {
    expect(submit.safeParse({ ...ECOMMERCE, product_type: "weapons" }).success).toBe(false);
  });

  it("is one step named lead", () => {
    expect(WEBSITE_LEAD_V1.id).toBe("website-lead-v1");
    expect(WEBSITE_LEAD_V1.steps.map((s) => s.id)).toEqual(["lead"]);
  });
});

describe("promoting a website lead", () => {
  it("titles a company-less lead after the contact, never empty", () => {
    const p = promote(submit.parse(KONTAK));
    expect(p.projectTitle).toBe("Website – Ana");
  });

  it("keeps company and phone for the ecommerce lead", () => {
    const p = promote(submit.parse(ECOMMERCE));
    expect(p.companyName).toBe("Kopi Ana");
    expect(p.contactPhone).toBe("6281234567890");
    expect(p.projectTitle).toBe("Website – Kopi Ana");
  });

  it("falls back to the contact name when there are no services either", () => {
    expect(promote({ contact_name: "Ana" }).projectTitle).toBe("Ana");
  });
});
