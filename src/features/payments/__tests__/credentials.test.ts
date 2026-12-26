import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken } from "../../../integrations/google/crypto.js";
import { openCredential, sealCredential } from "../credentials.js";

const base = randomBytes(32);
const secret = "SB-Mid-server-super-secret";

describe("credentials", () => {
  it("sealCredential round-trips and the ciphertext does not contain the key", () => {
    const sealed = sealCredential(secret, base);
    expect(sealed).not.toContain(secret);
    expect(Buffer.from(sealed, "base64").toString("utf8")).not.toContain(secret);
    expect(openCredential(sealed, base)).toBe(secret);
  });

  it("openCredential throws with another base key", () => {
    expect(() => openCredential(sealCredential(secret, base), randomBytes(32))).toThrow();
  });

  it("seals with a derived key, not the base key itself", () => {
    expect(() => decryptToken(sealCredential(secret, base), base)).toThrow();
  });
});
