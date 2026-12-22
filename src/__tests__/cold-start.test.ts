import { describe, expect, it, vi } from "vitest";

// Every Vercel cold start pays for what the app imports at boot. The PDF renderer
// (React, fontkit) and sharp cost about a second there and serve invoice PDFs only,
// so they load on first use instead. These mocks fail the import if anything at
// boot pulls them in.
vi.mock("@react-pdf/renderer", () => {
  throw new Error("@react-pdf/renderer loaded at boot");
});
vi.mock("sharp", () => {
  throw new Error("sharp loaded at boot");
});

describe("cold start", () => {
  it("builds the app without loading the PDF renderer or sharp", async () => {
    await expect(import("../app.js")).resolves.toHaveProperty("buildApp");
  });
});
