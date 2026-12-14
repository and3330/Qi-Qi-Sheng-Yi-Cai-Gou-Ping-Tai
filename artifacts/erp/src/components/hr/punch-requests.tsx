import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { DocWindow } from "@/components/shared/doc-window";
import { useToast } from "@/hooks/use-toast";
import { punchRequestsApi, taipeiToday, type PunchRequestRow } from "@/lib/api";
import { Check, ClipboardPen, X } from "lucide-react";

const STATUS: Record<string, { label: string; className: string }> = {
  Pending: { label: "待審", className: "bg-amber-100 text-amber-800" },
  Approved: { label: "已核准", className: "bg-emerald-100 text-emerald-700" },
  Rejected: { label: "已駁回", className: "bg-red-100 text-red-700" },
  Cancelled: { label: "已撤回", className: "bg-muted text-muted-foreground" },
};
const timesOf = (r: { checkIn: string | null; checkOut: string | null }) =>
  [r.checkIn ? `上班 ${r.checkIn}` : "", r.checkOut ? `下班 ${r.checkOut}` : ""].filter(Boolean).join("、");

function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ["/attendance/punch-requests"] });
    queryClient.invalidateQueries({ queryKey: ["/attendance"] });
    queryClient.invalidateQueries({ queryKey: ["/attendance/monthly-summary"] });
  };
}

/** 員工自己的補卡申請：送出、看結果、撤回還沒審的 */
export function MyPunchRequests({ defaultDate }: { defaultDate?: string }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const today = taipeiToday();
  const [form, setForm] = useState<{ date: string; checkIn: string; checkOut: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const { data: rows = [] } = useQuery({ queryKey: ["/attendance/punch-requests", "mine"], queryFn: () => punchRequestsApi.list({ mine: true }) });

  const submit = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await punchRequestsApi.create({ date: form.date, checkIn: form.checkIn || undefined, checkOut: form.checkOut || undefined, reason: form.reason });
      toast({ title: "補卡申請已送出", description: "主管或人資核准後，打卡紀錄才會更新" });
      setForm(null);
      refresh();
    } catch (e: any) {
      toast({ title: "沒有送出", description: e?.message, variant: "destructive" });
    } finally { setSaving(false); }
  };
  const cancel = async (row: PunchRequestRow) => {
    if (!window.confirm(`撤回 ${row.date} 的補卡申請？`)) return;
    try { await punchRequestsApi.cancel(row.id); toast({ title: "已撤回" }); refresh(); }
    catch (e: any) { toast({ title: "沒有成功", description: e?.message, variant: "destructive" }); }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
        <div>
          <h3 className="text-sm font-bold">補卡申請</h3>
          <p className="text-xs text-muted-foreground">忘記打卡時在這裡申請，核准後才會算進出勤</p>
        </div>
        <Button size="sm" className="min-h-11 md:min-h-9" onClick={() => setForm({ date: defaultDate && defaultDate <= today ? defaultDate : today, checkIn: "", checkOut: "", reason: "" })}>
          <ClipboardPen className="h-4 w-4 mr-1.5" />申請補卡
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">還沒有補卡申請</p>}
        {rows.slice(0, 8).map(row => (
          <div key={row.id} className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
            <div className="min-w-0">
              <div className="font-medium">{row.date}　{timesOf(row)}</div>
              <div className="text-xs text-muted-foreground break-words">{row.reason}</div>
              {row.status === "Rejected" && row.reviewNote && <div className="text-xs text-red-600 break-words">駁回原因：{row.reviewNote}</div>}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <Badge className={`${STATUS[row.status]?.className || ""} border-0 shadow-none hover:bg-inherit`}>{STATUS[row.status]?.label || row.status}</Badge>
              {row.status === "Pending" && <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => cancel(row)}>撤回</Button>}
            </div>
          </div>
        ))}
      </CardContent>

      <DocWindow
        open={!!form}
        onClose={() => setForm(null)}
        name="申請補卡"
        description="只要填忘記打的那一個時間；兩個都忘了就兩個都填"
        footer={<>
          <Button variant="outline" onClick={() => setForm(null)}>取消</Button>
          <Button onClick={submit} disabled={saving || !form?.reason.trim() || (!form?.checkIn && !form?.checkOut)}>送出申請</Button>
        </>}
      >
        {form && (
          <div className="space-y-4">
            <div className="space-y-1.5"><Label htmlFor="punch-date">日期</Label><Input id="punch-date" type="date" max={today} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label htmlFor="punch-in">上班時間</Label><Input id="punch-in" type="time" value={form.checkIn} onChange={e => setForm({ ...form, checkIn: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="punch-out">下班時間</Label><Input id="punch-out" type="time" value={form.checkOut} onChange={e => setForm({ ...form, checkOut: e.target.value })} /></div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="punch-reason">原因 *</Label><Input id="punch-reason" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} placeholder="例如：外出拜訪客戶，忘記打下班卡" /></div>
            <p className="text-xs text-muted-foreground">沒填的時間會沿用當天原本的打卡紀錄。核准後遲到、工時、加班會依班別重新計算。</p>
          </div>
        )}
      </DocWindow>
    </Card>
  );
}

/** 主管、人資審補卡：沒有待審的就不顯示 */
export function PunchRequestReview() {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [busy, setBusy] = useState<number | null>(null);
  const { data: rows = [] } = useQuery({ queryKey: ["/attendance/punch-requests", "pending"], queryFn: () => punchRequestsApi.list({ status: "Pending" }) });
  const reviewable = rows.filter(r => r.canReview);
  if (reviewable.length === 0) return null;

  const review = async (row: PunchRequestRow, status: "Approved" | "Rejected") => {
    let note: string | undefined;
    if (status === "Rejected") {
      const answer = window.prompt(`駁回 ${row.employeeName} ${row.date} 的補卡申請，請填寫原因：`);
      if (!answer?.trim()) return;
      note = answer.trim();
    } else if (!window.confirm(`核准 ${row.employeeName} ${row.date} 的補卡（${timesOf(row)}）？\n\n核准後會寫進打卡紀錄。`)) return;
    setBusy(row.id);
    try {
      await punchRequestsApi.review(row.id, { status, note });
      toast({ title: status === "Approved" ? "已核准，打卡紀錄已更新" : "已駁回" });
      refresh();
    } catch (e: any) {
      toast({ title: "沒有成功", description: e?.message, variant: "destructive" });
    } finally { setBusy(null); }
  };

  return (
    <Card className="border-amber-300">
      <CardHeader className="pb-3"><h3 className="text-sm font-bold">待審補卡申請（{reviewable.length}）</h3></CardHeader>
      <CardContent className="space-y-2">
        {reviewable.map(row => (
          <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
            <div className="min-w-0">
              <div className="font-medium">{row.employeeName}<span className="ml-2 text-xs text-muted-foreground">{row.employeeCode}</span></div>
              <div>{row.date}　{timesOf(row)}</div>
              <div className="text-xs text-muted-foreground break-words">{row.reason}</div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="min-h-11 md:min-h-9" disabled={busy === row.id} onClick={() => review(row, "Approved")}><Check className="h-4 w-4 mr-1" />核准</Button>
              <Button size="sm" variant="outline" className="min-h-11 md:min-h-9" disabled={busy === row.id} onClick={() => review(row, "Rejected")}><X className="h-4 w-4 mr-1" />駁回</Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
