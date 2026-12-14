import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { AlertTriangle, ChevronDown, ChevronRight, Printer } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ExportMenu } from "@/components/shared/export-menu";
import { AccountDrillDialog, DrillAmount, type DrillTarget } from "@/components/shared/account-drill";
import { useAutoReloadKey } from "@/lib/auto-refresh";
import { call, money, selectClass } from "@/lib/call";
import { cn } from "@/lib/utils";
import type { ExportOptions } from "@/lib/export-utils";

type Kind = "Income" | "Expense";
interface Line { month: number; budget: number; actual: number; variance: number; usedPercent: number | null; over: boolean; short: boolean }
interface Compared { annualBudget: number; ytdBudget: number; ytdActual: number; variance: number; usedPercent: number | null; over: boolean; short: boolean; budget: number[]; actual: number[] }
interface AccountRow extends Compared { id: number; accountNumber: string; accountName: string; accountType: Kind }
interface GroupRow extends Compared { groupId: number | null; accountNumber: string; accountName: string; accountType: Kind; accountIds: number[] }
interface Monthly {
  year: number; throughMonth: number;
  scope: { kind: "company" | "department" | "project"; name: string };
  expense: { months: Line[]; ytd: Line }; income: { months: Line[]; ytd: Line };
  rows: AccountRow[]; groups: GroupRow[];
  totals: Record<"income" | "expense", { annualBudget: number; ytdBudget: number; ytdActual: number }>;
  options: {
    departments: Array<{ id: number; name: string; isActive: boolean }>;
    projects: Array<{ id: number; name: string; isActive: boolean }>;
    budgeted: Array<{ departmentId: number | null; projectId: number | null }>;
  };
}

const scopeIds = (scope: string) => scope.startsWith("d:") ? { departmentId: Number(scope.slice(2)) } : scope.startsWith("p:") ? { projectId: Number(scope.slice(2)) } : {};
const scopeQuery = (scope: string) => scope.startsWith("d:") ? `&departmentId=${scope.slice(2)}` : scope.startsWith("p:") ? `&projectId=${scope.slice(2)}` : "";
const monthRange = (year: number, month: number) => {
  const mm = String(month).padStart(2, "0");
  return { startDate: `${year}-${mm}-01`, endDate: `${year}-${mm}-${String(new Date(year, month, 0).getDate()).padStart(2, "0")}` };
};
const bad = "text-red-600 dark:text-red-400";
const good = "text-green-700 dark:text-green-400";

/** 差多少，用白話講：費用看「超支／還剩」，收入看「還差／多出」 */
function diffText(kind: Kind, line: { budget: number; variance: number }): { text: string; className: string } {
  if (!(line.budget > 0)) return { text: "未設預算", className: "text-muted-foreground" };
  if (Math.abs(line.variance) < 0.005) return { text: "剛好", className: "text-muted-foreground" };
  if (kind === "Expense") return line.variance > 0 ? { text: `超支 ${money(line.variance)}`, className: bad } : { text: `還剩 ${money(-line.variance)}`, className: good };
  return line.variance < 0 ? { text: `還差 ${money(-line.variance)}`, className: bad } : { text: `多出 ${money(line.variance)}`, className: good };
}
const percentText = (line: { usedPercent: number | null }) => line.usedPercent === null ? "—" : `${line.usedPercent}%`;

function UsageBar({ kind, line, label }: { kind: Kind; line: { usedPercent: number | null; over: boolean }; label: string }) {
  if (line.usedPercent === null) return null;
  return (
    <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={line.usedPercent} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={cn("h-full rounded-full", line.over ? "bg-red-500" : kind === "Income" ? "bg-green-600" : "bg-primary")} style={{ width: `${Math.max(0, Math.min(line.usedPercent, 100))}%` }} />
    </div>
  );
}

