import { signPreferenceToken, verifyPreferenceToken } from "../token.js";

const SECRET = "s".repeat(32);

describe("preference token", () => {
  it("round-trips", () => {
    const t = signPreferenceToken(SECRET, "org-1", "client@x.id");
    expect(verifyPreferenceToken(SECRET, t)).toEqual({ orgId: "org-1", email: "client@x.id" });
  });

  it("rejects a tampered payload or signature", () => {
    const t = signPreferenceToken(SECRET, "org-1", "client@x.id");
    const [payload, sig] = t.split(".") as [string, string];
    const other = Buffer.from("org-2\nclient@x.id").toString("base64url");
    expect(verifyPreferenceToken(SECRET, `${other}.${sig}`)).toBeNull();
    expect(verifyPreferenceToken(SECRET, `${payload}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(verifyPreferenceToken("o".repeat(32), t)).toBeNull();
    expect(verifyPreferenceToken(SECRET, "garbage")).toBeNull();
    expect(
      verifyPreferenceToken(SECRET, `${Buffer.from("no-newline").toString("base64url")}.x`)
    ).toBeNull();
  });

  it("is case-insensitive on email", () => {
    expect(signPreferenceToken(SECRET, "org-1", "Client@X.id")).toBe(
      signPreferenceToken(SECRET, "org-1", "client@x.id")
    );
    const t = signPreferenceToken(SECRET, "org-1", "Client@X.id");
    expect(verifyPreferenceToken(SECRET, t)?.email).toBe("client@x.id");
  });
});
