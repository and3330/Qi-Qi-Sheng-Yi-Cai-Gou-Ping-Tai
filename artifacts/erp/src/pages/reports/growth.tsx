import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, Info, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { BI_COLORS, fmtCompact, fmtMoney, fmtNum, fmtPct, tooltipStyle } from "@/components/bi/bi-ui";

/** 與 artifacts/api-server/src/lib/growth-metrics.ts 的 GrowthResult 同形。比率是 0–1 的小數，null 代表算不出來 */
interface GrowthData {
  asOf: string;
  months: number;
  currentMonth: string;
  revenue: {
    monthly: Array<{ month: string; revenue: number; orders: number; mom: number | null; yoy: number | null; lastYearRevenue: number; partial: boolean }>;
    ytd: { year: number; through: string; thisYear: number; lastYear: number; growth: number | null };
  };
  customers: {
    monthly: Array<{ month: string; newCustomers: number; activeCustomers: number; returningCustomers: number; repeatRate: number | null; partial: boolean }>;
    totalCustomers: number;
    cohorts: { currentQuarter: string; maxOffset: number; rows: Array<{ quarter: string; size: number; retention: Array<number | null> }> };
  };
  recurring: { months: string[]; customerCount: number; monthlyEstimate: number; annualEstimate: number; shareOfRevenue: number | null };
  runway: { status: "growing" | "burning" | "no_data"; reason?: string; cashBalance: number; avgMonthlyNet: number; months: number | null; basis: Array<{ month: string; net: number }> };
  concentration: {
    fromMonth: string; toMonth: string; totalRevenue: number; customerCount: number; top5Share: number | null;
    top: Array<{ customerId: number; name: string; amount: number; share: number | null }>;
  };
  cashAccounts: Array<{ accountNumber: string; accountName: string }>;
  legacy: { count: number; firstDate: string | null; lastDate: string | null };
  computedAt: string;
}

class GrowthApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function fetchGrowth(months: number): Promise<GrowthData> {
  const res = await fetch(`/erp-api/reports/growth?months=${months}`, { credentials: "include" });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new GrowthApiError((body as { error?: string } | null)?.error || `HTTP ${res.status}`, res.status);
  return body as GrowthData;
}

const RANGE_OPTIONS = [12, 24, 36] as const;
const shortMonth = (m: string) => `${m.slice(2, 4)}/${m.slice(5, 7)}`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5, 7))} 月`;

/** 成長率：漲是綠色、跌是紅色，算不出來顯示「—」 */
function Change({ value, emptyHint }: { value: number | null; emptyHint?: string }) {
  if (value == null) return <span className="text-muted-foreground" title={emptyHint}>—</span>;
  const color = value > 0 ? "text-emerald-700 dark:text-emerald-400" : value < 0 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground";
  return <span className={`bi-figure font-medium ${color}`}>{value > 0 ? "+" : ""}{fmtPct(value)}</span>;
}

function Block({ title, how, children, testId }: { title: string; how: string; children: ReactNode; testId: string }) {
  return (
    <section className="bi-panel min-w-0 p-4" data-testid={testId}>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
        <Info size={14} className="mt-0.5 shrink-0" />
        <span>怎麼算：{how}</span>
      </p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad" }) {
  const color = tone === "good" ? "text-emerald-700 dark:text-emerald-400" : tone === "bad" ? "text-rose-600 dark:text-rose-400" : "";
  return (
    <div className="bi-panel flex min-h-[112px] min-w-0 flex-col justify-between gap-2 p-4">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div>
        <div className={`bi-figure break-words text-2xl font-bold ${color}`}>{value}</div>
        {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
}

/** 表格放在自己的捲動框裡：手機上左右滑表格，整頁不會跟著橫向捲動 */
function ScrollTable({ children, minWidth, maxHeight = true }: { children: ReactNode; minWidth: number; maxHeight?: boolean }) {
  return (
    <div className={`overflow-auto rounded-lg border ${maxHeight ? "max-h-[420px]" : ""}`}>
      <table className="w-full border-collapse text-sm" style={{ minWidth }}>{children}</table>
    </div>
  );
}
const th = "sticky top-0 z-10 whitespace-nowrap bg-muted px-3 py-2.5 text-xs font-semibold text-muted-foreground";
const td = "whitespace-nowrap border-t px-3 py-2.5";

function Empty({ text }: { text: string }) {
  return <div className="rounded-lg border border-dashed bg-muted/30 px-4 py-8 text-center text-xs text-muted-foreground">{text}</div>;
}

export default function GrowthReportPage() {
  const [months, setMonths] = useState<number>(24);
  const query = useQuery<GrowthData, GrowthApiError>({
    queryKey: ["reports", "growth", months],
    queryFn: () => fetchGrowth(months),
    staleTime: 60_000,
    retry: (count, err) => count < 1 && err.status >= 500,
  });
  const d = query.data;

  return (
    <div className="bi-root space-y-4" data-testid="page-growth-report">
      <PageHeader title="成長分析" description="公司有沒有在長大：營收、客戶、固定收入、現金還能撐多久、會不會太靠少數客戶。">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border" role="group" aria-label="要看最近幾個月">
            {RANGE_OPTIONS.map(n => (
              <button
                key={n} type="button" onClick={() => setMonths(n)} aria-pressed={months === n} data-testid={`button-months-${n}`}
                className={`min-h-11 min-w-[60px] px-3 text-sm font-medium ${months === n ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}
              >
                {n} 個月
              </button>
            ))}
          </div>
          <button
            type="button" onClick={() => query.refetch()} disabled={query.isFetching} data-testid="button-refresh"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw size={16} className={query.isFetching ? "animate-spin" : ""} />
            重新整理
          </button>
        </div>
      </PageHeader>

      {query.isLoading && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[112px] rounded-xl" />)}
          </div>
          <Skeleton className="h-[320px] rounded-xl" />
        </div>
      )}

      {query.isError && (
        <div className="bi-panel flex flex-col items-center gap-3 p-8 text-center">
          <AlertTriangle className="text-destructive" />
          <div className="text-sm font-semibold">{query.error.status === 403 ? "您的角色不能看這份報表" : "成長分析算不出來"}</div>
          <p className="max-w-md text-xs text-muted-foreground">
            {query.error.status === 403 ? "這份報表有公司的現金餘額，只開放給老闆、系統管理員、財務長與會計。" : query.error.message}
          </p>
          {query.error.status !== 403 && (
            <button type="button" onClick={() => query.refetch()} className="min-h-11 rounded-lg border px-4 text-sm font-medium hover:bg-muted">再試一次</button>
          )}
        </div>
      )}

      {d && <GrowthBody d={d} />}
    </div>
  );
}

