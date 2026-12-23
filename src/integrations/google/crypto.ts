import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM. Returns base64(iv12 | tag16 | ciphertext). */
export function encryptToken(plain: string, key: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** Throws when the sealed value was tampered with or the key is wrong. */
export function decryptToken(sealed: string, key: Buffer): string {
  const raw = Buffer.from(sealed, "base64");
  if (raw.length < IV_BYTES + TAG_BYTES) throw new Error("Sealed token is too short");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}

/** A separate 32-byte key for another purpose, so one secret never seals two kinds of data. */
export function deriveKey(base: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", base, Buffer.alloc(0), purpose, 32));
}

const mac = (body: string, key: Buffer) => createHmac("sha256", key).update(body).digest();

/** `base64url(json).base64url(hmacSha256)`; `exp` is in the same unit as `now` in verifyState. */
export function signState(
  payload: { orgId: string; userId: string; exp: number },
  key: Buffer
): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(body, key).toString("base64url")}`;
}

export function verifyState(
  state: string,
  key: Buffer,
  now: number
): { orgId: string; userId: string } | null {
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  const given = Buffer.from(sig, "base64url");
  const expected = mac(body, key);
  // Canonical only: a signature that decodes fine but re-encodes differently is rejected.
  if (given.toString("base64url") !== sig) return null;
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      orgId?: unknown;
      userId?: unknown;
      exp?: unknown;
    };
    if (
      typeof data.orgId !== "string" ||
      typeof data.userId !== "string" ||
      typeof data.exp !== "number" ||
      data.exp < now
    ) {
      return null;
    }
    return { orgId: data.orgId, userId: data.userId };
  } catch {
    return null;
  }
}
