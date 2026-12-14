/**
 * Read-Only ERP Semantic Layer (Single Source of Truth for AI Assistant & BI).
 *
 * Aligns 1-to-1 with `dataops/dbt/models/gold/_semantic_models.yml` (Medallion Gold Star Schema).
 * Pure computation over authenticated Report Center payloads — zero DB DDL, full tenant RLS via caller.
 */

export const SEMANTIC_DOMAINS = [
  "pl_monthly",
  "sales_monthly",
  "po_supplier",
  "cash_flow",
  "cross_reconciliation",
] as const;

export type SemanticDomain = (typeof SEMANTIC_DOMAINS)[number];

export interface PlRowInput {
  accountNumber: string;
  accountName: string;
  accountType?: string;
  depth?: number;
  isGroup?: boolean;
  months: number[];
  total: number;
}

export interface MonthlyPlInput {
  months: string[];
  rows: PlRowInput[];
  income: { months: number[]; total: number };
  expense: { months: number[]; total: number };
  net: { months: number[]; total: number };
}

export interface SalesMonthRowInput {
  month: string;
  orderCount: number;
  totalAmount: number;
}

export interface SalesMonthlyInput {
  rows: SalesMonthRowInput[];
  totalOrders: number;
  totalAmount: number;
}

export interface PoSupplierRowInput {
  id?: number;
  name: string;
  orderCount: number;
  totalAmount: number;
}

export interface PoSupplierInput {
  rows: PoSupplierRowInput[];
  totalOrders: number;
  totalAmount: number;
}

export interface CashFlowItemInput {
  accountNumber: string;
  accountName: string;
  amount: number;
}

export interface CashFlowInput {
  operating: CashFlowItemInput[];
  investing: CashFlowItemInput[];
  financing: CashFlowItemInput[];
  totalOperating: number;
  totalInvesting: number;
  totalFinancing: number;
  netCashChange: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole !== 0 ? r2((part / whole) * 100) : 0);

const WORKING_CAPITAL_CODES = new Set(["1141", "1221", "1261", "2141"]);
const SALARY_BONUS_CODES = new Set(["61111", "61112", "61113", "62111", "62112", "62113"]);
const BENEFIT_CODES = new Set(["6238", "6239", "6240"]);

function quarterOf(ym: string): "Q1" | "Q2" | "Q3" | "Q4" {
  const m = Number(ym.slice(5, 7));
  if (m <= 3) return "Q1";
  if (m <= 6) return "Q2";
  if (m <= 9) return "Q3";
  return "Q4";
}

function findRow(rows: PlRowInput[], code: string): PlRowInput | undefined {
  return rows.find(r => r.accountNumber === code);
}

