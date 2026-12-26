import { createHash, createHmac } from "node:crypto";

/**
 * The secret in a pay link. Derived, never stored: emails can include it again at any time, and
 * bumping the invoice's version revokes it.
 */
export function payTokenOf(invoiceId: string, version: number, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${invoiceId}:${version}`)
    .digest("base64url")
    .slice(0, 32);
}

/** What the database keeps, and what a lookup goes by. */
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export const payUrlOf = (appUrl: string, token: string) =>
  `${appUrl.replace(/\/+$/, "")}/bayar/${token}`;
