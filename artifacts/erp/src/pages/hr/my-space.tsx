import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { attendanceApi, attendanceRecordsApi, salarySlipsApi, ATTENDANCE_STATUS_LABEL, monthRange } from "@/lib/api";
import { LeaveBalanceCard } from "@/components/hr/leave-balance-card";
import { useAuth } from "@/contexts/auth-context";
import { PageHeader } from "@/components/shared/page-header";
import { DataTable } from "@/components/shared/data-table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarCheck, Clock, CalendarOff, AlertTriangle } from "lucide-react";

type Summary = {
  presentDays: number;
  lateCount: number;
  totalOvertimeHours: number;
  leaveDays: number;
  absentDays: number;
  totalWorkingHours: number;
};

const now = new Date();
const yearOptions = [now.getFullYear(), now.getFullYear() - 1];
const monthOptions = Array.from({ length: 12 }, (_, i) => i + 1);

export default function MySpacePage() {
  const { user } = useAuth();
  const employeeId = user?.employeeId ?? undefined;
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [slips, setSlips] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);

  const range = monthRange(`${year}-${String(month).padStart(2, "0")}`);
  const { data: records, isLoading } = useQuery({
    queryKey: ["/attendance", range.from, range.to, employeeId],
    queryFn: () => attendanceRecordsApi.list({ ...range, employeeId }),
    enabled: !!employeeId,
  });

  useEffect(() => {
    if (!employeeId) return;
    setError(null);
    attendanceApi.monthlySummary(year, month, employeeId)
      .then((d: any) => setSummary(d.rows?.[0] ?? null))
      .catch((e: Error) => setError(e.message));
    salarySlipsApi.list({ employeeId })
      .then(setSlips)
      .catch(() => setSlips([]));
  }, [employeeId, year, month]);

  if (!employeeId) {
    return (
      <div className="space-y-6">
        <PageHeader title="我的出勤與薪資" description="查看自己的出勤紀錄與薪資單" />
        <Card>
          <CardContent className="p-6 text-sm text-red-600 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" /> 您的帳號尚未綁定員工，請聯絡管理員設定。
          </CardContent>
        </Card>
      </div>
    );
  }

  const monthRecords = (records || []).filter((r: any) =>
    r.date?.startsWith(`${year}-${String(month).padStart(2, "0")}`),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="我的出勤與薪資" description="查看自己的出勤紀錄與薪資單" />

      <div className="flex gap-3">
        <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
          <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
          <SelectContent>{yearOptions.map(y => <SelectItem key={y} value={String(y)}>{y} 年</SelectItem>)}</SelectContent>
        </Select>
        <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
          <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
          <SelectContent>{monthOptions.map(m => <SelectItem key={m} value={String(m)}>{m} 月</SelectItem>)}</SelectContent>
        </Select>
      </div>

      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 dark:bg-red-950/40 dark:border-red-900 dark:text-red-300">{error}</div>}

      <LeaveBalanceCard employeeId={employeeId} />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
        <Card><CardContent className="p-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><CalendarCheck size={16} /> 出勤天數</div>
          <div className="text-2xl font-bold mt-1">{summary?.presentDays ?? "-"}</div>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Clock size={16} /> 加班時數</div>
          <div className="text-2xl font-bold mt-1">{summary?.totalOvertimeHours ?? "-"}</div>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><CalendarOff size={16} /> 請假天數</div>
          <div className="text-2xl font-bold mt-1">{summary?.leaveDays ?? "-"}</div>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><AlertTriangle size={16} /> 缺勤天數</div>
          <div className="text-2xl font-bold mt-1">{summary?.absentDays ?? "-"}</div>
        </CardContent></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">本月出勤紀錄</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <DataTable
            isLoading={isLoading}
            data={monthRecords}
            columns={[
              { header: "日期", accessor: "date" },
              { header: "狀態", accessor: (r: any) => <Badge variant={r.status === "Present" ? "default" : "secondary"}>{r.checkIn && !r.checkOut && r.date < new Date().toISOString().slice(0, 10) ? "未打下班卡" : ATTENDANCE_STATUS_LABEL[r.status] || r.status}</Badge> },
              { header: "上班", accessor: (r: any) => r.checkIn || "-" },
              { header: "下班", accessor: (r: any) => r.checkOut || "-" },
              { header: "工時", accessor: (r: any) => r.workingHours ?? "-", className: "hidden sm:table-cell" },
              { header: "加班", accessor: (r: any) => r.overtimeHours || 0, className: "hidden sm:table-cell" },
            ]}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">我的薪資單</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {slips.length === 0 && <p className="text-sm text-muted-foreground">還沒有已確認的薪資單。人資確認後會出現在這裡。</p>}
          {slips.map((r: any) => {
            const money = (n: unknown) => Number(n || 0).toLocaleString();
            const status = String(r.status || "").toLowerCase();
            const added = (r.components || []).filter((c: any) => c.kind !== "deduction");
            const deducted = (r.components || []).filter((c: any) => c.kind === "deduction");
            const row = (label: string, value: unknown, minus = false) => (
              <div className="flex justify-between gap-3 py-0.5"><span className="text-muted-foreground">{label}</span><span className="tabular-nums">{minus ? "-" : ""}{money(value)}</span></div>
            );
            return (
              <details key={r.id} className="rounded-lg border" data-testid={`my-slip-${r.id}`}>
                <summary className="flex cursor-pointer items-center justify-between gap-3 p-3">
                  <span className="font-medium">{r.year}/{String(r.month).padStart(2, "0")}</span>
                  <span className="flex items-center gap-2">
                    <Badge variant={status === "paid" ? "default" : "secondary"}>{status === "paid" ? "已發放" : "已確認，待發放"}</Badge>
                    <span className="font-semibold tabular-nums">實發 {money(r.netSalary ?? r.netPay)}</span>
                  </span>
                </summary>
                <div className="border-t p-3 text-sm space-y-3">
                  <div>
                    <div className="mb-1 font-medium">應發項目</div>
                    {row("本薪", r.baseSalary)}
                    {Number(r.overtimePay) > 0 && row("加班費", r.overtimePay)}
                    {added.map((c: any, i: number) => <div key={i}>{row(c.name, c.amount)}</div>)}
                    {Number(r.attendanceDeduction) > 0 && row("出勤扣款（遲到、缺勤、無薪假）", r.attendanceDeduction, true)}
                    <div className="mt-1 border-t pt-1 font-medium">{row("應發合計", r.grossSalary)}</div>
                  </div>
                  <div>
                    <div className="mb-1 font-medium">扣除項目</div>
                    {row(`勞保自付（投保級距 ${money(r.laborInsuranceBracket)}）`, r.laborInsuranceEmployee, true)}
                    {row(`健保自付（投保級距 ${money(r.healthInsuranceBracket)}${Number(r.healthInsuranceDependents) > 0 ? `、眷屬 ${r.healthInsuranceDependents} 人` : ""}）`, r.healthInsuranceEmployee, true)}
                    {Number(r.pensionEmployeeSelf) > 0 && row(`勞退自提 ${r.pensionEmployeeSelfRate}%`, r.pensionEmployeeSelf, true)}
                    {deducted.map((c: any, i: number) => <div key={i}>{row(c.name, c.amount, true)}</div>)}
                    <div className="mt-1 border-t pt-1 font-medium">{row("扣除合計", r.totalDeductions, true)}</div>
                  </div>
                  <div className="flex justify-between gap-3 border-t pt-2 text-base font-semibold"><span>實發金額</span><span className="tabular-nums">{money(r.netSalary ?? r.netPay)}</span></div>
                  <div className="rounded bg-muted p-2 text-xs text-muted-foreground">
                    公司另外替你負擔：勞保 {money(r.laborInsuranceEmployer)}、健保 {money(r.healthInsuranceEmployer)}、勞退提繳 {money(r.pensionEmployer)}（不從薪水扣）
                    {r.attendanceSummary && <div className="mt-1">本月出勤 {r.attendanceSummary.presentDays} 天、請假 {r.attendanceSummary.leaveDays} 天、遲到 {r.attendanceSummary.lateCount} 次、加班 {r.attendanceSummary.totalOvertimeHours} 小時</div>}
                  </div>
                </div>
              </details>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