/** Semantic Domain 1: Monthly Profit & Loss (GL Authority) */
export function buildPlMonthlyMetrics(pl: MonthlyPlInput) {
  const months = pl.months || [];
  const rows = pl.rows || [];

  const opRevRow = findRow(rows, "41") ?? findRow(rows, "4");
  const nonOpRow = findRow(rows, "71");
  const prodRevRow = findRow(rows, "4111");
  const courseRevRow = findRow(rows, "4118");

  const operatingRevenue = r2(opRevRow ? opRevRow.total : pl.income.total - (nonOpRow?.total ?? 0));
  const nonOperatingIncome = r2(nonOpRow ? nonOpRow.total : pl.income.total - operatingRevenue);
  const totalIncome = r2(pl.income.total);
  const totalExpense = r2(pl.expense.total);
  const netIncome = r2(pl.net.total);

  const opRevByMonth = opRevRow ? opRevRow.months : pl.income.months.map((v, i) => r2(v - (nonOpRow?.months?.[i] ?? 0)));

  const monthlySeries = months.map((m, i) => ({
    month: m,
    quarter: quarterOf(m),
    operating_revenue: r2(opRevByMonth[i] ?? 0),
    total_income: r2(pl.income.months[i] ?? 0),
    total_expense: r2(pl.expense.months[i] ?? 0),
    net_income: r2(pl.net.months[i] ?? 0),
    product_revenue: r2(prodRevRow?.months?.[i] ?? 0),
    course_revenue: r2(courseRevRow?.months?.[i] ?? 0),
  }));

  const sortedByNet = [...monthlySeries].sort((a, b) => b.net_income - a.net_income);
  const highestNet = sortedByNet[0] ?? null;
  const lowestNet = sortedByNet[sortedByNet.length - 1] ?? null;

  const quarters: Record<"Q1" | "Q2" | "Q3" | "Q4", { operating_revenue: number; total_expense: number; net_income: number; months: string[] }> = {
    Q1: { operating_revenue: 0, total_expense: 0, net_income: 0, months: [] },
    Q2: { operating_revenue: 0, total_expense: 0, net_income: 0, months: [] },
    Q3: { operating_revenue: 0, total_expense: 0, net_income: 0, months: [] },
    Q4: { operating_revenue: 0, total_expense: 0, net_income: 0, months: [] },
  };
  for (const row of monthlySeries) {
    const q = quarters[row.quarter];
    q.operating_revenue = r2(q.operating_revenue + row.operating_revenue);
    q.total_expense = r2(q.total_expense + row.total_expense);
    q.net_income = r2(q.net_income + row.net_income);
    q.months.push(row.month);
  }

  const q3VsQ2 = {
    q2_operating_revenue: quarters.Q2.operating_revenue,
    q3_operating_revenue: quarters.Q3.operating_revenue,
    revenue_diff: r2(quarters.Q3.operating_revenue - quarters.Q2.operating_revenue),
    revenue_pct_change: pct(quarters.Q3.operating_revenue - quarters.Q2.operating_revenue, quarters.Q2.operating_revenue),
    q2_net_income: quarters.Q2.net_income,
    q3_net_income: quarters.Q3.net_income,
    net_income_diff: r2(quarters.Q3.net_income - quarters.Q2.net_income),
  };

  const revenueMix = rows
    .filter(r => !r.isGroup && r.accountNumber.startsWith("41") && r.total !== 0)
    .map(r => ({
      account_code: r.accountNumber,
      account_name: r.accountName,
      amount: r2(r.total),
      share_of_operating_revenue_pct: pct(r.total, operatingRevenue),
    }));

  return {
    domain: "pl_monthly" as const,
    authority: "GL Monthly P&L (會計總帳口徑)",
    summary: {
      operating_revenue: operatingRevenue,
      non_operating_income: nonOperatingIncome,
      total_income: totalIncome,
      total_expense: totalExpense,
      net_income: netIncome,
      reconciliation_ok: Math.abs((totalIncome - totalExpense) - netIncome) <= 1,
    },
    revenue_mix: revenueMix,
    extrema: {
      highest_net_income_month: highestNet,
      lowest_net_income_month: lowestNet,
    },
    quarterly_summary: quarters,
    q3_vs_q2: q3VsQ2,
    monthly_series: monthlySeries,
  };
}

/** Semantic Domain 2: Monthly Sales Order Performance (Sub-ledger Authority) */
export function buildSalesMonthlyMetrics(sales: SalesMonthlyInput) {
  const rows = (sales.rows || []).map(r => ({
    month: r.month,
    orders: r.orderCount,
    amount: r2(r.totalAmount),
    aov: r.orderCount > 0 ? r2(r.totalAmount / r.orderCount) : 0,
  }));

  const totalOrders = sales.totalOrders ?? rows.reduce((s, r) => s + r.orders, 0);
  const totalSales = r2(sales.totalAmount ?? rows.reduce((s, r) => s + r.amount, 0));
  const overallAov = totalOrders > 0 ? r2(totalSales / totalOrders) : 0;
  const monthlyAvg = rows.length > 0 ? r2(totalSales / rows.length) : 0;

  const byAmount = [...rows].sort((a, b) => b.amount - a.amount);
  const byOrders = [...rows].sort((a, b) => b.orders - a.orders);
  const byAov = [...rows].sort((a, b) => b.aov - a.aov);

  const h1Rows = rows.filter(r => Number(r.month.slice(5, 7)) <= 6);
  const h2Rows = rows.filter(r => Number(r.month.slice(5, 7)) >= 7);
  const h1Sales = r2(h1Rows.reduce((s, r) => s + r.amount, 0));
  const h1Orders = h1Rows.reduce((s, r) => s + r.orders, 0);
  const h2Sales = r2(h2Rows.reduce((s, r) => s + r.amount, 0));
  const h2Orders = h2Rows.reduce((s, r) => s + r.orders, 0);

  return {
    domain: "sales_monthly" as const,
    authority: "Sales Orders Sub-ledger (營運銷貨訂單口徑)",
    summary: {
      month_count: rows.length,
      total_orders: totalOrders,
      total_sales: totalSales,
      aov: overallAov,
      monthly_avg_sales: monthlyAvg,
      truncated: false,
    },
    extrema: {
      highest_sales_month: byAmount[0] ?? null,
      lowest_sales_month: byAmount[byAmount.length - 1] ?? null,
      highest_orders_month: byOrders[0] ?? null,
      highest_aov_month: byAov[0] ?? null,
      lowest_aov_month: byAov[byAov.length - 1] ?? null,
    },
    half_period_comparison: {
      h1_jan_jun: {
        months: h1Rows.length,
        orders: h1Orders,
        sales: h1Sales,
        monthly_avg_sales: h1Rows.length > 0 ? r2(h1Sales / h1Rows.length) : 0,
      },
      h2_jul_onward: {
        months: h2Rows.length,
        orders: h2Orders,
        sales: h2Sales,
        monthly_avg_sales: h2Rows.length > 0 ? r2(h2Sales / h2Rows.length) : 0,
      },
    },
    monthly_series: rows,
  };
}

