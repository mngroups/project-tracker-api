/** `15000000` → `"Rp 15.000.000"`. */
export function formatRupiah(n: number): string {
  const digits = Math.trunc(Math.abs(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${n < 0 ? "-" : ""}Rp ${digits}`;
}
