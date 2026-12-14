import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DocWindow } from "@/components/shared/doc-window";
import { useToast } from "@/hooks/use-toast";
import { CopyPlus, Pencil, Plus } from "lucide-react";
import { call, money, post, selectClass } from "@/lib/call";
import { cn } from "@/lib/utils";
import { AccountDrillDialog, DrillAmount, type DrillTarget } from "@/components/shared/account-drill";

interface Row {
  id: number; accountNumber: string; accountName: string; accountType: "Income" | "Expense";
  budget: number[]; actual: number[]; annualBudget: number; ytdBudget: number; ytdActual: number;
  variance: number; usedPercent: number | null; over: boolean; short: boolean;
}
interface Budgets { year: number; throughMonth: number; rows: Row[]; totals: Record<"income" | "expense", { annualBudget: number; ytdBudget: number; ytdActual: number }> }
interface Account { id: number; accountNumber: string; accountName: string; accountType: string }
interface Scopes {
  departments: Array<{ id: number; name: string; isActive: boolean }>;
  projects: Array<{ id: number; name: string; departmentId: number | null; isActive: boolean }>;
  budgeted: Array<{ departmentId: number | null; projectId: number | null; annualBudget: number }>;
}
interface CopyResult { year: number; sourceYear: number; accounts: number; skipped: number; total: number; written: boolean }

// 範圍：company＝全公司、d:3＝3 號部門、p:5＝5 號專案
const scopeIds = (scope: string) => scope.startsWith("d:") ? { departmentId: Number(scope.slice(2)) } : scope.startsWith("p:") ? { projectId: Number(scope.slice(2)) } : {};
const scopeQuery = (scope: string) => scope.startsWith("d:") ? `&departmentId=${scope.slice(2)}` : scope.startsWith("p:") ? `&projectId=${scope.slice(2)}` : "";
// 手機上按鈕至少 44px 高，好按
const tap = "min-h-11 md:min-h-9";

