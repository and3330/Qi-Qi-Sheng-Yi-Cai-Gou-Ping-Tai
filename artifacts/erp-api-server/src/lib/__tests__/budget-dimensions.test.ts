import { describe, expect, it } from "vitest";
import { budgetFromHistory, budgetTotals, buildBudgetRows, inBudgetScope, monthlyComparison, parseBudgetScope, planBudgetCopy, rollupByGroup, throughMonthFor } from "../budget-dimensions";

const accounts = [
  { id: 1, accountNumber: "4111", accountName: "課程收入", accountType: "Income", parentAccountId: 40 },
  { id: 2, accountNumber: "6111", accountName: "薪資", accountType: "Expense", parentAccountId: 60 },
  { id: 3, accountNumber: "6112", accountName: "租金", accountType: "Expense", parentAccountId: 60 },
  { id: 4, accountNumber: "6900", accountName: "雜費", accountType: "Expense", parentAccountId: null },
];

describe("預算範圍（全公司／部門／專案）", () => {
  it("沒帶部門、專案就是全公司", () => {
    expect(parseBudgetScope({})).toEqual({ kind: "company" });
    expect(parseBudgetScope({ departmentId: "", projectId: null })).toEqual({ kind: "company" });
    expect(parseBudgetScope(undefined)).toEqual({ kind: "company" });
  });

  it("讀出部門或專案，格式不對或兩個都給就擋下", () => {
    expect(parseBudgetScope({ departmentId: "3" })).toEqual({ kind: "department", departmentId: 3 });
    expect(parseBudgetScope({ projectId: 7 })).toEqual({ kind: "project", projectId: 7 });
    expect(parseBudgetScope({ departmentId: "abc" })).toHaveProperty("error");
    expect(parseBudgetScope({ projectId: -1 })).toHaveProperty("error");
    expect(parseBudgetScope({ departmentId: 3, projectId: 7 })).toHaveProperty("error");
  });

  it("舊的預算列（部門、專案都空白）只算全公司，不會混進部門或專案", () => {
    const legacy = { departmentId: null, projectId: null };
    expect(inBudgetScope(legacy, { kind: "company" })).toBe(true);
    expect(inBudgetScope({}, { kind: "company" })).toBe(true);
    expect(inBudgetScope(legacy, { kind: "department", departmentId: 3 })).toBe(false);
    expect(inBudgetScope({ departmentId: 3, projectId: null }, { kind: "department", departmentId: 3 })).toBe(true);
    expect(inBudgetScope({ departmentId: 3, projectId: null }, { kind: "company" })).toBe(false);
    expect(inBudgetScope({ departmentId: 4, projectId: null }, { kind: "department", departmentId: 3 })).toBe(false);
    expect(inBudgetScope({ departmentId: null, projectId: 7 }, { kind: "project", projectId: 7 })).toBe(true);
    expect(inBudgetScope({ departmentId: null, projectId: 7 }, { kind: "department", departmentId: 7 })).toBe(false);
  });

  it("累計到幾月：去年整年、今年到這個月、明年還沒開始", () => {
    expect(throughMonthFor(2025, "2026-12-06")).toBe(12);
    expect(throughMonthFor(2026, "2026-03-15")).toBe(3);
    expect(throughMonthFor(2027, "2026-12-06")).toBe(0);
  });
});

