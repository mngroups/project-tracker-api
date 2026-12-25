import { decryptToken, deriveKey, encryptToken } from "../../integrations/google/crypto.js";

/** Seals an org's Midtrans keys under their own key, derived from PAYMENT_CREDENTIALS_KEY. */
const keyFor = (base: Buffer) => deriveKey(base, "midtrans-credentials");

export function sealCredential(plain: string, base: Buffer): string {
  return encryptToken(plain, keyFor(base));
}

/** Throws when the sealed value was tampered with or the key is wrong. */
export function openCredential(sealed: string, base: Buffer): string {
  return decryptToken(sealed, keyFor(base));
}
