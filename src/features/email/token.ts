import { createHmac, timingSafeEqual } from "node:crypto";

/** Unsubscribe link token: `base64url(orgId \n email) . base64url(HMAC-SHA256)`. Never expires. */
export function signPreferenceToken(secret: string, orgId: string, email: string): string {
  const payload = Buffer.from(`${orgId}\n${email.trim().toLowerCase()}`).toString("base64url");
  return `${payload}.${mac(secret, payload).toString("base64url")}`;
}

export function verifyPreferenceToken(
  secret: string,
  token: string
): { orgId: string; email: string } | null {
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = mac(secret, payload);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [orgId, email] = Buffer.from(payload, "base64url").toString("utf8").split("\n");
  if (!orgId || !email) return null;
  return { orgId, email };
}

function mac(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}
