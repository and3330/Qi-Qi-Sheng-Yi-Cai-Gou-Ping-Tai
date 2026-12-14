import { describe, expect, it } from "vitest";
import {
  buildCashFlowMetrics,
  buildCrossReconciliationMetrics,
  buildPlMonthlyMetrics,
  buildPoSupplierMetrics,
  buildSalesMonthlyMetrics,
  type CashFlowInput,
  type MonthlyPlInput,
  type PoSupplierInput,
  type SalesMonthlyInput,
} from "../semantic-layer";

const samplePl: MonthlyPlInput = {
  months: ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"],
  rows: [
    { accountNumber: "41", accountName: "營業收入", isGroup: true, months: [100, 200, 300, 50, 80, 70], total: 800 },
    { accountNumber: "4111", accountName: "商品收入", isGroup: false, months: [60, 40, 100, 50, 90, 70], total: 410 },
    { accountNumber: "4118", accountName: "課程收入", isGroup: false, months: [40, 160, 200, 0, -10, 0], total: 390 },
    { accountNumber: "71", accountName: "營業外收入", isGroup: true, months: [10, 0, 0, 0, 0, 0], total: 10 },
  ],
  income: { months: [110, 200, 300, 50, 80, 70], total: 810 },
  expense: { months: [50, 60, 100, 80, 120, 200], total: 610 },
  net: { months: [60, 140, 200, -30, -40, -130], total: 200 },
};

const sampleSales: SalesMonthlyInput = {
  rows: [
    { month: "2026-05", orderCount: 10, totalAmount: 50 },
    { month: "2026-08", orderCount: 5, totalAmount: 150 },
  ],
  totalOrders: 15,
  totalAmount: 200,
};

const samplePo: PoSupplierInput = {
  rows: [
    { name: "廠商A(1688)", orderCount: 2, totalAmount: 60 },
    { name: "廠商B(淘寶)", orderCount: 1, totalAmount: 20 },
    { name: "國內廠商C", orderCount: 5, totalAmount: 20 },
  ],
  totalOrders: 8,
  totalAmount: 100,
};

const sampleCf: CashFlowInput = {
  operating: [
    { accountNumber: "1141", accountName: "應收帳款", amount: -100 },
    { accountNumber: "1221", accountName: "商品存貨", amount: -50 },
    { accountNumber: "1261", accountName: "預付貨款", amount: -30 },
    { accountNumber: "2141", accountName: "應付帳款", amount: 40 },
    { accountNumber: "61111", accountName: "薪資支出(營)-正職", amount: -120 },
    { accountNumber: "6238", accountName: "勞工退休金", amount: -15 },
    { accountNumber: "6118", accountName: "廣告費(營)", amount: -200 },
  ],
  investing: [{ accountNumber: "1581", accountName: "雜項固定資產", amount: -10 }],
  financing: [],
  totalOperating: -475,
  totalInvesting: -10,
  totalFinancing: 0,
  netCashChange: -485,
};

describe("semantic-layer", () => {
  it("separates operating revenue from total income and computes Q3 vs Q2 variance", () => {
    const res = buildPlMonthlyMetrics(samplePl);
    expect(res.summary.operating_revenue).toBe(800);
    expect(res.summary.non_operating_income).toBe(10);
    expect(res.summary.total_income).toBe(810);
    expect(res.summary.net_income).toBe(200);
    expect(res.summary.reconciliation_ok).toBe(true);
    expect(res.q3_vs_q2.q2_operating_revenue).toBe(600);
    expect(res.q3_vs_q2.q3_operating_revenue).toBe(200);
    expect(res.q3_vs_q2.revenue_diff).toBe(-400);
    expect(res.extrema.highest_net_income_month?.month).toBe("2026-06");
    expect(res.extrema.lowest_net_income_month?.month).toBe("2026-09");
  });

  it("computes sales AOV, extrema, and half-period rollups without truncation", () => {
    const res = buildSalesMonthlyMetrics(sampleSales);
    expect(res.summary.total_orders).toBe(15);
    expect(res.summary.total_sales).toBe(200);
    expect(res.summary.truncated).toBe(false);
    expect(res.extrema.highest_sales_month?.month).toBe("2026-08");
    expect(res.extrema.lowest_sales_month?.month).toBe("2026-05");
    expect(res.extrema.highest_aov_month?.aov).toBe(30);
  });

  it("computes supplier concentration, frequency leader, and 1688/taobao share", () => {
    const res = buildPoSupplierMetrics(samplePo);
    expect(res.summary.supplier_count).toBe(3);
    expect(res.leaders.most_frequent_supplier?.supplier).toBe("國內廠商C");
    expect(res.leaders.highest_avg_order_supplier?.supplier).toBe("廠商A(1688)");
    expect(res.cross_border_1688_taobao.supplier_count).toBe(2);
    expect(res.cross_border_1688_taobao.share_pct).toBe(80);
  });

  it("computes cash flow reconciliation, working capital impact, and HR outflows", () => {
    const res = buildCashFlowMetrics(sampleCf);
    expect(res.summary.reconciliation_ok).toBe(true);
    expect(res.working_capital.net_impact).toBe(-140);
    expect(res.hr_cash_outflow.salary_and_bonus_outflow).toBe(-120);
    expect(res.hr_cash_outflow.social_insurance_and_pension_outflow).toBe(-15);
    expect(res.hr_cash_outflow.total_hr_cash_outflow).toBe(-135);
    expect(res.top5_operating_outflows[0].account_code).toBe("6118");
  });

  it("reconciles cross-table metrics across orders, P&L, procurement, and cash flow", () => {
    const res = buildCrossReconciliationMetrics(samplePl, sampleSales, samplePo, sampleCf);
    expect(res.sales_vs_pl.diff_sales_minus_operating_revenue).toBe(-600);
    expect(res.profit_vs_operating_cash_flow.gap_ocf_minus_net_income).toBe(-675);
    expect(res.procurement_vs_sales_and_inventory.po_to_sales_pct).toBe(50);
    expect(res.monthly_divergence.lowest_sales_month?.pl_course_revenue).toBe(160);
    expect(res.monthly_divergence.highest_sales_month?.pl_net_income).toBe(-40);
  });
});
