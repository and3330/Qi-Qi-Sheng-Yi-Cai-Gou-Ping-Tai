/**
 * 分部門、分專案、分月的預算計算（純函式，不碰資料庫，方便測試）。
 * 資料讀取在 budget-data.ts。
 */
import { budgetVariance } from "./finance-extras";

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const zeros = () => Array.from({ length: 12 }, () => 0);

/** 一筆預算屬於誰：全公司、某個部門、或某個專案 */
export type BudgetScope =
  | { kind: "company" }
  | { kind: "department"; departmentId: number }
  | { kind: "project"; projectId: number };

const positiveInt = (value: unknown): number | null => {
  if (value === undefined || value === null || value === "") return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : NaN;
};

/** 從查詢參數或送出的資料看出是哪一個範圍；部門和專案只能擇一 */
export function parseBudgetScope(input: { departmentId?: unknown; projectId?: unknown } | null | undefined): BudgetScope | { error: string } {
  const departmentId = positiveInt(input?.departmentId);
  const projectId = positiveInt(input?.projectId);
  if (Number.isNaN(departmentId)) return { error: "部門格式不正確" };
  if (Number.isNaN(projectId)) return { error: "專案格式不正確" };
  if (departmentId && projectId) return { error: "部門和專案請擇一：一筆預算只能屬於一個部門或一個專案" };
  if (departmentId) return { kind: "department", departmentId };
  if (projectId) return { kind: "project", projectId };
  return { kind: "company" };
}

/** 這一列預算是不是屬於這個範圍（舊資料兩個欄位都空白＝全公司） */
export function inBudgetScope(row: { departmentId?: number | null; projectId?: number | null }, scope: BudgetScope): boolean {
  const departmentId = row.departmentId ?? null, projectId = row.projectId ?? null;
  if (scope.kind === "company") return departmentId === null && projectId === null;
  if (scope.kind === "department") return departmentId === scope.departmentId && projectId === null;
  return projectId === scope.projectId && departmentId === null;
}

/** 累計比較到幾月：過去的年度看整年，今年看到這個月，未來的年度還沒開始 */
export function throughMonthFor(year: number, today: string): number {
  const thisYear = Number(today.slice(0, 4));
  return year < thisYear ? 12 : year > thisYear ? 0 : Number(today.slice(5, 7));
}

export interface BudgetAccount { id: number; accountNumber: string; accountName: string; accountType: string; parentAccountId?: number | null }
export interface BudgetCell { accountId: number; month: number; amount: number | string }
export interface ActualCell { accountId: number; month: number; debit: number; credit: number }

/** 每個科目 12 個月的預算和實際，加上累計與差異。收入科目：貸方減借方；費用科目：借方減貸方。 */
export function buildBudgetRows(accounts: BudgetAccount[], budgets: BudgetCell[], actuals: ActualCell[], throughMonth: number, includeEmpty = false) {
  const budgetBy = new Map<number, number[]>();
  for (const b of budgets) {
    if (b.month < 1 || b.month > 12) continue;
    const months = budgetBy.get(b.accountId) ?? zeros();
    months[b.month - 1] = round2(months[b.month - 1] + Number(b.amount));
    budgetBy.set(b.accountId, months);
  }
  const actualBy = new Map<number, ActualCell[]>();
  for (const a of actuals) {
    const id = Number(a.accountId);
    if (a.month < 1 || a.month > 12) continue;
    actualBy.set(id, [...(actualBy.get(id) ?? []), a]);
  }
  return accounts.map(account => {
    const budget = budgetBy.get(account.id) ?? zeros();
    const actual = zeros();
    for (const a of actualBy.get(account.id) ?? []) {
      actual[a.month - 1] = round2(actual[a.month - 1] + (account.accountType === "Income" ? Number(a.credit) - Number(a.debit) : Number(a.debit) - Number(a.credit)));
    }
    const annualBudget = round2(budget.reduce((s, n) => s + n, 0));
    const ytdBudget = round2(budget.slice(0, throughMonth).reduce((s, n) => s + n, 0));
    const ytdActual = round2(actual.reduce((s, n) => s + n, 0));
    return { ...account, budget, actual, annualBudget, ytdBudget, ytdActual, ...budgetVariance(account.accountType, ytdBudget, ytdActual) };
  }).filter(r => includeEmpty || r.annualBudget !== 0 || r.ytdActual !== 0);
}
export type BudgetRow = ReturnType<typeof buildBudgetRows>[number];

export function budgetTotals(rows: BudgetRow[]) {
  const total = (type: string, key: "annualBudget" | "ytdBudget" | "ytdActual") => round2(rows.filter(r => r.accountType === type).reduce((s, r) => s + r[key], 0));
  const of = (type: string) => ({ annualBudget: total(type, "annualBudget"), ytdBudget: total(type, "ytdBudget"), ytdActual: total(type, "ytdActual") });
  return { income: of("Income"), expense: of("Expense") };
}

