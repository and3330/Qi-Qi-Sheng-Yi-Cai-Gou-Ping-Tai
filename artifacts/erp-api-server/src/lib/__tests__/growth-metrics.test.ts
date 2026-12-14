import { describe, expect, it } from "vitest";
import { addMonths, computeGrowth, growthRate, monthList, parseMonthsParam, quarterLabel, quarterIndex, sameDayLastYear, type CustomerMonthRow, type GrowthInput } from "../growth-metrics";

const row = (customerId: number, month: string, amount: number, orders = 1): CustomerMonthRow => ({ customerId, name: `客戶${customerId}`, month, orders, amount });
const base = (over: Partial<GrowthInput> = {}): GrowthInput => ({
  today: "2026-12-06", months: 6, customerMonths: [], ytd: { thisYear: 0, lastYear: 0 },
  cash: { accountCount: 1, openingBalance: 0, monthlyNet: [] }, ...over,
});

describe("成長分析：月份與成長率", () => {
  it("月份加減會跨年", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(monthList("2026-02", 4)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(quarterLabel(quarterIndex("2026-12"))).toBe("2026 Q4");
    expect(quarterLabel(quarterIndex("2026-01"))).toBe("2026 Q1");
  });

  it("基期沒有營收時算不出成長率，不當成 0", () => {
    expect(growthRate(120, 100)).toBe(0.2);
    expect(growthRate(80, 100)).toBe(-0.2);
    expect(growthRate(100, 0)).toBeNull();
    expect(growthRate(0, 100)).toBe(-1);
  });

  it("months 參數：預設 24，超出範圍或不是整數就拒絕", () => {
    expect(parseMonthsParam(undefined)).toEqual({ ok: true, months: 24 });
    expect(parseMonthsParam("12")).toEqual({ ok: true, months: 12 });
    expect(parseMonthsParam("2").ok).toBe(false);
    expect(parseMonthsParam("61").ok).toBe(false);
    expect(parseMonthsParam("1.5").ok).toBe(false);
    expect(parseMonthsParam(["12"]).ok).toBe(false);
  });

  it("去年同一天：2/29 對到 2/28", () => {
    expect(sameDayLastYear("2026-12-06")).toBe("2025-12-06");
    expect(sameDayLastYear("2028-02-29")).toBe("2027-02-28");
  });
});

describe("成長分析：營收", () => {
  const r = computeGrowth(base({
    months: 3,
    customerMonths: [row(1, "2025-11", 500), row(1, "2026-10", 1000, 2), row(2, "2026-10", 1000), row(1, "2026-11", 3000), row(2, "2026-12", 600), row(9, "2027-01", 99999)],
    ytd: { thisYear: 5600, lastYear: 500 },
  }));

  it("每月營收、月增率、年增率；本月標示為未滿月；未來月份不算", () => {
    expect(r.revenue.monthly.map(m => m.month)).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(r.revenue.monthly[0]).toMatchObject({ revenue: 2000, orders: 3, mom: null, yoy: null, partial: false });
    expect(r.revenue.monthly[1]).toMatchObject({ revenue: 3000, mom: 0.5, yoy: 5, lastYearRevenue: 500, partial: false });
    expect(r.revenue.monthly[2]).toMatchObject({ revenue: 600, mom: -0.8, partial: true });
    expect(r.customers.totalCustomers).toBe(2);
  });

  it("今年累計對去年同期", () => {
    expect(r.revenue.ytd).toEqual({ year: 2026, through: "2026-12-06", thisYear: 5600, lastYear: 500, growth: 10.2 });
  });
});

describe("成長分析：客戶", () => {
  const r = computeGrowth(base({
    months: 6,
    customerMonths: [
      row(1, "2025-03", 100), // 視窗之前就買過
      row(1, "2026-07", 100), row(2, "2026-07", 100),
      row(1, "2026-08", 100), row(3, "2026-08", 100),
      row(2, "2026-10", 100), row(4, "2026-10", 100),
      row(1, "2026-11", 100),
    ],
  }));

  it("新客是第一次下單在那個月的客戶；回購率 = 以前買過的 ÷ 當月有買的", () => {
    const by = Object.fromEntries(r.customers.monthly.map(m => [m.month, m]));
    expect(by["2026-07"]).toMatchObject({ newCustomers: 1, activeCustomers: 2, returningCustomers: 1, repeatRate: 0.5 });
    expect(by["2026-08"]).toMatchObject({ newCustomers: 1, activeCustomers: 2, repeatRate: 0.5 });
    expect(by["2026-09"]).toMatchObject({ newCustomers: 0, activeCustomers: 0, repeatRate: null });
    expect(by["2026-10"]).toMatchObject({ newCustomers: 1, activeCustomers: 2, repeatRate: 0.5 });
    expect(by["2026-11"]).toMatchObject({ newCustomers: 0, activeCustomers: 1, repeatRate: 1 });
    expect(by["2026-12"]).toMatchObject({ activeCustomers: 0, partial: true });
  });

  it("同期客戶留存：依第一次下單的季度分組，看之後每一季還有幾成回來", () => {
    // 視窗 2026-07～12 → Q3、Q4。客戶 1 第一次是 2025 Q1，不在視窗內的分組裡
    expect(r.customers.cohorts.currentQuarter).toBe("2026 Q4");
    expect(r.customers.cohorts.rows).toEqual([
      { quarter: "2026 Q3", size: 2, retention: [1, 0.5] }, // 客戶 2、3；Q4 只有客戶 2 回來
      { quarter: "2026 Q4", size: 1, retention: [1] },
    ]);
    expect(r.customers.cohorts.maxOffset).toBe(1);
  });
});

