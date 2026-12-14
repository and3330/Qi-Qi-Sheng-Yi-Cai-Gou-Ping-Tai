/**
 * 成長分析的計算（純計算，不碰資料庫，方便測試）。
 *
 * 輸入是「每個客戶每個月的訂單金額」與「現金科目每個月的淨變動」，
 * 輸出是營收成長、客戶回購、經常性收入估計、現金可撐幾個月、客戶集中度。
 * 比率一律是 0 到 1 的小數（0.12 = 12%）；算不出來（例如去年同月沒有營收）回傳 null，不可當成 0。
 */

export interface CustomerMonthRow { customerId: number; name: string; month: string; orders: number; amount: number }
export interface CashMonthRow { month: string; net: number }

export interface GrowthInput {
  /** 今天（台北），YYYY-MM-DD */
  today: string;
  /** 要看最近幾個月（含本月） */
  months: number;
  /** 所有期間、每個客戶每個月的訂單合計（已排除草稿與取消） */
  customerMonths: CustomerMonthRow[];
  /** 今年 1/1 到今天、去年 1/1 到去年同一天的訂單合計 */
  ytd: { thisYear: number; lastYear: number };
  cash: {
    /** 現金與銀行存款科目有幾個 */
    accountCount: number;
    /** 這些科目的開帳餘額合計 */
    openingBalance: number;
    /** 所有期間、這些科目每個月的淨變動（借方 − 貸方），只到今天 */
    monthlyNet: CashMonthRow[];
  };
}

export interface RevenueMonth { month: string; revenue: number; orders: number; mom: number | null; yoy: number | null; lastYearRevenue: number; partial: boolean }
export interface CustomerMonth { month: string; newCustomers: number; activeCustomers: number; returningCustomers: number; repeatRate: number | null; partial: boolean }
export interface CohortRow { quarter: string; size: number; retention: Array<number | null> }