describe("每月預算 vs 實際", () => {
  const budgets = [
    { accountId: 2, month: 1, amount: "1000.00" }, { accountId: 2, month: 2, amount: "1000.00" }, { accountId: 2, month: 3, amount: "1000.00" },
    { accountId: 3, month: 1, amount: 500 },
    { accountId: 1, month: 1, amount: "3000" }, { accountId: 1, month: 2, amount: "3000" },
  ];
  const actuals = [
    { accountId: 2, month: 1, debit: 1200, credit: 0 },
    { accountId: 2, month: 2, debit: 900, credit: 100 },
    { accountId: 1, month: 1, debit: 0, credit: 2500 },
    { accountId: 1, month: 2, debit: 200, credit: 3900 },
    { accountId: 4, month: 2, debit: 50, credit: 0 },
    { accountId: 99, month: 1, debit: 999, credit: 0 },
    { accountId: 2, month: 13, debit: 999, credit: 0 },
  ];
  const rows = buildBudgetRows(accounts, budgets, actuals, 2);

  it("收入＝貸減借、費用＝借減貸，各月分開", () => {
    const salary = rows.find(r => r.id === 2)!;
    expect(salary.budget.slice(0, 3)).toEqual([1000, 1000, 1000]);
    expect(salary.actual.slice(0, 3)).toEqual([1200, 800, 0]);
    expect(salary).toMatchObject({ annualBudget: 3000, ytdBudget: 2000, ytdActual: 2000, variance: 0, usedPercent: 100, over: false });
    const income = rows.find(r => r.id === 1)!;
    expect(income.actual.slice(0, 2)).toEqual([2500, 3700]);
    expect(income).toMatchObject({ ytdBudget: 6000, ytdActual: 6200, short: false });
  });

  it("沒預算也沒入帳的科目不列；有入帳沒預算的照列", () => {
    expect(rows.map(r => r.id)).toEqual([1, 2, 3, 4]);
    expect(buildBudgetRows(accounts, [], [], 12).length).toBe(0);
    expect(buildBudgetRows(accounts, [], [], 12, true).length).toBe(4);
    expect(rows.find(r => r.id === 4)).toMatchObject({ annualBudget: 0, ytdActual: 50, usedPercent: null, over: false });
  });

  it("合計和原本的預算頁同一套算法", () => {
    expect(budgetTotals(rows)).toEqual({
      income: { annualBudget: 6000, ytdBudget: 6000, ytdActual: 6200 },
      expense: { annualBudget: 3500, ytdBudget: 2500, ytdActual: 2050 },
    });
  });

  it("每個月的差異與使用率，外加累計", () => {
    const expense = monthlyComparison(rows, "Expense");
    expect(expense.months).toHaveLength(12);
    expect(expense.months[0]).toMatchObject({ month: 1, budget: 1500, actual: 1200, variance: -300, usedPercent: 80, over: false });
    expect(expense.months[1]).toMatchObject({ month: 2, budget: 1000, actual: 850, variance: -150, usedPercent: 85 });
    expect(expense.months[2]).toMatchObject({ month: 3, budget: 1000, actual: 0, usedPercent: 0 });
    expect(expense.months[5]).toMatchObject({ budget: 0, actual: 0, usedPercent: null });
    expect(expense.ytd).toMatchObject({ month: 0, budget: 2500, actual: 2050, variance: -450, usedPercent: 82, over: false });
    const income = monthlyComparison(rows, "Income");
    expect(income.months[0]).toMatchObject({ budget: 3000, actual: 2500, variance: -500, short: true });
    expect(income.ytd).toMatchObject({ budget: 6000, actual: 6200, short: false });
  });

  it("費用某個月超支會標出來", () => {
    const over = buildBudgetRows(accounts, [{ accountId: 2, month: 1, amount: 1000 }], [{ accountId: 2, month: 1, debit: 1200, credit: 0 }], 1);
    expect(monthlyComparison(over, "Expense").months[0]).toMatchObject({ variance: 200, usedPercent: 120, over: true });
  });

  it("依科目群組小計，沒有上層的歸在其他", () => {
    const groups = rollupByGroup(rows, new Map([[40, { accountNumber: "4100", accountName: "營業收入" }], [60, { accountNumber: "6100", accountName: "營業費用" }]]));
    expect(groups.map(g => g.accountName)).toEqual(["營業費用", "其他", "營業收入"]);
    const opex = groups[0];
    expect(opex.accountIds).toEqual([2, 3]);
    expect(opex.budget.slice(0, 3)).toEqual([1500, 1000, 1000]);
    expect(opex).toMatchObject({ annualBudget: 3500, ytdBudget: 2500, ytdActual: 2000, usedPercent: 80 });
    expect(groups[1]).toMatchObject({ groupId: null, ytdActual: 50 });
    const sum = (key: "ytdBudget" | "ytdActual") => groups.filter(g => g.accountType === "Expense").reduce((s, g) => s + g[key], 0);
    expect(sum("ytdBudget")).toBe(2500);
    expect(sum("ytdActual")).toBe(2050);
  });
});

describe("一次帶入 12 個月", () => {
  it("去年實際當底稿：負數當 0、取整數、可加減 %", () => {
    expect(budgetFromHistory([100.4, 200.5, -50, 0, 0, 0, 0, 0, 0, 0, 0, 1000])).toEqual([100, 201, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000]);
    expect(budgetFromHistory([1000, 2000], 10)).toEqual([1100, 2200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(budgetFromHistory([1000], -100)[0]).toBe(0);
    expect(budgetFromHistory([], 5)).toHaveLength(12);
  });

  it("整批帶入：整年是 0 的不寫，已有預算的預設跳過，勾覆蓋才蓋", () => {
    const source = [
      { accountId: 1, months: Array.from({ length: 12 }, () => 1000) },
      { accountId: 2, months: Array.from({ length: 12 }, () => 500) },
      { accountId: 3, months: Array.from({ length: 12 }, () => 0) },
    ];
    const kept = planBudgetCopy(source, new Set([2]));
    expect(kept.write.map(w => w.accountId)).toEqual([1]);
    expect(kept).toMatchObject({ skipped: 1, total: 12000 });
    const replaced = planBudgetCopy(source, new Set([2]), { overwrite: true, adjustPercent: 10 });
    expect(replaced.write.map(w => w.accountId)).toEqual([1, 2]);
    expect(replaced).toMatchObject({ skipped: 0, total: 19800 });
    expect(planBudgetCopy([], new Set())).toMatchObject({ write: [], skipped: 0, total: 0 });
  });
});