describe("成長分析：經常性收入估計", () => {
  it("只算最近 3 個完整月份每個月都有下單的客戶，取他們這 3 個月的月平均", () => {
    const r = computeGrowth(base({
      customerMonths: [
        row(1, "2026-09", 300), row(1, "2026-10", 300), row(1, "2026-11", 600), row(1, "2026-12", 9000), // 本月不算
        row(2, "2026-09", 500), row(2, "2026-11", 500), // 少了 10 月
        row(3, "2026-10", 800),
      ],
    }));
    expect(r.recurring).toEqual({ months: ["2026-09", "2026-10", "2026-11"], customerCount: 1, monthlyEstimate: 400, annualEstimate: 4800, shareOfRevenue: 0.4 });
  });

  it("沒有營收時佔比算不出來", () => {
    expect(computeGrowth(base()).recurring).toMatchObject({ customerCount: 0, monthlyEstimate: 0, shareOfRevenue: null });
  });
});

describe("成長分析：現金可撐幾個月", () => {
  const cash = (monthlyNet: Array<{ month: string; net: number }>, openingBalance = 0, accountCount = 1) => base({ cash: { accountCount, openingBalance, monthlyNet } });

  it("現金餘額 = 開帳餘額 + 到今天為止的淨變動；用最近 3 個完整月份的平均淨流出去除", () => {
    const r = computeGrowth(cash([{ month: "2026-01", net: 500000 }, { month: "2026-09", net: -100000 }, { month: "2026-10", net: -50000 }, { month: "2026-11", net: -150000 }, { month: "2026-12", net: 20000 }], 80000)).runway;
    expect(r).toMatchObject({ status: "burning", cashBalance: 300000, avgMonthlyNet: -100000, months: 3 });
    expect(r.basis).toEqual([{ month: "2026-09", net: -100000 }, { month: "2026-10", net: -50000 }, { month: "2026-11", net: -150000 }]);
  });

  it("平均是淨流入就顯示現金持續增加，不給月數", () => {
    expect(computeGrowth(cash([{ month: "2026-09", net: -10 }, { month: "2026-10", net: 50 }, { month: "2026-11", net: 20 }], 100)).runway).toMatchObject({ status: "growing", months: null, avgMonthlyNet: 20, cashBalance: 160 });
  });

  it("已經沒有現金又在流出：0 個月", () => {
    expect(computeGrowth(cash([{ month: "2026-11", net: -300 }], 100)).runway).toMatchObject({ status: "burning", months: 0, cashBalance: -200 });
  });

  it("沒有現金科目、或近 3 個月沒有進出紀錄：資料不足，不硬算", () => {
    expect(computeGrowth(cash([], 0, 0)).runway).toMatchObject({ status: "no_data", months: null });
    expect(computeGrowth(cash([{ month: "2026-01", net: 900 }, { month: "2026-12", net: -5 }])).runway).toMatchObject({ status: "no_data", months: null, cashBalance: 895 });
  });
});

describe("成長分析：前 5 大客戶佔比", () => {
  it("只看最近 12 個月（含本月），依金額排序取前 5", () => {
    const r = computeGrowth(base({
      customerMonths: [
        row(1, "2026-01", 400), row(2, "2026-05", 250), row(2, "2026-12", 50), row(3, "2026-06", 100), row(4, "2026-07", 100),
        row(5, "2026-08", 80), row(6, "2026-09", 20), row(7, "2025-12", 99999), // 超過 12 個月
      ],
    })).concentration;
    expect(r).toMatchObject({ fromMonth: "2026-01", toMonth: "2026-12", totalRevenue: 1000, customerCount: 6, top5Share: 0.98 });
    expect(r.top.map(c => [c.customerId, c.amount, c.share])).toEqual([[1, 400, 0.4], [2, 300, 0.3], [3, 100, 0.1], [4, 100, 0.1], [5, 80, 0.08]]);
    expect(r.top[0].name).toBe("客戶1");
  });

  it("沒有訂單時佔比算不出來", () => {
    expect(computeGrowth(base()).concentration).toMatchObject({ totalRevenue: 0, top5Share: null, top: [] });
  });
});
