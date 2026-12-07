import { formatRupiah } from "../rupiah.js";
import { terbilang } from "../terbilang.js";

describe("terbilang", () => {
  it.each([
    [0, "Nol rupiah"],
    [1, "Satu rupiah"],
    [11, "Sebelas rupiah"],
    [100, "Seratus rupiah"],
    [1000, "Seribu rupiah"],
    [1_150_011, "Satu juta seratus lima puluh ribu sebelas rupiah"],
    [
      22_199_999,
      "Dua puluh dua juta seratus sembilan puluh sembilan ribu sembilan ratus sembilan puluh sembilan rupiah",
    ],
    [2_000_000_000, "Dua miliar rupiah"],
    [3_000_000_000_000, "Tiga triliun rupiah"],
  ])("%d → %s", (n, words) => {
    expect(terbilang(n)).toBe(words);
  });
});

describe("formatRupiah", () => {
  it("groups thousands with dots", () => {
    expect(formatRupiah(15_000_000)).toBe("Rp 15.000.000");
    expect(formatRupiah(0)).toBe("Rp 0");
  });
});
