/** Money math. Every amount is whole rupiah. */

export type Totals = { subtotal: number; dpp: number; ppn: number; total: number };

/** PPN 12% on DPP nilai lain (11/12 of the price), both rounded down: effectively 11%. */
export function computeTotals(subtotal: number, ppnEnabled: boolean): Totals {
  if (!ppnEnabled) return { subtotal, dpp: 0, ppn: 0, total: subtotal };
  const dpp = Math.floor((subtotal * 11) / 12);
  const ppn = Math.floor((dpp * 12) / 100);
  return { subtotal, dpp, ppn, total: subtotal + ppn };
}

/** Withheld PPh 23 counts towards the total: the client pays it to the tax office. */
export function paymentStatus(
  total: number,
  payments: readonly { amountReceived: number; pph23Withheld: number }[]
): "issued" | "partially_paid" | "paid" {
  const settled = payments.reduce((sum, p) => sum + p.amountReceived + p.pph23Withheld, 0);
  if (settled <= 0) return "issued";
  return settled >= total ? "paid" : "partially_paid";
}

/** Parts rounded down; the last part takes the remainder so they always sum to `total`. */
export function splitByPercent(total: number, percents: readonly number[]): number[] {
  const parts = percents.map((p) => Math.floor((total * p) / 100));
  const rest = total - parts.reduce((a, b) => a + b, 0);
  if (parts.length > 0) parts[parts.length - 1] = (parts.at(-1) ?? 0) + rest;
  return parts;
}
