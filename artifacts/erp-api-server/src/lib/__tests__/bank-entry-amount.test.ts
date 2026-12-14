import { describe, it, expect } from "vitest";
import { bankAmountMatches, bankAmountsMatch, journalNetOnAccount } from "../bank-entry-amount";

describe("銀行明細對到收付款單", () => {
  it("只算銀行科目那幾行的借減貸", () => {
    const lines = [
      { accountId: 10, debit: 9985, credit: 0 }, { accountId: 20, debit: 15, credit: 0 }, { accountId: 30, debit: 0, credit: 10000 },
      { accountId: "10", debit: "0", credit: "100.5" },
    ];
    expect(journalNetOnAccount(lines, 10)).toBe(9884.5);
    expect(journalNetOnAccount(null, 10)).toBe(0);
  });

  it("存入要一模一樣；轉出可以多一筆 10、15、30 元手續費", () => {
    expect(bankAmountMatches(5000, 5000)).toBe(true);
    expect(bankAmountMatches(5000, 5015)).toBe(false);
    expect(bankAmountMatches(-5000, -5000)).toBe(true);
    expect(bankAmountMatches(-5000, -5015)).toBe(true);
    expect(bankAmountMatches(-5000, -5020)).toBe(false);
    expect(bankAmountMatches(-5000, 5000)).toBe(false);
  });
});

describe("多筆銀行明細開成一張單", () => {
  it("存入：合計要一模一樣", () => {
    expect(bankAmountsMatch([900, 900, 2400], 4200)).toBe(true);
    expect(bankAmountsMatch([900, 900], 1815)).toBe(false);
  });
  it("轉出：合計相同，或每筆最多多 30 元手續費", () => {
    expect(bankAmountsMatch([-1800, -1700], -3500)).toBe(true);
    expect(bankAmountsMatch([-1800, -1700], -3530)).toBe(true);
    expect(bankAmountsMatch([-1800, -1700], -3561)).toBe(false);
    expect(bankAmountsMatch([-1800, -1700], -3400)).toBe(false);
  });
  it("存入和轉出不能混在同一張單；單筆照原本的規則", () => {
    expect(bankAmountsMatch([900, -900], 0)).toBe(false);
    expect(bankAmountsMatch([-5000], -5015)).toBe(true);
    expect(bankAmountsMatch([], 0)).toBe(false);
  });
});
