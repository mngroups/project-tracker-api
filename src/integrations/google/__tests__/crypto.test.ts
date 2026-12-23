import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken, signState, verifyState } from "../crypto.js";

const key = randomBytes(32);
const payload = { orgId: "org-1", userId: "user-1", exp: 2_000 };

describe("encryptToken / decryptToken", () => {
  it("round-trips and uses a fresh iv each time", () => {
    const a = encryptToken("refresh-token", key);
    const b = encryptToken("refresh-token", key);
    expect(a).not.toBe(b);
    expect(decryptToken(a, key)).toBe("refresh-token");
  });

  it("throws on a tampered ciphertext", () => {
    const raw = Buffer.from(encryptToken("refresh-token", key), "base64");
    raw[raw.length - 1] ^= 1;
    expect(() => decryptToken(raw.toString("base64"), key)).toThrow();
  });

  it("throws on a too-short sealed string", () => {
    expect(() => decryptToken(Buffer.alloc(10).toString("base64"), key)).toThrow(/too short/);
  });

  it("throws with the wrong key", () => {
    expect(() => decryptToken(encryptToken("x", key), randomBytes(32))).toThrow();
  });
});

describe("signState / verifyState", () => {
  it("returns the payload when valid", () => {
    expect(verifyState(signState(payload, key), key, 1_000)).toEqual({
      orgId: "org-1",
      userId: "user-1",
    });
  });

  it("returns null when the signature is altered", () => {
    const [body, sig] = signState(payload, key).split(".");
    const bytes = Buffer.from(sig as string, "base64url");
    bytes[0] ^= 1;
    expect(verifyState(`${body}.${bytes.toString("base64url")}`, key, 1_000)).toBeNull();
    expect(verifyState(signState(payload, key), randomBytes(32), 1_000)).toBeNull();
  });

  it("returns null when the body is altered", () => {
    const [, sig] = signState(payload, key).split(".");
    const forged = Buffer.from(JSON.stringify({ ...payload, orgId: "org-2" })).toString(
      "base64url"
    );
    expect(verifyState(`${forged}.${sig}`, key, 1_000)).toBeNull();
  });

  it("returns null for a non-canonical signature encoding", () => {
    const [body, sig] = signState(payload, key).split(".");
    expect(verifyState(`${body}.${sig}=`, key, 1_000)).toBeNull();
    expect(verifyState(`${body}.${sig}!`, key, 1_000)).toBeNull();
  });

  it("accepts exp === now and rejects exp < now", () => {
    expect(verifyState(signState(payload, key), key, 2_000)).not.toBeNull();
    expect(verifyState(signState(payload, key), key, 2_001)).toBeNull();
  });

  it("returns null when expired", () => {
    expect(verifyState(signState(payload, key), key, 2_001)).toBeNull();
  });

  it("returns null for malformed input", () => {
    expect(verifyState("nonsense", key, 1)).toBeNull();
    expect(verifyState("a.b.c", key, 1)).toBeNull();
  });
});
