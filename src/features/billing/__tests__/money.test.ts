import { computeTotals, paymentStatus, splitByPercent } from "../money.js";

describe("computeTotals", () => {
  it("applies PPN 12% on DPP nilai lain (11/12), rounding down", () => {
    expect(computeTotals(20_000_000, true)).toEqual({
      subtotal: 20_000_000,
      dpp: 18_333_333,
      ppn: 2_199_999,
      total: 22_199_999,
    });
  });

  it("has no tax when PPN is off", () => {
    expect(computeTotals(20_000_000, false)).toEqual({
      subtotal: 20_000_000,
      dpp: 0,
      ppn: 0,
      total: 20_000_000,
    });
  });
});

describe("paymentStatus", () => {
  it("is issued without payments", () => {
    expect(paymentStatus(1000, [])).toBe("issued");
  });

  it("counts withheld PPh 23 as paid", () => {
    expect(paymentStatus(1000, [{ amountReceived: 980, pph23Withheld: 20 }])).toBe("paid");
  });

  it("is partially paid below the total", () => {
    expect(paymentStatus(1000, [{ amountReceived: 500, pph23Withheld: 0 }])).toBe("partially_paid");
  });
});

describe("splitByPercent", () => {
  it("splits exactly when it divides", () => {
    expect(splitByPercent(50_000_000, [30, 40, 30])).toEqual([15_000_000, 20_000_000, 15_000_000]);
  });

  it("gives the rounding remainder to the last part", () => {
    expect(splitByPercent(10_000_001, [33, 33, 34])).toEqual([3_300_000, 3_300_000, 3_400_001]);
  });
});