export default function BudgetsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [year, setYear] = useState(new Date().getFullYear());
  const [scope, setScope] = useState("company");
  const [editing, setEditing] = useState<{ accountId: string; months: string[]; annual: string; locked: boolean } | null>(null);
  const [copying, setCopying] = useState<{ source: "actual" | "budget"; adjustPercent: string; overwrite: boolean } | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [drill, setDrill] = useState<DrillTarget | null>(null);

  const { data, isLoading } = useQuery({ queryKey: ["/budgets", year, scope], queryFn: () => call<Budgets>(`budgets?year=${year}${scopeQuery(scope)}`) });
  const { data: scopes } = useQuery({ queryKey: ["/budgets/scopes", year], queryFn: () => call<Scopes>(`budgets/scopes?year=${year}`), staleTime: 30_000 });
  const { data: accounts = [] } = useQuery({ queryKey: ["/budgets/accounts"], queryFn: () => call<Account[]>("budgets/accounts"), enabled: !!editing, staleTime: 60_000 });
  // 去年同一個範圍每個科目的實際與預算：給「帶入去年」用
  const { data: lastYear, isFetching: lastYearLoading } = useQuery({ queryKey: ["/budgets", year - 1, scope, "all"], queryFn: () => call<Budgets>(`budgets?year=${year - 1}&all=1${scopeQuery(scope)}`), enabled: !!editing, staleTime: 60_000 });
  const copyBody = copying ? { year, ...scopeIds(scope), source: copying.source, adjustPercent: Number(copying.adjustPercent) || 0, overwrite: copying.overwrite } : null;
  const { data: preview, isFetching: previewLoading } = useQuery({
    queryKey: ["/budgets/copy-last-year", copyBody], enabled: !!copyBody,
    // 只試算、不寫入：先讓使用者看會帶入幾個科目、合計多少
    queryFn: () => call<CopyResult>(`budgets/copy-last-year?year=${year}${scopeQuery(scope)}&source=${copyBody!.source}&adjustPercent=${copyBody!.adjustPercent}${copyBody!.overwrite ? "&overwrite=1" : ""}`),
  });

  const budgetedKeys = useMemo(() => new Set((scopes?.budgeted || []).map(b => b.departmentId ? `d:${b.departmentId}` : b.projectId ? `p:${b.projectId}` : "company")), [scopes]);
  const scopeName = scope === "company" ? "全公司"
    : scope.startsWith("d:") ? scopes?.departments.find(d => `d:${d.id}` === scope)?.name ?? "部門"
    : scopes?.projects.find(p => `p:${p.id}` === scope)?.name ?? "專案";
  const mark = (key: string) => budgetedKeys.has(key) ? "（已設預算）" : "";

  // 實際金額點下去看分錄明細：整年，或某一個月（month 從 0 起算）；有選部門或專案就只看那個部門或專案
  const drillActual = (row: Row, month?: number) => {
    const y = data?.year ?? year;
    const mm = String((month ?? 0) + 1).padStart(2, "0");
    setDrill({
      title: `${row.accountNumber} ${row.accountName}`, accountIds: [row.id], ...scopeIds(scope),
      note: scope === "company" ? undefined : `${scope.startsWith("d:") ? "部門" : "專案"}：${scopeName}`,
      startDate: month === undefined ? `${y}-01-01` : `${y}-${mm}-01`,
      endDate: month === undefined ? `${y}-12-31` : `${y}-${mm}-${String(new Date(y, month + 1, 0).getDate()).padStart(2, "0")}`,
    });
  };

  const groups = useMemo(() => [
    { key: "Expense" as const, label: "費用", rows: (data?.rows || []).filter(r => r.accountType === "Expense"), totals: data?.totals.expense },
    { key: "Income" as const, label: "收入", rows: (data?.rows || []).filter(r => r.accountType === "Income"), totals: data?.totals.income },
  ], [data]);

  const openNew = () => setEditing({ accountId: "", months: Array.from({ length: 12 }, () => ""), annual: "", locked: false });
  const openEdit = (row: Row) => setEditing({ accountId: String(row.id), months: row.budget.map(n => n ? String(n) : ""), annual: String(row.annualBudget || ""), locked: true });
  const spread = () => {
    if (!editing) return;
    const total = Math.round((Number(editing.annual) || 0) * 100) / 100;
    const each = Math.floor((total / 12) * 100) / 100;
    const months = Array.from({ length: 12 }, () => String(each));
    months[11] = String(Math.round((total - each * 11) * 100) / 100);
    setEditing({ ...editing, months });
  };
  // 把去年這個科目 12 個月的實際（或預算）填進 12 格；負數當 0、取整數，填完還可以再改
  const fillFromLastYear = (source: "actual" | "budget") => {
    if (!editing) return;
    const row = lastYear?.rows.find(r => String(r.id) === editing.accountId);
    const months = (row ? row[source] : []).map(n => Math.max(0, Math.round(n)));
    const total = months.reduce((s, n) => s + n, 0);
    if (total === 0) { toast({ title: `${year - 1} 年這個科目沒有${source === "actual" ? "入帳金額" : "預算"}可以帶入` }); return; }
    setEditing({ ...editing, months: months.map(n => n ? String(n) : ""), annual: String(total) });
  };
  const monthsTotal = editing ? Math.round(editing.months.reduce((s, n) => s + (Number(n) || 0), 0) * 100) / 100 : 0;
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/budgets"] });
    queryClient.invalidateQueries({ queryKey: ["/budgets/scopes"] });
  };
  const fail = (error: unknown) => toast({ title: "沒有成功", description: error instanceof Error ? error.message : "請稍後再試", variant: "destructive" });
  const save = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await post("budgets", { year, ...scopeIds(scope), accountId: Number(editing.accountId), months: editing.months.map(n => Number(n) || 0) }, "PUT");
      toast({ title: `已儲存${scopeName}的預算` });
      setEditing(null);
      refresh();
    } catch (error) { fail(error); } finally { setSaving(false); }
  };
  const runCopy = async () => {
    if (!copyBody) return;
    setSaving(true);
    try {
      const result = await post<CopyResult>("budgets/copy-last-year", copyBody);
      toast({ title: result.written ? `已帶入 ${result.accounts} 個科目的預算` : "沒有可以帶入的科目", description: result.written ? `全年合計 ${money(result.total)}，每個科目都可以再個別修改` : undefined });
      setCopying(null);
      refresh();
    } catch (error) { fail(error); } finally { setSaving(false); }
  };

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title="預算" description="替每個收入、費用科目設定每個月的預算，可以分部門、分專案，和實際入帳的金額比較"
        action={<div className="flex flex-wrap gap-2">
          <Button variant="outline" className={tap} onClick={() => setCopying({ source: "actual", adjustPercent: "0", overwrite: false })}><CopyPlus className="h-4 w-4 mr-1" />整批帶入去年</Button>
          <Button className={tap} onClick={openNew}><Plus className="h-4 w-4 mr-1" />設定科目預算</Button>
        </div>} />
      <div className="flex flex-wrap items-end gap-2">
        <div><Label htmlFor="budget-year" className="text-xs">年度</Label><Input id="budget-year" type="number" inputMode="numeric" className="w-28" value={year} onChange={e => setYear(Number(e.target.value) || new Date().getFullYear())} /></div>
        <div className="min-w-0 flex-1 basis-48 sm:max-w-xs">
          <Label htmlFor="budget-scope" className="text-xs">這是誰的預算</Label>
          <select id="budget-scope" className={cn(selectClass, "h-11 md:h-10")} value={scope} onChange={e => { setScope(e.target.value); setExpanded(null); }}>
            <option value="company">全公司{mark("company")}</option>
            {(scopes?.departments.length ?? 0) > 0 && <optgroup label="部門">
              {scopes!.departments.filter(d => d.isActive || budgetedKeys.has(`d:${d.id}`) || scope === `d:${d.id}`).map(d => <option key={d.id} value={`d:${d.id}`}>{d.name}{mark(`d:${d.id}`)}</option>)}
            </optgroup>}
            {(scopes?.projects.length ?? 0) > 0 && <optgroup label="專案">
              {scopes!.projects.filter(p => p.isActive || budgetedKeys.has(`p:${p.id}`) || scope === `p:${p.id}`).map(p => <option key={p.id} value={`p:${p.id}`}>{p.name}{mark(`p:${p.id}`)}</option>)}
            </optgroup>}
          </select>
        </div>
        {data && <p className="pb-2 text-sm text-muted-foreground">累計比較到 {data.throughMonth} 月</p>}
      </div>
      <p className="text-sm text-muted-foreground">
        {scope === "company" ? "全公司的預算和全公司的入帳比較。要替某個部門或專案另外設預算，先在上面選那個部門或專案。"
          : scope.startsWith("d:") ? `只看「${scopeName}」的預算和入帳。入帳包含掛在這個部門的分錄，以及這個部門底下專案的分錄。`
          : `只看「${scopeName}」的預算和入帳（掛這個專案的分錄）。`}
        {" "}<Link href="/reports/budget-vs-actual" className="text-primary underline underline-offset-2">看每個月的比較報表</Link>
      </p>

      {isLoading && <Card><CardContent className="p-6 text-center text-muted-foreground">載入中…</CardContent></Card>}
      {data && data.rows.length === 0 && <Card><CardContent className="p-6 text-center text-muted-foreground">{scopeName} {year} 年還沒有預算，也沒有收入或費用入帳。按「設定科目預算」一個一個設，或按「整批帶入去年」一次帶好。</CardContent></Card>}

      {groups.filter(g => g.rows.length > 0).map(group => (
        <Card key={group.key}>
          <CardContent className="p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <span className="font-semibold">{group.label}</span>
              <span className="text-sm text-muted-foreground">年度預算 {money(group.totals?.annualBudget)}・累計預算 {money(group.totals?.ytdBudget)}・累計實際 <span className="font-semibold text-foreground"><DrillAmount onClick={() => setDrill({ title: `${scopeName} ${data?.year ?? year} 年${group.label}實際`, accountTypes: [group.key], ...scopeIds(scope), startDate: `${data?.year ?? year}-01-01`, endDate: `${data?.year ?? year}-12-31` })}>{money(group.totals?.ytdActual)}</DrillAmount></span></span>
            </div>
            <ul className="divide-y">
              {group.rows.map(row => {
                const percent = row.usedPercent === null ? null : Math.min(row.usedPercent, 100);
                const warn = row.over || row.short;
                return (
                  <li key={row.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button type="button" className="min-h-11 min-w-0 text-left" onClick={() => setExpanded(expanded === row.id ? null : row.id)} aria-expanded={expanded === row.id}>
                        <span className="font-medium">{row.accountName}</span><span className="ml-2 text-xs text-muted-foreground">{row.accountNumber}</span>
                      </button>
                      <span className="flex items-center gap-3 text-sm">
                        <span className={warn ? "font-semibold text-red-600 dark:text-red-400" : ""}><DrillAmount onClick={() => drillActual(row)}>{money(row.ytdActual)}</DrillAmount></span>
                        <span className="text-muted-foreground">／{row.ytdBudget > 0 ? money(row.ytdBudget) : "未設預算"}</span>
                        <Button size="icon" variant="ghost" className="h-11 w-11" aria-label={`設定 ${row.accountName} 的預算`} onClick={() => openEdit(row)}><Pencil className="h-4 w-4" /></Button>
                      </span>
                    </div>
                    {percent !== null && (
                      <div className="mt-2 flex items-center gap-2">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={row.usedPercent ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={`${row.accountName} 預算使用率`}>
                          <div className={`h-full rounded-full ${row.over ? "bg-red-500" : "bg-primary"}`} style={{ width: `${percent}%` }} />
                        </div>
                        <span className={`w-28 text-right text-xs ${warn ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>{row.usedPercent}%{row.over ? `・超支 ${money(row.variance)}` : row.short ? `・未達 ${money(-row.variance)}` : ""}</span>
                      </div>
                    )}
                    {expanded === row.id && (
                      <div className="mt-3 grid grid-cols-3 md:grid-cols-6 gap-2 text-xs">
                        {row.budget.map((b, index) => (
                          <div key={index} className="rounded-md bg-muted/50 p-2">
                            <div className="text-muted-foreground">{index + 1} 月</div>
                            <div className={row.accountType === "Expense" && b > 0 && row.actual[index] > b ? "font-semibold text-red-600 dark:text-red-400" : "font-semibold"}><DrillAmount onClick={() => drillActual(row, index)}>{money(row.actual[index])}</DrillAmount></div>
                            <div className="text-muted-foreground">預算 {money(b)}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ))}

      <DocWindow open={!!editing} onClose={() => setEditing(null)} name="科目預算" number={`${scopeName}・${year} 年`}
        footer={<>
          <Button variant="outline" className={tap} onClick={() => setEditing(null)}>取消</Button>
          <Button className={tap} onClick={save} disabled={saving || !editing?.accountId}>{saving ? "處理中…" : "儲存"}</Button>
        </>}>
          {editing && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="budget-account">科目 *</Label>
                <select id="budget-account" className={cn(selectClass, "h-11 md:h-10")} value={editing.accountId} disabled={editing.locked} onChange={e => setEditing({ ...editing, accountId: e.target.value })}>
                  <option value="">請選擇收入或費用科目</option>
                  {accounts.map(a => <option key={a.id} value={a.id}>{a.accountNumber} {a.accountName}（{a.accountType === "Income" ? "收入" : "費用"}）</option>)}
                </select>
              </div>
              <div className="rounded-md border bg-muted/30 p-3 space-y-3">
                <p className="text-sm font-medium">不用一格一格打：三種快速填法</p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-0 flex-1 basis-40 space-y-1.5"><Label htmlFor="budget-annual">整年多少錢</Label><Input id="budget-annual" type="number" inputMode="decimal" min="0" value={editing.annual} onChange={e => setEditing({ ...editing, annual: e.target.value })} /></div>
                  <Button type="button" variant="outline" className={tap} onClick={spread} disabled={!(Number(editing.annual) > 0)}>平均分到 12 個月</Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" className={tap} onClick={() => fillFromLastYear("actual")} disabled={!editing.accountId || lastYearLoading}>帶入 {year - 1} 年實際</Button>
                  <Button type="button" variant="outline" className={tap} onClick={() => fillFromLastYear("budget")} disabled={!editing.accountId || lastYearLoading}>帶入 {year - 1} 年預算</Button>
                </div>
              </div>
              <div className="grid grid-cols-3 md:grid-cols-4 gap-2">
                {editing.months.map((value, index) => (
                  <div key={index} className="space-y-1">
                    <Label htmlFor={`budget-m${index}`} className="text-xs">{index + 1} 月</Label>
                    <Input id={`budget-m${index}`} type="number" inputMode="decimal" min="0" className="px-2" value={value} onChange={e => setEditing({ ...editing, months: editing.months.map((m, i) => i === index ? e.target.value : m) })} />
                  </div>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">12 個月合計 {money(monthsTotal)}。這是「{scopeName}」的預算；實際金額取自已過帳的分錄。</p>
            </div>
          )}
      </DocWindow>

      <DocWindow open={!!copying} onClose={() => setCopying(null)} name="整批帶入去年" number={`${scopeName}・${year} 年`}
        footer={<>
          <Button variant="outline" className={tap} onClick={() => setCopying(null)}>取消</Button>
          <Button className={tap} onClick={runCopy} disabled={saving || previewLoading || !preview || preview.accounts === 0}>{saving ? "處理中…" : preview && preview.accounts > 0 ? `帶入 ${preview.accounts} 個科目` : "帶入"}</Button>
        </>}>
          {copying && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">把「{scopeName}」{year - 1} 年每個科目、每個月的數字，一次變成 {year} 年的預算。帶入之後每個科目都還可以個別修改。</p>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">用去年的什麼數字</legend>
                {([["actual", `${year - 1} 年實際入帳的金額`], ["budget", `${year - 1} 年設的預算`]] as const).map(([value, label]) => (
                  <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3">
                    <input type="radio" name="budget-copy-source" className="h-4 w-4" checked={copying.source === value} onChange={() => setCopying({ ...copying, source: value })} />
                    <span className="text-sm">{label}</span>
                  </label>
                ))}
              </fieldset>
              <div className="space-y-1.5">
                <Label htmlFor="budget-copy-adjust">整體加減幾 %（不調整就填 0）</Label>
                <Input id="budget-copy-adjust" type="number" inputMode="decimal" className="w-32" value={copying.adjustPercent} onChange={e => setCopying({ ...copying, adjustPercent: e.target.value })} />
                <p className="text-xs text-muted-foreground">例如預計今年多花一成就填 10，要省一成就填 -10。</p>
              </div>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input type="checkbox" className="h-4 w-4" checked={copying.overwrite} onChange={e => setCopying({ ...copying, overwrite: e.target.checked })} />
                <span className="text-sm">已經設過預算的科目也一起蓋掉（不勾就只補還沒設的）</span>
              </label>
              <div className="rounded-md bg-muted/50 p-3 text-sm" aria-live="polite">
                {previewLoading || !preview ? "試算中…"
                  : preview.accounts === 0 ? `${year - 1} 年沒有可以帶入的數字${preview.skipped > 0 ? `（${preview.skipped} 個科目已經設過預算，沒有勾「蓋掉」所以跳過）` : ""}。`
                  : <>會寫入 <span className="font-semibold">{preview.accounts}</span> 個科目，{year} 年全年合計 <span className="font-semibold">{money(preview.total)}</span>{preview.skipped > 0 ? `；另外 ${preview.skipped} 個科目已經設過預算，會跳過` : ""}。</>}
              </div>
            </div>
          )}
      </DocWindow>
      <AccountDrillDialog target={drill} onClose={() => setDrill(null)} />
    </div>
  );
}