/** Semantic Domain 3: Supplier Procurement Spend & Concentration */
export function buildPoSupplierMetrics(po: PoSupplierInput) {
  const rows = (po.rows || []).map(r => {
    const channel = r.name.includes("(1688)")
      ? "1688"
      : r.name.includes("(淘寶)")
        ? "taobao"
        : "domestic";
    return {
      supplier: r.name,
      channel,
      is_cross_border: channel === "1688" || channel === "taobao",
      orders: r.orderCount,
      amount: r2(r.totalAmount),
      avg_order_amount: r.orderCount > 0 ? r2(r.totalAmount / r.orderCount) : 0,
    };
  });

  const supplierCount = rows.length;
  const totalOrders = po.totalOrders ?? rows.reduce((s, r) => s + r.orders, 0);
  const totalAmount = r2(po.totalAmount ?? rows.reduce((s, r) => s + r.amount, 0));
  const avgPoAmount = totalOrders > 0 ? r2(totalAmount / totalOrders) : 0;

  const byAmount = [...rows].sort((a, b) => b.amount - a.amount);
  const top5 = byAmount.slice(0, 5);
  const top5Total = r2(top5.reduce((s, r) => s + r.amount, 0));

  const byOrders = [...rows].sort((a, b) => b.orders - a.orders || b.amount - a.amount);
  const byAvg = [...rows].sort((a, b) => b.avg_order_amount - a.avg_order_amount);

  const crossBorder = rows.filter(r => r.is_cross_border);
  const crossBorderAmount = r2(crossBorder.reduce((s, r) => s + r.amount, 0));
  const crossBorderOrders = crossBorder.reduce((s, r) => s + r.orders, 0);

  return {
    domain: "po_supplier" as const,
    authority: "Purchase Orders Sub-ledger (採購訂單口徑)",
    summary: {
      supplier_count: supplierCount,
      total_po_orders: totalOrders,
      total_po_amount: totalAmount,
      avg_po_amount: avgPoAmount,
      truncated: false,
    },
    top5_concentration: {
      suppliers: top5,
      top5_total: top5Total,
      top5_share_pct: pct(top5Total, totalAmount),
    },
    leaders: {
      most_frequent_supplier: byOrders[0] ?? null,
      highest_avg_order_supplier: byAvg[0] ?? null,
    },
    cross_border_1688_taobao: {
      supplier_count: crossBorder.length,
      order_count: crossBorderOrders,
      total_amount: crossBorderAmount,
      share_pct: pct(crossBorderAmount, totalAmount),
    },
  };
}

/** Semantic Domain 4: Cash Flow Statement & Working Capital / HR Breakdown */
export function buildCashFlowMetrics(cf: CashFlowInput) {
  const operating = cf.operating || [];
  const top5Outflows = [...operating]
    .filter(item => item.amount < 0)
    .sort((a, b) => a.amount - b.amount)
    .slice(0, 5)
    .map(i => ({ account_code: i.accountNumber, account_name: i.accountName, amount: r2(i.amount) }));

  const byCode = new Map<string, CashFlowItemInput>();
  for (const item of [...operating, ...(cf.investing || []), ...(cf.financing || [])]) {
    byCode.set(item.accountNumber, item);
  }

  const wcItems = [...WORKING_CAPITAL_CODES].map(code => {
    const it = byCode.get(code);
    return { account_code: code, account_name: it?.accountName ?? code, amount: r2(it?.amount ?? 0) };
  });
  const workingCapitalNetImpact = r2(wcItems.reduce((s, x) => s + x.amount, 0));

  const salaryBonusOutflow = r2(
    [...SALARY_BONUS_CODES].reduce((s, code) => s + (byCode.get(code)?.amount ?? 0), 0),
  );
  const benefitOutflow = r2(
    [...BENEFIT_CODES].reduce((s, code) => s + (byCode.get(code)?.amount ?? 0), 0),
  );

  return {
    domain: "cash_flow" as const,
    authority: "GL Cash Flow Statement (會計現金流量口徑)",
    summary: {
      operating_cash_flow: r2(cf.totalOperating),
      investing_cash_flow: r2(cf.totalInvesting),
      financing_cash_flow: r2(cf.totalFinancing),
      net_cash_change: r2(cf.netCashChange),
      reconciliation_ok:
        Math.abs((cf.totalOperating + cf.totalInvesting + cf.totalFinancing) - cf.netCashChange) <= 1,
    },
    top5_operating_outflows: top5Outflows,
    working_capital: {
      items: wcItems,
      net_impact: workingCapitalNetImpact,
      top3_drains: [...wcItems].filter(x => x.amount < 0).sort((a, b) => a.amount - b.amount).slice(0, 3),
    },
    hr_cash_outflow: {
      salary_and_bonus_outflow: salaryBonusOutflow,
      social_insurance_and_pension_outflow: benefitOutflow,
      total_hr_cash_outflow: r2(salaryBonusOutflow + benefitOutflow),
    },
  };
}