export interface GrowthResult {
  asOf: string;
  months: number;
  currentMonth: string;
  revenue: {
    monthly: RevenueMonth[];
    ytd: { year: number; through: string; thisYear: number; lastYear: number; growth: number | null };
  };
  customers: {
    monthly: CustomerMonth[];
    totalCustomers: number;
    cohorts: { currentQuarter: string; maxOffset: number; rows: CohortRow[] };
  };
  recurring: { months: string[]; customerCount: number; monthlyEstimate: number; annualEstimate: number; shareOfRevenue: number | null };
  runway: {
    status: "growing" | "burning" | "no_data";
    reason?: string;
    cashBalance: number;
    avgMonthlyNet: number;
    /** 可以撐幾個月；現金持續增加或資料不足時是 null */
    months: number | null;
    basis: CashMonthRow[];
  };
  concentration: {
    fromMonth: string; toMonth: string; totalRevenue: number; customerCount: number;
    top5Share: number | null;
    top: Array<{ customerId: number; name: string; amount: number; share: number | null }>;
  };
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const money = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const rate = (n: number) => Math.round(n * 10000) / 10000;

export const monthIndex = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
export const monthFromIndex = (index: number): string => `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
export const addMonths = (month: string, delta: number): string => monthFromIndex(monthIndex(month) + delta);
/** 以 endMonth 為最後一個月，往回共 count 個月（由舊到新） */
export const monthList = (endMonth: string, count: number): string[] => Array.from({ length: count }, (_, i) => addMonths(endMonth, i - count + 1));
export const quarterIndex = (month: string): number => Math.floor(monthIndex(month) / 3);
export const quarterLabel = (qIndex: number): string => `${Math.floor(qIndex / 4)} Q${(qIndex % 4) + 1}`;

/** 成長率：(本期 − 基期) ÷ 基期；基期沒有營收（0 或負數）就算不出來 */
export function growthRate(current: number, base: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(base) || base <= 0) return null;
  return rate((current - base) / base);
}

/** 月份參數：沒給用 24；必須是 3 到 60 的整數 */
export function parseMonthsParam(raw: unknown): { ok: true; months: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, months: 24 };
  const n = Number(raw);
  if (typeof raw !== "string" || !/^\d{1,3}$/.test(raw) || !Number.isInteger(n) || n < 3 || n > 60) {
    return { ok: false, error: "months 必須是 3 到 60 的整數" };
  }
  return { ok: true, months: n };
}

/** 去年的同一天（2/29 對到 2/28） */
export function sameDayLastYear(date: string): string {
  const year = Number(date.slice(0, 4)) - 1;
  const md = date.slice(5);
  return `${year}-${md === "02-29" ? "02-28" : md}`;
}

export function computeGrowth(input: GrowthInput): GrowthResult {
  const currentMonth = input.today.slice(0, 7);
  const months = monthList(currentMonth, input.months);
  const rows = input.customerMonths.filter(r => MONTH_RE.test(r.month) && r.month <= currentMonth);

  // ── 每月營收 ──
  const revenueByMonth = new Map<string, { revenue: number; orders: number }>();
  // 每個客戶買過的月份（由舊到新）與名稱
  const customerMonths = new Map<number, Map<string, number>>();
  const customerName = new Map<number, string>();
  for (const r of rows) {
    const m = revenueByMonth.get(r.month) ?? { revenue: 0, orders: 0 };
    m.revenue += Number(r.amount) || 0;
    m.orders += Number(r.orders) || 0;
    revenueByMonth.set(r.month, m);
    const cm = customerMonths.get(r.customerId) ?? new Map<string, number>();
    cm.set(r.month, (cm.get(r.month) ?? 0) + (Number(r.amount) || 0));
    customerMonths.set(r.customerId, cm);
    customerName.set(r.customerId, r.name);
  }
  const revenueOf = (m: string) => revenueByMonth.get(m)?.revenue ?? 0;
  const revenueMonthly: RevenueMonth[] = months.map(m => {
    const revenue = revenueOf(m), lastYear = revenueOf(addMonths(m, -12));
    return {
      month: m, revenue: money(revenue), orders: revenueByMonth.get(m)?.orders ?? 0,
      mom: growthRate(revenue, revenueOf(addMonths(m, -1))), yoy: growthRate(revenue, lastYear),
      lastYearRevenue: money(lastYear), partial: m === currentMonth,
    };
  });

  // ── 客戶：新客、活躍、回購 ──
  const firstMonth = new Map<number, string>();
  for (const [id, cm] of customerMonths) firstMonth.set(id, [...cm.keys()].sort()[0]);
  const perMonth = new Map<string, { active: number; fresh: number }>();
  for (const [id, cm] of customerMonths) {
    const first = firstMonth.get(id)!;
    for (const m of cm.keys()) {
      const b = perMonth.get(m) ?? { active: 0, fresh: 0 };
      b.active++;
      if (m === first) b.fresh++;
      perMonth.set(m, b);
    }
  }
  const customerMonthly: CustomerMonth[] = months.map(m => {
    const b = perMonth.get(m) ?? { active: 0, fresh: 0 };
    const returning = b.active - b.fresh;
    return { month: m, newCustomers: b.fresh, activeCustomers: b.active, returningCustomers: returning, repeatRate: b.active > 0 ? rate(returning / b.active) : null, partial: m === currentMonth };
  });

  // ── 同期客戶留存（依第一次下單的季度）──
  const currentQ = quarterIndex(currentMonth);
  const firstQ = quarterIndex(months[0]);
  const cohortRows: CohortRow[] = [];
  let maxOffset = 0;
  for (let q = firstQ; q <= currentQ; q++) {
    const members = [...firstMonth.entries()].filter(([, m]) => quarterIndex(m) === q).map(([id]) => id);
    if (members.length === 0) continue;
    const offsets = Math.min(currentQ - q, 8);
    maxOffset = Math.max(maxOffset, offsets);
    const retention: Array<number | null> = [];
    for (let k = 0; k <= offsets; k++) {
      const active = members.filter(id => [...customerMonths.get(id)!.keys()].some(m => quarterIndex(m) === q + k)).length;
      retention.push(rate(active / members.length));
    }
    cohortRows.push({ quarter: quarterLabel(q), size: members.length, retention });
  }

  // ── 經常性收入估計：最近 3 個完整月份每個月都有下單的客戶 ──
  const last3 = [addMonths(currentMonth, -3), addMonths(currentMonth, -2), addMonths(currentMonth, -1)];
  let steadyCount = 0, steadyRevenue = 0;
  for (const cm of customerMonths.values()) {
    if (!last3.every(m => cm.has(m))) continue;
    steadyCount++;
    steadyRevenue += last3.reduce((s, m) => s + (cm.get(m) ?? 0), 0);
  }
  const last3Revenue = last3.reduce((s, m) => s + revenueOf(m), 0);
  const monthlyEstimate = money(steadyRevenue / 3);

  // ── 現金可撐幾個月 ──
  const cashNet = new Map<string, number>();
  let movement = 0;
  for (const r of input.cash.monthlyNet) {
    if (!MONTH_RE.test(r.month) || r.month > currentMonth) continue;
    cashNet.set(r.month, (cashNet.get(r.month) ?? 0) + (Number(r.net) || 0));
    movement += Number(r.net) || 0;
  }
  const cashBalance = money((Number(input.cash.openingBalance) || 0) + movement);
  const basis = last3.map(m => ({ month: m, net: money(cashNet.get(m) ?? 0) }));
  const avgMonthlyNet = money(basis.reduce((s, b) => s + b.net, 0) / 3);
  let runway: GrowthResult["runway"];
  if (input.cash.accountCount === 0) {
    runway = { status: "no_data", reason: "科目表裡找不到現金或銀行存款科目", cashBalance, avgMonthlyNet, months: null, basis };
  } else if (last3.every(m => !cashNet.has(m))) {
    runway = { status: "no_data", reason: "最近 3 個完整月份沒有任何現金或銀行存款的進出紀錄", cashBalance, avgMonthlyNet, months: null, basis };
  } else if (avgMonthlyNet >= 0) {
    runway = { status: "growing", cashBalance, avgMonthlyNet, months: null, basis };
  } else {
    runway = { status: "burning", cashBalance, avgMonthlyNet, months: cashBalance > 0 ? Math.round((cashBalance / -avgMonthlyNet) * 10) / 10 : 0, basis };
  }

  // ── 前 5 大客戶佔比（最近 12 個月，含本月）──
  const last12 = new Set(monthList(currentMonth, 12));
  const byCustomer: Array<{ customerId: number; name: string; amount: number }> = [];
  for (const [id, cm] of customerMonths) {
    let amount = 0, any = false;
    for (const [m, a] of cm) if (last12.has(m)) { amount += a; any = true; }
    if (any) byCustomer.push({ customerId: id, name: customerName.get(id) ?? "", amount });
  }
  byCustomer.sort((a, b) => b.amount - a.amount || a.customerId - b.customerId);
  const total12 = byCustomer.reduce((s, c) => s + c.amount, 0);
  const top = byCustomer.slice(0, 5);
  const share = (amount: number) => (total12 > 0 ? rate(amount / total12) : null);

  return {
    asOf: input.today,
    months: input.months,
    currentMonth,
    revenue: {
      monthly: revenueMonthly,
      ytd: {
        year: Number(input.today.slice(0, 4)), through: input.today,
        thisYear: money(input.ytd.thisYear), lastYear: money(input.ytd.lastYear),
        growth: growthRate(Number(input.ytd.thisYear) || 0, Number(input.ytd.lastYear) || 0),
      },
    },
    customers: {
      monthly: customerMonthly,
      totalCustomers: customerMonths.size,
      cohorts: { currentQuarter: quarterLabel(currentQ), maxOffset, rows: cohortRows },
    },
    recurring: {
      months: last3, customerCount: steadyCount, monthlyEstimate, annualEstimate: money(monthlyEstimate * 12),
      shareOfRevenue: last3Revenue > 0 ? rate(steadyRevenue / last3Revenue) : null,
    },
    runway,
    concentration: {
      fromMonth: addMonths(currentMonth, -11), toMonth: currentMonth, totalRevenue: money(total12), customerCount: byCustomer.length,
      top5Share: share(top.reduce((s, c) => s + c.amount, 0)),
      top: top.map(c => ({ customerId: c.customerId, name: c.name, amount: money(c.amount), share: share(c.amount) })),
    },
  };
}
