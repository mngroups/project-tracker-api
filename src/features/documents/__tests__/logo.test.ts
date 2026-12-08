import sharp from "sharp";
import { fetchLogo, loadBackground } from "../logo.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const image = (format: "png" | "webp") =>
  sharp({ create: { width: 4, height: 2, channels: 4, background: "#09f" } })
    [format]()
    .toBuffer();
const respond = (body: Buffer, type: string, status = 200) =>
  vi.fn(
    async () => new Response(new Uint8Array(body), { status, headers: { "content-type": type } })
  );

describe("fetchLogo", () => {
  it("asks the auth service for the org's logo by slug", async () => {
    const png = await image("png");
    const f = respond(png, "image/png");
    expect(await fetchLogo("https://auth.example/oidc", "monexa", f)).toEqual(png);
    expect(f).toHaveBeenCalledWith(
      "https://auth.example/branding/orgs/monexa/logo",
      expect.anything()
    );
  });

  it("converts a WebP logo to PNG", async () => {
    const out = await fetchLogo(
      "https://auth.example",
      "m",
      respond(await image("webp"), "image/webp")
    );
    expect(out?.subarray(0, 4)).toEqual(PNG_SIGNATURE);
  });

  it("gives null for a missing logo, a failing service or no slug", async () => {
    expect(
      await fetchLogo("https://auth.example", "m", respond(Buffer.from("no"), "text/plain", 404))
    ).toBeNull();
    const boom = vi.fn(async () => {
      throw new Error("down");
    });
    expect(await fetchLogo("https://auth.example", "m", boom)).toBeNull();
    const unused = vi.fn();
    expect(await fetchLogo("https://auth.example", null, unused)).toBeNull();
    expect(unused).not.toHaveBeenCalled();
  });
});

describe("loadBackground", () => {
  it("downloads through a presigned URL and gives null on failure", async () => {
    const png = await image("png");
    const presigner = {
      presignDownload: vi.fn(async () => ({ url: "https://s3/x", expires_in: 60 })),
    };
    expect(
      await loadBackground(presigner, "letterheads/a.jpg", respond(png, "image/jpeg"))
    ).toEqual(png);
    expect(
      await loadBackground(presigner, "k", respond(Buffer.from(""), "text/plain", 404))
    ).toBeNull();
  });
});
