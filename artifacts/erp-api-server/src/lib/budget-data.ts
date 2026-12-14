/**
 * 預算資料讀取：預算頁（/budgets）和「預算 vs 實際」報表共用同一套，兩邊數字才會一致。
 * 計算在 budget-dimensions.ts（純函式）。
 */
import { db, accountsTable, budgetsTable, departmentsTable, projectsTable } from "@workspace/erp-db";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { dimensionEntryFilter } from "./dimension-pnl";
import { todayTaipei } from "./inventory-journal";
import { buildBudgetRows, budgetTotals, monthlyComparison, parseBudgetScope, rollupByGroup, throughMonthFor, type ActualCell, type BudgetScope } from "./budget-dimensions";

/** budgets 資料表上，這個範圍的條件 */
export function budgetScopeWhere(scope: BudgetScope): SQL {
  if (scope.kind === "department") return and(eq(budgetsTable.departmentId, scope.departmentId), isNull(budgetsTable.projectId))!;
  if (scope.kind === "project") return and(eq(budgetsTable.projectId, scope.projectId), isNull(budgetsTable.departmentId))!;
  return and(isNull(budgetsTable.departmentId), isNull(budgetsTable.projectId))!;
}

/** 寫入 budgets 時要帶的欄位 */
export const budgetScopeColumns = (scope: BudgetScope) => ({
  departmentId: scope.kind === "department" ? scope.departmentId : null,
  projectId: scope.kind === "project" ? scope.projectId : null,
});

/** 範圍的名稱；找不到那個部門或專案回 null */
export async function budgetScopeName(scope: BudgetScope): Promise<string | null> {
  if (scope.kind === "company") return "全公司";
  if (scope.kind === "department") {
    const [row] = await db.select({ name: departmentsTable.name }).from(departmentsTable).where(eq(departmentsTable.id, scope.departmentId));
    return row?.name ?? null;
  }
  const [row] = await db.select({ name: projectsTable.name }).from(projectsTable).where(eq(projectsTable.id, scope.projectId));
  return row?.name ?? null;
}

/** 可以設預算的收入、費用明細科目 */
export function loadBudgetAccounts() {
  return db.select({ id: accountsTable.id, accountNumber: accountsTable.accountNumber, accountName: accountsTable.accountName, accountType: accountsTable.accountType, parentAccountId: accountsTable.parentAccountId })
    .from(accountsTable).where(and(eq(accountsTable.isGroup, false), inArray(accountsTable.accountType, ["Income", "Expense"]))).orderBy(accountsTable.accountNumber);
}

/**
 * 一個年度、一個範圍，每個科目每個月的預算與實際。
 * 實際只算已過帳分錄；部門、專案的歸屬和部門／專案損益（dimension-pnl.ts）同一套：
 * 部門 = 分錄自己掛那個部門，或分錄的專案屬於那個部門；專案 = 分錄掛那個專案。
 */
export async function loadBudgetComparison(year: number, scope: BudgetScope, includeEmpty = false) {
  const dimension = scope.kind === "department" ? sql`AND ${dimensionEntryFilter({ departmentId: scope.departmentId })}`
    : scope.kind === "project" ? sql`AND ${dimensionEntryFilter({ projectId: scope.projectId })}` : sql``;
  const [accounts, budgets, actualResult] = await Promise.all([
    loadBudgetAccounts(),
    db.select({ accountId: budgetsTable.accountId, month: budgetsTable.month, amount: budgetsTable.amount })
      .from(budgetsTable).where(and(eq(budgetsTable.fiscalYear, year), budgetScopeWhere(scope))),
    db.execute(sql`
      SELECT (l->>'accountId')::int AS "accountId", substring(je.entry_date from 6 for 2)::int AS month,
             COALESCE(SUM((l->>'debit')::numeric), 0)::float AS debit, COALESCE(SUM((l->>'credit')::numeric), 0)::float AS credit
      FROM journal_entries je, jsonb_array_elements(je.lines) l
      WHERE je.status <> 'Draft' AND je.entry_date >= ${`${year}-01-01`} AND je.entry_date <= ${`${year}-12-31`} AND (l->>'accountId') IS NOT NULL
        ${dimension}
      GROUP BY 1, 2`),
  ]);
  const actualRows = ((actualResult as any).rows ?? actualResult) as ActualCell[];
  const throughMonth = throughMonthFor(year, todayTaipei());
  const rows = buildBudgetRows(accounts, budgets, actualRows, throughMonth, includeEmpty);
  return { year, throughMonth, rows, totals: budgetTotals(rows) };
}

/** 範圍下拉選單要用的部門、專案，以及這個年度哪些範圍已經有預算 */
export async function loadBudgetScopes(year: number | null) {
  const [departments, projects, budgeted] = await Promise.all([
    db.select({ id: departmentsTable.id, name: departmentsTable.name, isActive: departmentsTable.isActive }).from(departmentsTable).orderBy(departmentsTable.name),
    db.select({ id: projectsTable.id, name: projectsTable.name, departmentId: projectsTable.departmentId, isActive: projectsTable.isActive }).from(projectsTable).orderBy(projectsTable.name),
    year === null ? Promise.resolve([]) : db.select({ departmentId: budgetsTable.departmentId, projectId: budgetsTable.projectId, annualBudget: sql<number>`COALESCE(SUM(${budgetsTable.amount}), 0)::float` })
      .from(budgetsTable).where(eq(budgetsTable.fiscalYear, year)).groupBy(budgetsTable.departmentId, budgetsTable.projectId),
  ]);
  return { departments, projects, budgeted };
}

/** 上層科目的名稱（報表依科目群組小計用） */
export async function loadAccountGroupNames(ids: number[]) {
  const names = new Map<number, { accountNumber: string; accountName: string }>();
  if (ids.length === 0) return names;
  const groups = await db.select({ id: accountsTable.id, accountNumber: accountsTable.accountNumber, accountName: accountsTable.accountName }).from(accountsTable).where(inArray(accountsTable.id, ids));
  for (const g of groups) names.set(g.id, { accountNumber: g.accountNumber, accountName: g.accountName });
  return names;
}

/**
 * 「預算 vs 實際」報表的每月版：一個年度、一個範圍（全公司／部門／專案），
 * 費用和收入各 12 個月加累計的預算、實際、差異、使用率，再附每個科目與科目群組的明細。
 */
export async function loadBudgetMonthlyReport(query: { year?: unknown; departmentId?: unknown; projectId?: unknown }): Promise<{ status: number; body: Record<string, unknown> }> {
  const year = Number(query.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { status: 400, body: { error: "年度格式不正確" } };
  const scope = parseBudgetScope(query);
  if ("error" in scope) return { status: 400, body: { error: scope.error } };
  const [scopeName, data, options] = await Promise.all([budgetScopeName(scope), loadBudgetComparison(year, scope), loadBudgetScopes(year)]);
  if (scopeName === null) return { status: 400, body: { error: scope.kind === "department" ? "找不到這個部門" : "找不到這個專案" } };
  const groupNames = await loadAccountGroupNames(Array.from(new Set(data.rows.map(r => r.parentAccountId).filter((id): id is number => id != null))));
  return {
    status: 200,
    body: {
      mode: "monthly", ...data,
      scope: { ...scope, name: scopeName },
      expense: monthlyComparison(data.rows, "Expense"),
      income: monthlyComparison(data.rows, "Income"),
      groups: rollupByGroup(data.rows, groupNames),
      options,
    },
  };
}
