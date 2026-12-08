import { buildTerms, checkSum } from "../presets.js";

const M = [
  { id: "m1", title: "Desain" },
  { id: "m2", title: "Development" },
];
const err = (message: string) => expect.objectContaining({ code: 422, message });

describe("buildTerms", () => {
  it("builds DP, middle terms and Pelunasan for dp_terms", () => {
    const terms = buildTerms(
      50_000_000,
      {
        scheme: "dp_terms",
        percents: [30, 40, 30],
        middle: [{ trigger: "milestone_approved", milestone_id: "m1" }],
      },
      M
    );
    expect(terms).toEqual([
      {
        label: "DP",
        amount: 15_000_000,
        percent: 30,
        trigger: "project_start",
        milestoneId: null,
        dueOn: null,
      },
      {
        label: "Termin 2",
        amount: 20_000_000,
        percent: 40,
        trigger: "milestone_approved",
        milestoneId: "m1",
        dueOn: null,
      },
      {
        label: "Pelunasan",
        amount: 15_000_000,
        percent: 30,
        trigger: "project_completed",
        milestoneId: null,
        dueOn: null,
      },
    ]);
  });

  it("supports a date trigger for middle terms", () => {
    const [, middle] = buildTerms(
      100,
      {
        scheme: "dp_terms",
        percents: [50, 25, 25],
        middle: [{ trigger: "date", due_on: "2027-01-10" }],
      },
      M
    );
    expect(middle).toMatchObject({ trigger: "date", dueOn: "2027-01-10", amount: 25 });
  });

  it("rejects percents that do not sum to 100", () => {
    expect(() =>
      buildTerms(
        100,
        {
          scheme: "dp_terms",
          percents: [30, 40, 29],
          middle: [{ trigger: "date", due_on: "2027-01-10" }],
        },
        M
      )
    ).toThrowError(err("Total persentase harus 100%"));
  });

  it("rejects a middle list that does not match the percents", () => {
    expect(() =>
      buildTerms(100, { scheme: "dp_terms", percents: [30, 40, 30], middle: [] }, M)
    ).toThrowError(err("Jumlah termin tengah tidak sesuai"));
  });

  it("rejects an unknown milestone", () => {
    expect(() =>
      buildTerms(
        100,
        {
          scheme: "dp_terms",
          percents: [50, 25, 25],
          middle: [{ trigger: "milestone_approved", milestone_id: "x" }],
        },
        M
      )
    ).toThrowError(err("Milestone tidak ditemukan"));
  });

  it("builds one term per milestone for per_milestone", () => {
    const terms = buildTerms(
      300,
      {
        scheme: "per_milestone",
        amounts: [
          { milestone_id: "m1", amount: 100 },
          { milestone_id: "m2", amount: 200 },
        ],
      },
      M
    );
    expect(terms.map((t) => [t.label, t.amount, t.trigger, t.milestoneId])).toEqual([
      ["Desain", 100, "milestone_approved", "m1"],
      ["Development", 200, "milestone_approved", "m2"],
    ]);
  });

  it("rejects per_milestone amounts not matching the contract", () => {
    expect(() =>
      buildTerms(
        301,
        { scheme: "per_milestone", amounts: [{ milestone_id: "m1", amount: 300 }] },
        M
      )
    ).toThrowError(err("Total termin harus sama dengan nilai kontrak"));
  });

  it("builds one full payment for lump_sum", () => {
    expect(buildTerms(500, { scheme: "lump_sum", at: "end" }, M)).toEqual([
      {
        label: "Pembayaran penuh",
        amount: 500,
        percent: 100,
        trigger: "project_completed",
        milestoneId: null,
        dueOn: null,
      },
    ]);
    expect(buildTerms(500, { scheme: "lump_sum", at: "start" }, M)[0]?.trigger).toBe(
      "project_start"
    );
  });

  it("builds no upfront terms for retainer", () => {
    expect(buildTerms(0, { scheme: "retainer", amount: 5_000_000, day: 5 }, M)).toEqual([]);
  });
});

describe("checkSum", () => {
  it("ignores cancelled terms", () => {
    expect(
      checkSum(300, [
        { amount: 100, status: "paid" },
        { amount: 200, status: "scheduled" },
        { amount: 50, status: "cancelled" },
      ])
    ).toEqual({ sum: 300, matches: true });
  });

  it("does not match without a contract value", () => {
    expect(checkSum(null, [])).toEqual({ sum: 0, matches: false });
  });
});