/** 每月版：一個年度、一個範圍（全公司／部門／專案），每個月和累計的預算、實際、差異、使用率 */
export function BudgetMonthlyView() {
  const reloadKey = useAutoReloadKey();
  const [year, setYear] = useState(new Date().getFullYear());
  const [scope, setScope] = useState("company");
  const [open, setOpen] = useState<number | null>(null);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const validYear = Number.isInteger(year) && year >= 2000 && year <= 2100;
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["/reports/budget-vs-actual", "monthly", year, scope, reloadKey], enabled: validYear,
    queryFn: () => call<Monthly>(`reports/budget-vs-actual?year=${year}${scopeQuery(scope)}`),
    placeholderData: previous => previous,
  });

  const budgetedKeys = new Set((data?.options.budgeted || []).map(b => b.departmentId ? `d:${b.departmentId}` : b.projectId ? `p:${b.projectId}` : "company"));
  const mark = (key: string) => budgetedKeys.has(key) ? "（已設預算）" : "";
  const scopeName = data?.scope.name ?? "全公司";
  const through = data?.throughMonth ?? 0;
  const hasBudget = !!data && (data.totals.expense.annualBudget > 0 || data.totals.income.annualBudget > 0);
  const scopeNote = scope === "company" ? undefined : `${scope.startsWith("d:") ? "部門" : "專案"}：${scopeName}`;

  const drillMonth = (kind: Kind, month: number) => data && setDrill({
    title: `${scopeName} ${data.year} 年 ${month} 月${kind === "Expense" ? "費用" : "收入"}實際`, accountTypes: [kind], ...scopeIds(scope), note: scopeNote, ...monthRange(data.year, month),
  });
  const drillYear = (kind: Kind, title: string, accountIds?: number[]) => data && setDrill({
    title, ...(accountIds ? { accountIds } : { accountTypes: [kind] }), ...scopeIds(scope), note: scopeNote, startDate: `${data.year}-01-01`, endDate: `${data.year}-12-31`,
  });

  const buildExport = (): ExportOptions => {
    if (!data) return { title: "", subtitle: "", fileName: "", headers: [], columnKeys: [], rows: [] };
    const line = (label: string, e: Line, i: Line) => ({
      month: label, expenseBudget: e.budget, expenseActual: e.actual, expenseVariance: e.variance, expenseUsed: e.usedPercent === null ? "" : `${e.usedPercent}%`,
      incomeBudget: i.budget, incomeActual: i.actual, incomeVariance: i.variance, incomeUsed: i.usedPercent === null ? "" : `${i.usedPercent}%`,
    });
    return {
      title: "預算 vs 實際（每月）", subtitle: `${scopeName}・${data.year} 年・累計到 ${through} 月`, fileName: `預算vs實際_${scopeName}_${data.year}`,
      headers: ["月份", "費用預算", "費用實際", "費用差異（實際−預算）", "費用使用率", "收入預算", "收入實際", "收入差異（實際−預算）", "收入達成率"],
      columnKeys: ["month", "expenseBudget", "expenseActual", "expenseVariance", "expenseUsed", "incomeBudget", "incomeActual", "incomeVariance", "incomeUsed"],
      rows: [...data.expense.months.map((e, index) => line(`${e.month} 月`, e, data.income.months[index])), line(`累計到 ${through} 月`, data.expense.ytd, data.income.ytd)],
    };
  };

  const kinds: Array<{ kind: Kind; label: string; usedLabel: string; block: Monthly["expense"] | undefined; annual: number }> = [
    { kind: "Expense", label: "費用", usedLabel: "使用率", block: data?.expense, annual: data?.totals.expense.annualBudget ?? 0 },
    { kind: "Income", label: "收入", usedLabel: "達成率", block: data?.income, annual: data?.totals.income.annualBudget ?? 0 },
  ];

  return (
    <div className="space-y-4 md:space-y-6">
      <Card>
        <CardContent className="py-4">
          <div className="flex flex-wrap items-end gap-3">
            <div><Label htmlFor="bva-year" className="text-xs">年度</Label><Input id="bva-year" type="number" inputMode="numeric" className="w-28" value={year || ""} onChange={e => setYear(Number(e.target.value))} /></div>
            <div className="min-w-0 flex-1 basis-48 sm:max-w-xs">
              <Label htmlFor="bva-scope" className="text-xs">看誰的預算</Label>
              <select id="bva-scope" className={cn(selectClass, "h-11 md:h-10")} value={scope} onChange={e => { setScope(e.target.value); setOpen(null); }}>
                <option value="company">全公司{mark("company")}</option>
                {(data?.options.departments.length ?? 0) > 0 && <optgroup label="部門">
                  {data!.options.departments.filter(d => d.isActive || budgetedKeys.has(`d:${d.id}`) || scope === `d:${d.id}`).map(d => <option key={d.id} value={`d:${d.id}`}>{d.name}{mark(`d:${d.id}`)}</option>)}
                </optgroup>}
                {(data?.options.projects.length ?? 0) > 0 && <optgroup label="專案">
                  {data!.options.projects.filter(p => p.isActive || budgetedKeys.has(`p:${p.id}`) || scope === `p:${p.id}`).map(p => <option key={p.id} value={`p:${p.id}`}>{p.name}{mark(`p:${p.id}`)}</option>)}
                </optgroup>}
              </select>
            </div>
            {data && <div className="flex gap-2 print:hidden">
              <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => window.print()}><Printer className="h-4 w-4 mr-1" />列印</Button>
              <ExportMenu getExportOptions={buildExport} />
            </div>}
          </div>
        </CardContent>
      </Card>

      {isLoading && <Card><CardContent className="py-12 text-center text-muted-foreground">載入中…</CardContent></Card>}
      {isError && <Card><CardContent className="py-8 text-center text-red-600">讀不到報表：{error instanceof Error ? error.message : "請稍後再試"}</CardContent></Card>}

      {data && !hasBudget && (
        <Card className="border-amber-200 bg-amber-50">
          <CardContent className="py-3 flex items-start gap-2 text-amber-800 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>「{scopeName}」{data.year} 年還沒有設每個月的預算，下面只看得到實際入帳。<Link href="/accounting/budgets" className="underline underline-offset-2 font-medium">到「預算」頁設定</Link>（可以一次帶入去年的數字）。</span>
          </CardContent>
        </Card>
      )}

      {data && (
        <div className="grid gap-3 md:grid-cols-2">
          {kinds.map(({ kind, label, usedLabel, block, annual }) => block && (
            <Card key={kind}>
              <CardContent className="space-y-2 p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{label}・累計到 {through} 月</span>
                  <span className="text-xs text-muted-foreground">全年預算 {money(annual)}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-2xl font-bold"><DrillAmount onClick={() => drillYear(kind, `${scopeName} ${data.year} 年${label}實際`)}>{money(block.ytd.actual)}</DrillAmount></span>
                  <span className="text-sm text-muted-foreground">預算 {block.ytd.budget > 0 ? money(block.ytd.budget) : "未設"}</span>
                </div>
                <UsageBar kind={kind} line={block.ytd} label={`${label}${usedLabel}`} />
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className={diffText(kind, block.ytd).className}>{diffText(kind, block.ytd).text}</span>
                  <span className="text-muted-foreground">{usedLabel} {percentText(block.ytd)}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {data && (
        <Card>
          <CardHeader className="py-3 border-b">
            <CardTitle className="text-lg">每個月的預算和實際<span className="text-sm font-normal text-muted-foreground ml-2">{scopeName}・{data.year} 年</span></CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {/* 表格比手機寬：只在這個框裡左右滑，月份欄固定在左邊 */}
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="每個月的預算和實際（可左右滑動）">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className="sticky left-0 z-10 bg-muted px-3 py-2 text-left font-semibold" rowSpan={2}>月份</th>
                    <th className="border-b px-3 py-1.5 text-center font-semibold" colSpan={4}>費用</th>
                    <th className="border-b border-l px-3 py-1.5 text-center font-semibold" colSpan={4}>收入</th>
                  </tr>
                  <tr className="border-b bg-muted/40 text-xs">
                    {kinds.map(({ kind, usedLabel }) => [
                      <th key={`${kind}-b`} className={cn("px-3 py-1.5 text-right font-semibold", kind === "Income" && "border-l")}>預算</th>,
                      <th key={`${kind}-a`} className="px-3 py-1.5 text-right font-semibold">實際</th>,
                      <th key={`${kind}-d`} className="px-3 py-1.5 text-right font-semibold">差多少</th>,
                      <th key={`${kind}-u`} className="px-3 py-1.5 text-right font-semibold">{usedLabel}</th>,
                    ])}
                  </tr>
                </thead>
                <tbody>
                  {data.expense.months.map((_, index) => {
                    const month = index + 1;
                    const future = month > through;
                    return (
                      <tr key={month} className={cn("border-b", future && "text-muted-foreground")}>
                        <th scope="row" className="sticky left-0 z-10 bg-background px-3 py-2.5 text-left font-medium whitespace-nowrap">{month} 月{future && <span className="ml-1 text-xs font-normal">（還沒到）</span>}</th>
                        {kinds.map(({ kind, block }) => {
                          const line = block!.months[index];
                          const diff = future && line.actual === 0 ? { text: "—", className: "text-muted-foreground" } : diffText(kind, line);
                          return [
                            <td key={`${kind}-b`} className={cn("px-3 py-2.5 text-right font-mono", kind === "Income" && "border-l")}>{line.budget > 0 ? money(line.budget) : "—"}</td>,
                            <td key={`${kind}-a`} className="px-3 py-2.5 text-right font-mono">{line.actual !== 0 ? <DrillAmount onClick={() => drillMonth(kind, month)}>{money(line.actual)}</DrillAmount> : "—"}</td>,
                            <td key={`${kind}-d`} className={cn("px-3 py-2.5 text-right whitespace-nowrap", diff.className)}>{diff.text}</td>,
                            <td key={`${kind}-u`} className={cn("px-3 py-2.5 text-right font-mono", line.over && bad)}>{percentText(line)}</td>,
                          ];
                        })}
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 bg-muted/60 font-bold">
                    <th scope="row" className="sticky left-0 z-10 bg-muted px-3 py-2.5 text-left whitespace-nowrap">累計到 {through} 月</th>
                    {kinds.map(({ kind, block }) => {
                      const line = block!.ytd;
                      const diff = diffText(kind, line);
                      return [
                        <td key={`${kind}-b`} className={cn("px-3 py-2.5 text-right font-mono", kind === "Income" && "border-l")}>{line.budget > 0 ? money(line.budget) : "—"}</td>,
                        <td key={`${kind}-a`} className="px-3 py-2.5 text-right font-mono">{money(line.actual)}</td>,
                        <td key={`${kind}-d`} className={cn("px-3 py-2.5 text-right whitespace-nowrap", diff.className)}>{diff.text}</td>,
                        <td key={`${kind}-u`} className={cn("px-3 py-2.5 text-right font-mono", line.over && bad)}>{percentText(line)}</td>,
                      ];
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              實際只算已過帳的分錄。{scope.startsWith("d:") ? "部門的實際包含掛這個部門的分錄，以及這個部門底下專案的分錄。" : scope.startsWith("p:") ? "專案的實際是掛這個專案的分錄。" : ""}「累計」的預算算到 {through} 月為止。
            </p>
          </CardContent>
        </Card>
      )}

      {data && data.groups.length > 0 && (
        <Card>
          <CardHeader className="py-3 border-b">
            <CardTitle className="text-lg">各科目<span className="text-sm font-normal text-muted-foreground ml-2">累計到 {through} 月・點科目看 12 個月</span></CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {data.groups.map(group => {
              const kindLabel = group.accountType === "Expense" ? "費用" : "收入";
              const groupDiff = diffText(group.accountType, { budget: group.ytdBudget, variance: group.variance });
              return (
                <section key={`${group.accountType}-${group.groupId ?? 0}`} className="border-b last:border-b-0">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-muted/40 px-4 py-2.5">
                    <span className="font-semibold">{kindLabel}・{group.accountName}{group.accountNumber && <span className="ml-2 text-xs font-normal text-muted-foreground">{group.accountNumber}</span>}</span>
                    <span className="text-sm">
                      <DrillAmount onClick={() => drillYear(group.accountType, `${scopeName} ${group.accountName}`, group.accountIds)}>{money(group.ytdActual)}</DrillAmount>
                      <span className="text-muted-foreground">／{group.ytdBudget > 0 ? money(group.ytdBudget) : "未設預算"}</span>
                      {group.ytdBudget > 0 && <span className={cn("ml-2", groupDiff.className)}>{percentText(group)}・{groupDiff.text}</span>}
                    </span>
                  </div>
                  <ul className="divide-y">
                    {data.rows.filter(r => group.accountIds.includes(r.id)).map(row => {
                      const diff = diffText(row.accountType, { budget: row.ytdBudget, variance: row.variance });
                      const expanded = open === row.id;
                      return (
                        <li key={row.id} className="px-4 py-2">
                          <div className="flex flex-wrap items-center justify-between gap-x-3">
                            <button type="button" className="flex min-h-11 min-w-0 items-center gap-1 text-left" onClick={() => setOpen(expanded ? null : row.id)} aria-expanded={expanded}>
                              {expanded ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                              <span className="font-medium">{row.accountName}</span><span className="ml-1 text-xs text-muted-foreground">{row.accountNumber}</span>
                            </button>
                            <span className="text-sm">
                              <DrillAmount onClick={() => drillYear(row.accountType, `${row.accountNumber} ${row.accountName}`, [row.id])}>{money(row.ytdActual)}</DrillAmount>
                              <span className="text-muted-foreground">／{row.ytdBudget > 0 ? money(row.ytdBudget) : "未設預算"}</span>
                            </span>
                          </div>
                          {row.ytdBudget > 0 && (
                            <div className="mb-1 flex items-center gap-2">
                              <div className="flex-1"><UsageBar kind={row.accountType} line={row} label={`${row.accountName} ${row.accountType === "Expense" ? "使用率" : "達成率"}`} /></div>
                              <span className={cn("text-right text-xs", diff.className)}>{percentText(row)}・{diff.text}</span>
                            </div>
                          )}
                          {expanded && (
                            <div className="my-2 grid grid-cols-3 gap-2 text-xs md:grid-cols-6">
                              {row.budget.map((b, index) => (
                                <div key={index} className="rounded-md bg-muted/50 p-2">
                                  <div className="text-muted-foreground">{index + 1} 月</div>
                                  <div className={cn("font-semibold", row.accountType === "Expense" && b > 0 && row.actual[index] > b && bad)}>
                                    <DrillAmount onClick={() => setDrill({ title: `${row.accountNumber} ${row.accountName}`, accountIds: [row.id], ...scopeIds(scope), note: scopeNote, ...monthRange(data.year, index + 1) })}>{money(row.actual[index])}</DrillAmount>
                                  </div>
                                  <div className="text-muted-foreground">預算 {money(b)}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </CardContent>
        </Card>
      )}

      <AccountDrillDialog target={drill} onClose={() => setDrill(null)} />
    </div>
  );
}
