const UNITS = [
  "",
  "satu",
  "dua",
  "tiga",
  "empat",
  "lima",
  "enam",
  "tujuh",
  "delapan",
  "sembilan",
  "sepuluh",
  "sebelas",
];
const SCALES: [number, string][] = [
  [1e12, "triliun"],
  [1e9, "miliar"],
  [1e6, "juta"],
];

/** Words for 0 < n < 1000. */
function hundreds(n: number): string[] {
  if (n < 12) return [UNITS[n] as string];
  if (n < 20) return [UNITS[n - 10] as string, "belas"];
  if (n < 100) {
    const rest = n % 10;
    return [UNITS[Math.floor(n / 10)] as string, "puluh", ...(rest ? hundreds(rest) : [])];
  }
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h === 1 ? "seratus" : `${UNITS[h]} ratus`, ...(rest ? hundreds(rest) : [])];
}

function words(n: number): string[] {
  for (const [size, name] of SCALES) {
    if (n >= size) {
      const rest = n % size;
      return [...words(Math.floor(n / size)), name, ...(rest ? words(rest) : [])];
    }
  }
  if (n >= 1000) {
    const k = Math.floor(n / 1000);
    const rest = n % 1000;
    return [...(k === 1 ? ["seribu"] : [...hundreds(k), "ribu"]), ...(rest ? hundreds(rest) : [])];
  }
  return hundreds(n);
}

/** Amount in Indonesian words, e.g. `1150011` → "Satu juta seratus lima puluh ribu sebelas rupiah". */
export function terbilang(n: number): string {
  const amount = Math.trunc(Math.abs(n));
  const text = amount === 0 ? "nol" : words(amount).join(" ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} rupiah`;
}
