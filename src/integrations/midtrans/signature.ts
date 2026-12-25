import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Midtrans signs a notification as sha512(order_id + status_code + gross_amount + key), where
 * the key is the account's Signature Key, not its Server Key. The strings are hashed exactly as
 * received ("10000.00" stays "10000.00").
 */
export function verifySignature(
  n: { order_id: string; status_code: string; gross_amount: string; signature_key: string },
  signatureKey: string
): boolean {
  const want = Buffer.from(
    createHash("sha512")
      .update(`${n.order_id}${n.status_code}${n.gross_amount}${signatureKey}`)
      .digest("hex")
  );
  const got = Buffer.from(n.signature_key);
  return want.length === got.length && timingSafeEqual(want, got);
}
