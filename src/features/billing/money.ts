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

/** PPh 23 is 2% of the subtotal (never of DPP), rounded down. */
export function pph23Expected(subtotal: number, enabled: boolean): number {
  if (!enabled) return 0;
  return Math.floor((subtotal * 2) / 100);
}

/** What the client still has to pay: the outstanding total less PPh 23 they will withhold. */
export function amountDue(
  inv: { total: number; subtotal: number; pph23Enabled: boolean },
  payments: readonly { amountReceived: number; pph23Withheld: number }[]
): { outstanding: number; pph23Remaining: number; amountDue: number } {
  const received = payments.reduce((sum, p) => sum + p.amountReceived, 0);
  const withheld = payments.reduce((sum, p) => sum + p.pph23Withheld, 0);
  const outstanding = Math.max(0, inv.total - (received + withheld));
  const pph23Remaining = Math.max(0, pph23Expected(inv.subtotal, inv.pph23Enabled) - withheld);
  return { outstanding, pph23Remaining, amountDue: Math.max(0, outstanding - pph23Remaining) };
}
