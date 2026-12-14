import { describe, expect, it } from "vitest";
import { addDays, installmentJournalLines, planInstallments as plan } from "../service-fee-installments";

// 拆筆的算法用當初的上限測（每筆最多 19,800、超過兩萬才拆）
const planInstallments = (input: Parameters<typeof plan>[0]) => plan({ limit: 19_800, threshold: 20_000, ...input });

describe("服務費分次匯款", () => {
  it("實付不超過兩萬：一次付清，代扣照舊", () => {
    expect(planInstallments({ netAmount: 20000, withholdingTax: 0, nhiSupplement: 0, startDate: "2026-12-09" }))
      .toEqual([{ seq: 1, dueDate: "2026-12-09", amount: 20000, withholdingTax: 0, nhiSupplement: 0 }]);
  });
  it("超過兩萬：每筆最多 19,800、隔五天一筆，代扣全部掛在第一筆", () => {
    // 應付 69,806，扣稅 6,980、補充保費 1,473，實付 61,353
    const plan = planInstallments({ netAmount: 61353, withholdingTax: 6980, nhiSupplement: 1473, startDate: "2026-12-28" });
    expect(plan.map(p => p.amount)).toEqual([19800, 19800, 19800, 1953]);
    expect(plan.map(p => p.dueDate)).toEqual(["2026-12-28", "2027-01-02", "2027-01-07", "2027-01-12"]);
    expect(plan.map(p => p.withholdingTax)).toEqual([6980, 0, 0, 0]);
    expect(plan.map(p => p.nhiSupplement)).toEqual([1473, 0, 0, 0]);
    expect(plan.reduce((s, p) => s + p.amount, 0)).toBe(61353);
  });
  it("拆不拆，沖掉的應付合計都等於整筆服務費", () => {
    const plan = planInstallments({ netAmount: 61353, withholdingTax: 6980, nhiSupplement: 1473, startDate: "2026-12-28" });
    const lines = plan.flatMap(p => installmentJournalLines({ feeNumber: "SF-1", payeeName: "王小美" }, p, plan.length, { accountName: "銀行存款" }));
    const debit = lines.reduce((s, l) => s + l.debit, 0), credit = lines.reduce((s, l) => s + l.credit, 0);
    expect(debit).toBe(69806);
    expect(credit).toBe(69806);
    expect(lines[0].debit).toBe(19800 + 6980 + 1473);
    expect(lines[0].description).toContain("第 1/4 筆");
  });
  it("有小數也不會多一筆零頭或少一塊錢", () => {
    const plan = planInstallments({ netAmount: 39600.5, withholdingTax: 0, nhiSupplement: 0, startDate: "2026-12-09" });
    expect(plan.map(p => p.amount)).toEqual([19800, 19800, 0.5]);
  });
  it("金額是 0 就沒有排程；跨月跨年日期正確", () => {
    expect(planInstallments({ netAmount: 0, withholdingTax: 0, nhiSupplement: 0, startDate: "2026-12-09" })).toEqual([]);
    expect(addDays("2026-02-26", 5)).toBe("2026-03-03");
  });
  it("預設不拆：再大的金額也是一筆付清，代扣掛在那一筆", () => {
    expect(plan({ netAmount: 61353, withholdingTax: 6980, nhiSupplement: 1473, startDate: "2026-12-28" }))
      .toEqual([{ seq: 1, dueDate: "2026-12-28", amount: 61353, withholdingTax: 6980, nhiSupplement: 1473 }]);
  });
});