function GrowthBody({ d }: { d: GrowthData }) {
  const revenue = d.revenue.monthly;
  // 本月還沒過完，卡片上的「上個月」用最後一個完整的月份
  const lastFull = revenue.length >= 2 ? revenue[revenue.length - 2] : undefined;
  const hasRevenue = revenue.some(m => m.revenue !== 0 || m.lastYearRevenue !== 0);
  const hasCustomers = d.customers.monthly.some(m => m.activeCustomers > 0);
  const recurringMonths = d.recurring.months.map(m => `${Number(m.slice(5, 7))} 月`).join("、");
  const offsets = Array.from({ length: d.customers.cohorts.maxOffset + 1 }, (_, i) => i);
  const legacyRange = d.legacy.firstDate && d.legacy.lastDate ? `（${d.legacy.firstDate} ～ ${d.legacy.lastDate}）` : "";

  const runwayValue = d.runway.status === "growing" ? "現金持續增加"
    : d.runway.status === "burning" ? `${fmtNum(d.runway.months, 1)} 個月`
    : "資料不足";

  return (
    <>
      <div className="flex items-start gap-2 rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200" data-testid="notice-legacy">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <span>
          這份報表只算在本系統開的銷貨單，舊系統（Ecount）搬過來的歷史單據沒有併進來
          {d.legacy.count > 0 ? `，目前另外存著 ${fmtNum(d.legacy.count)} 張歷史單據${legacyRange}` : ""}。
          所以開始用本系統之前的月份營收會偏低，剛開始那幾個月的「新客戶」會偏多、年增率與回購率也會失真。
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label={`${d.revenue.ytd.year} 年到今天的營收`}
          value={fmtMoney(d.revenue.ytd.thisYear)}
          sub={<>去年同期 {fmtMoney(d.revenue.ytd.lastYear)}　<Change value={d.revenue.ytd.growth} emptyHint="去年同期沒有營收，算不出成長率" /></>}
        />
        <Kpi
          label={lastFull ? `上個月（${monthText(lastFull.month)}）營收` : "上個月營收"}
          value={fmtMoney(lastFull?.revenue)}
          sub={lastFull && <>比去年同月 <Change value={lastFull.yoy} />　比前一個月 <Change value={lastFull.mom} /></>}
        />
        <Kpi
          label="每月固定會進來的收入（估計）"
          value={fmtMoney(d.recurring.monthlyEstimate)}
          sub={`${fmtNum(d.recurring.customerCount)} 位每個月都買的客戶`}
        />
        <Kpi
          label="現金可撐幾個月"
          value={runwayValue}
          tone={d.runway.status === "growing" ? "good" : d.runway.status === "burning" && (d.runway.months ?? 0) < 6 ? "bad" : undefined}
          sub={`目前現金與銀行存款 ${fmtMoney(d.runway.cashBalance)}`}
        />
      </div>

      <Block
        testId="block-revenue" title="1. 每月營收與成長率"
        how="營收是每個月成立的銷貨單總額（含稅，不算草稿和已取消的），依訂單日期歸月。年增率是跟去年同一個月比，月增率是跟前一個月比；今年累計是 1 月 1 日到今天，跟去年 1 月 1 日到去年同一天比。"
      >
        {hasRevenue ? (
          <>
            <div className="h-[260px] w-full sm:h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={revenue.map(m => ({ ...m, label: shortMonth(m.month) }))} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" minTickGap={12} />
                  <YAxis tickFormatter={fmtCompact} width={52} />
                  <Tooltip formatter={(v: number) => fmtMoney(v)} {...tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="lastYearRevenue" name="去年同月" fill={BI_COLORS.slate} fillOpacity={0.45} radius={[3, 3, 0, 0]} />
                  <Bar dataKey="revenue" name="營收" fill={BI_COLORS.primary} radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-4">
              <ScrollTable minWidth={520}>
                <thead>
                  <tr>
                    <th className={`${th} text-left`}>月份</th>
                    <th className={`${th} text-right`}>營收</th>
                    <th className={`${th} text-right`}>訂單數</th>
                    <th className={`${th} text-right`}>月增率</th>
                    <th className={`${th} text-right`}>去年同月</th>
                    <th className={`${th} text-right`}>年增率</th>
                  </tr>
                </thead>
                <tbody>
                  {[...revenue].reverse().map(m => (
                    <tr key={m.month}>
                      <td className={td}>{m.month}{m.partial && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">本月未滿</span>}</td>
                      <td className={`${td} bi-figure text-right`}>{fmtMoney(m.revenue)}</td>
                      <td className={`${td} bi-figure text-right`}>{fmtNum(m.orders)}</td>
                      <td className={`${td} text-right`}><Change value={m.mom} emptyHint="前一個月沒有營收" /></td>
                      <td className={`${td} bi-figure text-right text-muted-foreground`}>{fmtMoney(m.lastYearRevenue)}</td>
                      <td className={`${td} text-right`}><Change value={m.yoy} emptyHint="去年同月沒有營收" /></td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
              <p className="mt-2 text-xs text-muted-foreground">「—」代表拿來比的那個月沒有營收，算不出成長率。本月還沒過完，數字會偏低。</p>
            </div>
          </>
        ) : <Empty text="這段期間沒有成立的銷貨單。" />}
      </Block>

      <Block
        testId="block-customers" title="2. 客戶：新客、回頭客與回購率"
        how="新客戶是第一張訂單落在那個月的客戶；活躍客戶是那個月有下單的客戶；回購率是那個月下單的客戶裡，以前任何一個月也買過的比例。"
      >
        {hasCustomers ? (
          <>
            <div className="h-[260px] w-full sm:h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={d.customers.monthly.map(m => ({ ...m, label: shortMonth(m.month), repeatPct: m.repeatRate == null ? null : Math.round(m.repeatRate * 1000) / 10 }))} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" minTickGap={12} />
                  <YAxis yAxisId="n" allowDecimals={false} width={36} />
                  <YAxis yAxisId="p" orientation="right" domain={[0, 100]} tickFormatter={(v: number) => `${v}%`} width={44} />
                  <Tooltip formatter={(v: number, name: string) => (name === "回購率" ? `${v}%` : `${fmtNum(v)} 位`)} {...tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar yAxisId="n" dataKey="returningCustomers" name="回頭客" stackId="c" fill={BI_COLORS.primary} />
                  <Bar yAxisId="n" dataKey="newCustomers" name="新客戶" stackId="c" fill={BI_COLORS.teal} radius={[3, 3, 0, 0]} />
                  <Line yAxisId="p" dataKey="repeatPct" name="回購率" stroke={BI_COLORS.amber} strokeWidth={2.5} dot={{ r: 2 }} connectNulls />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-4">
              <ScrollTable minWidth={440}>
                <thead>
                  <tr>
                    <th className={`${th} text-left`}>月份</th>
                    <th className={`${th} text-right`}>新客戶</th>
                    <th className={`${th} text-right`}>回頭客</th>
                    <th className={`${th} text-right`}>活躍客戶</th>
                    <th className={`${th} text-right`}>回購率</th>
                  </tr>
                </thead>
                <tbody>
                  {[...d.customers.monthly].reverse().map(m => (
                    <tr key={m.month}>
                      <td className={td}>{m.month}{m.partial && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">本月未滿</span>}</td>
                      <td className={`${td} bi-figure text-right`}>{fmtNum(m.newCustomers)}</td>
                      <td className={`${td} bi-figure text-right`}>{fmtNum(m.returningCustomers)}</td>
                      <td className={`${td} bi-figure text-right`}>{fmtNum(m.activeCustomers)}</td>
                      <td className={`${td} bi-figure text-right`}>{fmtPct(m.repeatRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            </div>

            <h3 className="mt-6 text-sm font-semibold">同一季進來的客戶，之後還有沒有回來買</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              怎麼算：把客戶依「第一次下單是哪一季」分組，看每一組在之後各季還有下單的比例；顏色越深代表留下來的越多。
              每一列最右邊那格可能是本季（{d.customers.cohorts.currentQuarter}），還沒過完，數字會偏低。
            </p>
            {d.customers.cohorts.rows.length > 0 ? (
              <div className="mt-3">
                <ScrollTable minWidth={300 + offsets.length * 76} maxHeight={false}>
                  <thead>
                    <tr>
                      <th className={`${th} text-left`}>第一次下單</th>
                      <th className={`${th} text-right`}>客戶數</th>
                      {offsets.map(k => <th key={k} className={`${th} text-center`}>{k === 0 ? "當季" : `${k} 季後`}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {d.customers.cohorts.rows.map(row => (
                      <tr key={row.quarter}>
                        <td className={td}>{row.quarter}</td>
                        <td className={`${td} bi-figure text-right`}>{fmtNum(row.size)}</td>
                        {offsets.map(k => {
                          const v = row.retention[k];
                          return (
                            <td
                              key={k} className={`${td} bi-figure text-center`}
                              style={v == null ? undefined : { background: `hsl(221 83% 53% / ${(0.06 + v * 0.5).toFixed(2)})` }}
                            >
                              {v == null ? "" : fmtPct(v)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </ScrollTable>
              </div>
            ) : <div className="mt-3"><Empty text="這段期間沒有第一次下單的新客戶，排不出留存表。" /></div>}
          </>
        ) : <Empty text="這段期間沒有客戶下單。" />}
      </Block>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Block
          testId="block-recurring" title="3. 經常性收入（估計）"
          how={`找出最近 3 個完整月份（${recurringMonths}）每個月都有下單的客戶，把他們這 3 個月的訂單金額加起來除以 3。這是估計值，不是合約保證的收入：系統沒有訂閱合約資料，只能用「連續 3 個月都買」來猜。`}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg bg-muted/40 p-3">
              <div className="text-xs text-muted-foreground">每月估計</div>
              <div className="bi-figure mt-1 break-words text-xl font-bold">{fmtMoney(d.recurring.monthlyEstimate)}</div>
            </div>
            <div className="rounded-lg bg-muted/40 p-3">
              <div className="text-xs text-muted-foreground">換算一年（× 12）</div>
              <div className="bi-figure mt-1 break-words text-xl font-bold">{fmtMoney(d.recurring.annualEstimate)}</div>
            </div>
            <div className="rounded-lg bg-muted/40 p-3">
              <div className="text-xs text-muted-foreground">每個月都買的客戶</div>
              <div className="bi-figure mt-1 text-xl font-bold">{fmtNum(d.recurring.customerCount)} 位</div>
            </div>
            <div className="rounded-lg bg-muted/40 p-3">
              <div className="text-xs text-muted-foreground">佔這 3 個月營收</div>
              <div className="bi-figure mt-1 text-xl font-bold">{fmtPct(d.recurring.shareOfRevenue)}</div>
            </div>
          </div>
        </Block>

        <Block
          testId="block-runway" title="4. 現金可撐幾個月"
          how="目前的現金與銀行存款餘額，除以最近 3 個完整月份平均每個月淨流出的現金。餘額與進出都取自總帳裡現金、銀行存款科目的已過帳分錄（不算草稿）。如果這 3 個月平均是淨流入，就顯示「現金持續增加」。"
        >
          <div className={`bi-figure break-words text-3xl font-bold ${d.runway.status === "growing" ? "text-emerald-700 dark:text-emerald-400" : d.runway.status === "burning" && (d.runway.months ?? 0) < 6 ? "text-rose-600 dark:text-rose-400" : ""}`} data-testid="text-runway">
            {runwayValue}
          </div>
          {d.runway.status === "no_data" && <p className="mt-1 text-xs text-muted-foreground">{d.runway.reason}，所以算不出來。</p>}
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">目前現金與銀行存款</dt>
              <dd className="bi-figure font-semibold">{fmtMoney(d.runway.cashBalance)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">近 3 個月平均每月{d.runway.avgMonthlyNet < 0 ? "淨流出" : "淨流入"}</dt>
              <dd className="bi-figure font-semibold">{fmtMoney(Math.abs(d.runway.avgMonthlyNet))}</dd>
            </div>
            {d.runway.basis.map(b => (
              <div key={b.month} className="flex items-baseline justify-between gap-3 text-xs">
                <dt className="text-muted-foreground">{monthText(b.month)} 現金{b.net < 0 ? "減少" : "增加"}</dt>
                <dd className={`bi-figure ${b.net < 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400"}`}>{fmtMoney(Math.abs(b.net))}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            {d.cashAccounts.length > 0
              ? `算進來的科目：${d.cashAccounts.map(a => `${a.accountNumber} ${a.accountName}`).join("、")}。`
              : "科目表裡找不到現金或銀行存款科目。"}
          </p>
        </Block>
      </div>

      <Block
        testId="block-concentration" title="5. 前 5 大客戶佔營收多少"
        how={`最近 12 個月（${d.concentration.fromMonth} ～ ${d.concentration.toMonth}）每個客戶的訂單金額，由大到小取前 5 名，除以同期間全部營收。佔比越高，代表少了其中一個客戶對公司的影響越大。`}
      >
        {d.concentration.top.length > 0 ? (
          <>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="bi-figure text-3xl font-bold" data-testid="text-top5-share">{fmtPct(d.concentration.top5Share)}</span>
              <span className="text-xs text-muted-foreground">
                前 5 大客戶合計；這 12 個月共有 {fmtNum(d.concentration.customerCount)} 位客戶下單，營收 {fmtMoney(d.concentration.totalRevenue)}
              </span>
            </div>
            <ul className="mt-4 space-y-3">
              {d.concentration.top.map((c, i) => (
                <li key={c.customerId}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate"><span className="mr-1.5 text-muted-foreground">{i + 1}.</span>{c.name}</span>
                    <span className="bi-figure shrink-0 whitespace-nowrap">{fmtMoney(c.amount)}<span className="ml-2 font-semibold">{fmtPct(c.share)}</span></span>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, (c.share ?? 0) * 100))}%`, background: BI_COLORS.primary }} />
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : <Empty text="最近 12 個月沒有成立的銷貨單。" />}
      </Block>

      <section className="bi-panel p-4 text-xs leading-relaxed text-muted-foreground" data-testid="block-notes">
        <h2 className="text-sm font-semibold text-foreground/80">報表說明與限制</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">
          <li>
            舊系統（Ecount）搬過來的歷史單據存在另外的歷史資料表，只供查詢，這份報表沒有併進來
            {d.legacy.count > 0 ? `（目前有 ${fmtNum(d.legacy.count)} 張${legacyRange}）` : ""}。
            所以開始用本系統之前的營收、年增率、新客戶數、回購率和留存表都不完整；要看舊資料請到「歷史單據」查。
          </li>
          <li>營收用的是銷貨單的總額（含稅），依訂單日期歸月，不算草稿和已取消的訂單；跟「銷售分析」是同一個算法，跟損益表（依發票與分錄、未稅）的數字不會完全一樣。</li>
          <li>銷貨退回沒有從營收裡扣掉。</li>
          <li>本月還沒過完，本月的營收、月增率、年增率都會偏低，僅供參考；今年累計是比到去年的同一天，不受影響。</li>
          <li>經常性收入是用「連續 3 個月都下單」推估，一次性的大單如果剛好連續 3 個月都有，也會被算進去。</li>
          <li>現金可撐幾個月只看過去 3 個月的實際進出，沒有考慮還沒收的應收帳款、還沒付的應付帳款和之後的大筆支出。</li>
          <li>資料截至 {d.asOf}，計算於 {new Date(d.computedAt).toLocaleString("zh-TW", { hour12: false })}。</li>
        </ul>
      </section>
    </>
  );
}