/** Semantic Domain 5: Cross-Table Executive Reconciliation (Orders vs GL vs Cash Flow vs Procurement) */
export function buildCrossReconciliationMetrics(
  pl: MonthlyPlInput,
  sales: SalesMonthlyInput,
  po: PoSupplierInput,
  cf: CashFlowInput,
) {
  const plM = buildPlMonthlyMetrics(pl);
  const salesM = buildSalesMonthlyMetrics(sales);
  const poM = buildPoSupplierMetrics(po);
  const cfM = buildCashFlowMetrics(cf);

  const prodRev = plM.revenue_mix.find(x => x.account_code === "4111")?.amount ?? 0;
  const courseRev = plM.revenue_mix.find(x => x.account_code === "4118")?.amount ?? 0;
  const inv1221 = cfM.working_capital.items.find(x => x.account_code === "1221")?.amount ?? 0;
  const prepay1261 = cfM.working_capital.items.find(x => x.account_code === "1261")?.amount ?? 0;

  const plByMonth = new Map(plM.monthly_series.map(m => [m.month, m]));
  const lowSalesMonth = salesM.extrema.lowest_sales_month;
  const highSalesMonth = salesM.extrema.highest_sales_month;

  const monthSnapshot = (m: { month: string; amount: number; orders: number } | null) => {
    if (!m) return null;
    const p = plByMonth.get(m.month);
    return {
      month: m.month,
      sales_analysis_amount: m.amount,
      sales_analysis_orders: m.orders,
      pl_operating_revenue: p?.operating_revenue ?? 0,
      pl_product_revenue: p?.product_revenue ?? 0,
      pl_course_revenue: p?.course_revenue ?? 0,
      pl_total_expense: p?.total_expense ?? 0,
      pl_net_income: p?.net_income ?? 0,
    };
  };

  return {
    domain: "cross_reconciliation" as const,
    authority: "Unified Semantic Reconciliation (GL + Sub-ledger + Cash Flow + Procurement)",
    sales_vs_pl: {
      sales_analysis_total: salesM.summary.total_sales,
      pl_operating_revenue: plM.summary.operating_revenue,
      pl_product_revenue: prodRev,
      pl_course_revenue: courseRev,
      diff_sales_minus_operating_revenue: r2(salesM.summary.total_sales - plM.summary.operating_revenue),
      diff_sales_minus_product_revenue: r2(salesM.summary.total_sales - prodRev),
    },
    profit_vs_operating_cash_flow: {
      net_income: plM.summary.net_income,
      operating_cash_flow: cfM.summary.operating_cash_flow,
      gap_ocf_minus_net_income: r2(cfM.summary.operating_cash_flow - plM.summary.net_income),
      top3_working_capital_drains: cfM.working_capital.top3_drains,
    },
    procurement_vs_sales_and_inventory: {
      total_po_amount: poM.summary.total_po_amount,
      sales_analysis_total: salesM.summary.total_sales,
      po_to_sales_pct: pct(poM.summary.total_po_amount, salesM.summary.total_sales),
      pl_product_revenue: prodRev,
      po_to_pl_product_pct: pct(poM.summary.total_po_amount, prodRev),
      cf_inventory_1221: inv1221,
      cf_prepayment_1261: prepay1261,
    },
    monthly_divergence: {
      lowest_sales_month: monthSnapshot(lowSalesMonth),
      highest_sales_month: monthSnapshot(highSalesMonth),
      highest_net_income_month: plM.extrema.highest_net_income_month,
    },
  };
}
