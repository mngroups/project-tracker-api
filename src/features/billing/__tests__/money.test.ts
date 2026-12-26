import {
  amountDue,
  computeTotals,
  paymentStatus,
  pph23Expected,
  splitByPercent,
} from "../money.js";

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

describe("pph23Expected", () => {
  it("withholds 2% of the subtotal when PPh 23 is enabled", () => {
    expect(pph23Expected(10_000_000, true)).toBe(200_000);
  });

  it("floors the 2% withholding to whole rupiah", () => {
    expect(pph23Expected(1_234_567, true)).toBe(24_691);
  });

  it("expects no withholding when PPh 23 is disabled", () => {
    expect(pph23Expected(10_000_000, false)).toBe(0);
  });
});

describe("amountDue", () => {
  it("returns the outstanding total and the PPh 23 still to withhold when unpaid", () => {
    expect(amountDue({ total: 11_100_000, subtotal: 10_000_000, pph23Enabled: true }, [])).toEqual({
      outstanding: 11_100_000,
      pph23Remaining: 200_000,
      amountDue: 10_900_000,
    });
  });

  it("subtracts the PPh 23 already withheld by a partial payment", () => {
    expect(
      amountDue({ total: 11_100_000, subtotal: 10_000_000, pph23Enabled: true }, [
        { amountReceived: 5_000_000, pph23Withheld: 100_000 },
      ])
    ).toEqual({ outstanding: 6_000_000, pph23Remaining: 100_000, amountDue: 5_900_000 });
  });

  it("answers zero amount due when overpaid", () => {
    expect(
      amountDue({ total: 1_000, subtotal: 1_000, pph23Enabled: true }, [
        { amountReceived: 2_000, pph23Withheld: 0 },
      ]).amountDue
    ).toBe(0);
  });

  it("equals the total when there is no PPN and no PPh 23", () => {
    expect(
      amountDue({ total: 5_000_000, subtotal: 5_000_000, pph23Enabled: false }, []).amountDue
    ).toBe(5_000_000);
  });
});