export interface MonthLine { month: number; budget: number; actual: number; variance: number; usedPercent: number | null; over: boolean; short: boolean }

/** 把所有科目加起來，看每個月（1–12 月）的預算、實際、差異、使用率；month = 0 那一列是累計 */
export function monthlyComparison(rows: BudgetRow[], accountType: "Income" | "Expense"): { months: MonthLine[]; ytd: MonthLine } {
  const picked = rows.filter(r => r.accountType === accountType);
  const months = Array.from({ length: 12 }, (_, index) => {
    const budget = round2(picked.reduce((s, r) => s + r.budget[index], 0));
    const actual = round2(picked.reduce((s, r) => s + r.actual[index], 0));
    return { month: index + 1, budget, actual, ...budgetVariance(accountType, budget, actual) };
  });
  const budget = round2(picked.reduce((s, r) => s + r.ytdBudget, 0));
  const actual = round2(picked.reduce((s, r) => s + r.ytdActual, 0));
  return { months, ytd: { month: 0, budget, actual, ...budgetVariance(accountType, budget, actual) } };
}

/** 依上層科目（科目群組）小計；沒有上層的科目歸在「其他」 */
export function rollupByGroup(rows: BudgetRow[], groupNames: Map<number, { accountNumber: string; accountName: string }>) {
  const groups = new Map<string, { groupId: number | null; accountNumber: string; accountName: string; accountType: string; accountIds: number[]; budget: number[]; actual: number[] }>();
  for (const row of rows) {
    const parent = row.parentAccountId != null ? groupNames.get(row.parentAccountId) : undefined;
    const groupId = parent ? row.parentAccountId! : null;
    const key = `${row.accountType}:${groupId ?? 0}`;
    const group = groups.get(key) ?? { groupId, accountNumber: parent?.accountNumber ?? "", accountName: parent?.accountName ?? "其他", accountType: row.accountType, accountIds: [], budget: zeros(), actual: zeros() };
    group.accountIds.push(row.id);
    row.budget.forEach((n, i) => { group.budget[i] = round2(group.budget[i] + n); });
    row.actual.forEach((n, i) => { group.actual[i] = round2(group.actual[i] + n); });
    groups.set(key, group);
  }
  return Array.from(groups.values()).map(group => {
    const members = rows.filter(r => group.accountIds.includes(r.id));
    const annualBudget = round2(group.budget.reduce((s, n) => s + n, 0));
    const ytdBudget = round2(members.reduce((s, r) => s + r.ytdBudget, 0));
    const ytdActual = round2(members.reduce((s, r) => s + r.ytdActual, 0));
    return { ...group, annualBudget, ytdBudget, ytdActual, ...budgetVariance(group.accountType, ytdBudget, ytdActual) };
  }).sort((a, b) => {
    // 費用在前、收入在後；同一類依科目編號，「其他」排最後
    if (a.accountType !== b.accountType) return a.accountType < b.accountType ? -1 : 1;
    if ((a.groupId === null) !== (b.groupId === null)) return a.groupId === null ? 1 : -1;
    return a.accountNumber < b.accountNumber ? -1 : a.accountNumber > b.accountNumber ? 1 : 0;
  });
}

/**
 * 用一組 12 個月的數字（去年實際或去年預算）當今年預算的底稿。
 * 負數（例如沖回、退款多於收入）當作 0；adjustPercent 可整體加減幾 %；金額取到整數元。
 */
export function budgetFromHistory(months: number[], adjustPercent = 0): number[] {
  const factor = 1 + (Number.isFinite(adjustPercent) ? adjustPercent : 0) / 100;
  return Array.from({ length: 12 }, (_, index) => Math.max(0, Math.round((Number(months[index]) || 0) * factor)));
}

/** 整批帶入時，哪些科目要寫入：來源整年是 0 的不寫；已經有預算的，除非勾了覆蓋否則跳過 */
export function planBudgetCopy(source: Array<{ accountId: number; months: number[] }>, alreadyBudgeted: Set<number>, options: { adjustPercent?: number; overwrite?: boolean } = {}) {
  const write: Array<{ accountId: number; months: number[] }> = [];
  let skipped = 0;
  for (const item of source) {
    const months = budgetFromHistory(item.months, options.adjustPercent ?? 0);
    if (months.every(n => n === 0)) continue;
    if (alreadyBudgeted.has(item.accountId) && !options.overwrite) { skipped += 1; continue; }
    write.push({ accountId: item.accountId, months });
  }
  return { write, skipped, total: round2(write.reduce((s, w) => s + w.months.reduce((a, n) => a + n, 0), 0)) };
}
