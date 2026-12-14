import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DocWindow } from "@/components/shared/doc-window";
import { MasterLookup } from "@/components/shared/master-lookup";
import { useToast } from "@/hooks/use-toast";
import { call, money, post, todayText } from "@/lib/call";
import { GraduationCap, Pencil, Plus, Trash2 } from "lucide-react";

/**
 * 代課代收代付（老闆 2026-12-07）：A 老師請 B 老師代課，A 先把代課費轉給公司，公司再轉給 B。
 * 業務在銷貨單上登記；財務開收款單、付款單時勾這一筆，狀態就會跟著走。
 */
export type SubstituteStage = "waiting" | "received" | "done" | "paid_first";
export interface SubstituteRecord {
  id: number; salesOrderId: number; orderNumber: string | null; orderLabel: string | null; customerName: string | null;
  originalTeacherId: number; originalTeacherName: string; substituteTeacherId: number; substituteTeacherName: string;
  classDate: string; amount: number; companyFee: number; payoutAmount: number; note: string | null;
  receiptVoucherId: number | null; receiptNumber: string | null; receiptDate: string | null;
  paymentVoucherId: number | null; paymentNumber: string | null; paymentDate: string | null;
  stage: SubstituteStage; stageLabel: string; createdBy: string | null;
  /** 同步到 ICTA PRO 的結果；沒設定連線的公司一律是 null */
  ictaSync?: { status: "sent" | "skipped" | "failed"; message: string; at: string } | null;
}
export interface SubstituteList { records: SubstituteRecord[]; summary: Array<{ stage: SubstituteStage; label: string; count: number; amount: number }> }

const STAGE_STYLE: Record<SubstituteStage, string> = {
  waiting: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  received: "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200",
  paid_first: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  done: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200",
};
export function SubstituteStageBadge({ record }: { record: Pick<SubstituteRecord, "stage" | "stageLabel"> }) {
  return <Badge variant="secondary" className={`whitespace-nowrap ${STAGE_STYLE[record.stage]}`}>{record.stageLabel}</Badge>;
}

/** 錢走到哪：原老師轉入（收款單）→ 轉給代課老師（付款單） */
export function SubstituteMoneyTrail({ record }: { record: SubstituteRecord }) {
  return (
    <div className="text-xs text-muted-foreground space-y-0.5">
      <div>入公司：{record.receiptNumber
        ? <Link className="text-primary underline" href={`/accounting/receipts?search=${encodeURIComponent(record.receiptNumber)}`}>{record.receiptDate}・{record.receiptNumber}</Link>
        : "還沒有"}</div>
      <div>轉給代課老師：{record.paymentNumber
        ? <Link className="text-primary underline" href={`/accounting/payments?search=${encodeURIComponent(record.paymentNumber)}`}>{record.paymentDate}・{record.paymentNumber}</Link>
        : "還沒有"}</div>
    </div>
  );
}

const blank = () => ({ originalTeacherId: "", substituteTeacherId: "", classDate: todayText(), amount: "", companyFee: "", note: "" });

/** 代課費怎麼分：有留存才寫出來 */
export const substituteSplitText = (r: Pick<SubstituteRecord, "amount" | "companyFee" | "payoutAmount">) =>
  r.companyFee > 0 ? `${money(r.amount)}（公司留 ${money(r.companyFee)}，轉給代課老師 ${money(r.payoutAmount)}）` : money(r.amount);

export function SubstituteRecordsCard({ orderId }: { orderId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["substitute-records", "order", orderId];
  const { data } = useQuery<SubstituteList>({ queryKey: key, queryFn: () => call(`substitute-records?salesOrderId=${orderId}`) });
  const records = data?.records ?? [];
  const [editing, setEditing] = useState<SubstituteRecord | "new" | null>(null);
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["substitute-records"] });
  const [resending, setResending] = useState<number | null>(null);
  const resend = async (r: SubstituteRecord) => {
    setResending(r.id);
    try {
      const updated: SubstituteRecord = await call(`substitute-records/${r.id}/icta-sync`, { method: "POST" });
      toast({ title: updated.ictaSync?.status === "sent" ? "已送到講師平台" : "還是沒送成功", description: updated.ictaSync?.message, variant: updated.ictaSync?.status === "sent" ? undefined : "destructive" });
      refresh();
    } catch (err: any) { toast({ title: "重送失敗", description: err?.message, variant: "destructive" }); }
    finally { setResending(null); }
  };

  const open = (record: SubstituteRecord | "new") => {
    setForm(record === "new" ? blank() : { originalTeacherId: String(record.originalTeacherId), substituteTeacherId: String(record.substituteTeacherId), classDate: record.classDate, amount: String(record.amount), companyFee: record.companyFee > 0 ? String(record.companyFee) : "", note: record.note ?? "" });
    setEditing(record);
  };
  const save = async () => {
    setSaving(true);
    try {
      const body = { salesOrderId: orderId, originalTeacherId: Number(form.originalTeacherId), substituteTeacherId: Number(form.substituteTeacherId), classDate: form.classDate, amount: Number(form.amount), companyFee: form.companyFee, note: form.note };
      if (editing === "new") await post("substitute-records", body);
      else if (editing) await post(`substitute-records/${editing.id}`, body, "PATCH");
      toast({ title: editing === "new" ? "已登記代課" : "已修改" });
      setEditing(null); refresh();
    } catch (e: any) { toast({ title: "儲存失敗", description: e.message, variant: "destructive" }); }
    finally { setSaving(false); }
  };
  const remove = async (record: SubstituteRecord) => {
    if (!window.confirm(`刪除這筆代課登記？（${record.classDate}・${record.originalTeacherName} → ${record.substituteTeacherName}・${money(record.amount)}）`)) return;
    try { await call(`substitute-records/${record.id}`, { method: "DELETE" }); toast({ title: "已刪除" }); refresh(); }
    catch (e: any) { toast({ title: "刪除失敗", description: e.message, variant: "destructive" }); }
  };
  const fee = Number(form.companyFee) || 0;
  const feeOk = fee >= 0 && fee < Number(form.amount);
  const valid = form.originalTeacherId && form.substituteTeacherId && form.originalTeacherId !== form.substituteTeacherId && form.classDate && Number(form.amount) > 0 && feeOk;

  return (
    <Card data-testid="card-substitute-records">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-lg flex items-center gap-2"><GraduationCap className="h-5 w-5" />代課（{records.length}）</CardTitle>
        <Button size="sm" variant="outline" onClick={() => open("new")} data-testid="button-add-substitute"><Plus className="mr-1 h-4 w-4" />登記代課</Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {records.length === 0 ? (
          <p className="text-sm text-muted-foreground">這張單有老師請別的老師代課、代課費先轉給公司再由公司轉給代課老師時，在這裡登記。財務就看得到要收哪一筆、要轉給誰。</p>
        ) : records.map(r => (
          <div key={r.id} className="rounded-md border p-3 flex flex-wrap items-start gap-x-4 gap-y-2" data-testid={`row-substitute-${r.id}`}>
            <div className="min-w-0 flex-1 basis-56">
              <div className="font-medium">{r.classDate}・{r.originalTeacherName} → {r.substituteTeacherName}・{substituteSplitText(r)}</div>
              {r.note && <div className="text-sm text-muted-foreground break-words">{r.note}</div>}
              <SubstituteMoneyTrail record={r} />
              {r.ictaSync && (
                <div className={`mt-1 flex flex-wrap items-center gap-2 text-xs ${r.ictaSync.status === "sent" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`} data-testid={`text-substitute-icta-${r.id}`}>
                  <span>講師平台：{r.ictaSync.status === "sent" ? "" : "還沒通知。"}{r.ictaSync.message}</span>
                  {r.ictaSync.status !== "sent" && <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={resending === r.id} onClick={() => resend(r)} data-testid={`button-substitute-icta-resend-${r.id}`}>{resending === r.id ? "重送中…" : "重送"}</Button>}
                </div>
              )}
            </div>
            <SubstituteStageBadge record={r} />
            {!r.receiptVoucherId && !r.paymentVoucherId && (
              <div className="flex gap-1">
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => open(r)} aria-label="修改代課登記"><Pencil className="h-4 w-4" /></Button>
                <Button variant="ghost" size="icon" className="h-8 w-8 text-red-600" onClick={() => remove(r)} aria-label="刪除代課登記"><Trash2 className="h-4 w-4" /></Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>

      <DocWindow open={editing !== null} onClose={() => setEditing(null)} name={editing === "new" ? "登記代課" : "修改代課登記"} layoutKey="代課登記"
        footer={<>
          <Button variant="outline" onClick={() => setEditing(null)}>取消</Button>
          <Button disabled={!valid || saving} onClick={save} data-testid="button-save-substitute">{saving ? "儲存中…" : "儲存"}</Button>
        </>}>
        <div className="space-y-4">
          <div>
            <label className="text-sm font-medium">原本的老師（把代課費轉給公司的人）*</label>
            <MasterLookup source="teachers" value={form.originalTeacherId} onValueChange={v => setForm(f => ({ ...f, originalTeacherId: v }))} clearable={false} placeholder="選老師" data-testid="select-substitute-original" />
          </div>
          <div>
            <label className="text-sm font-medium">代課的老師（公司要轉錢給他的人）*</label>
            <MasterLookup source="teachers" value={form.substituteTeacherId} onValueChange={v => setForm(f => ({ ...f, substituteTeacherId: v }))} clearable={false} placeholder="選老師" data-testid="select-substitute-teacher" />
            {form.originalTeacherId && form.originalTeacherId === form.substituteTeacherId && <p className="mt-1 text-xs text-red-600">兩位老師不能是同一位</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium" htmlFor="substitute-date">代課日期 *</label>
              <Input id="substitute-date" type="date" value={form.classDate} onChange={e => setForm(f => ({ ...f, classDate: e.target.value }))} />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="substitute-amount">代課費 *</label>
              <Input id="substitute-amount" type="number" inputMode="decimal" min="0" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} placeholder="原老師要轉進來的金額" />
            </div>
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="substitute-fee">公司留存</label>
            <Input id="substitute-fee" type="number" inputMode="decimal" min="0" value={form.companyFee} onChange={e => setForm(f => ({ ...f, companyFee: e.target.value }))} placeholder="沒有留就不用填" data-testid="input-substitute-fee" />
            {Number(form.amount) > 0 && (feeOk
              ? <p className="mt-1 text-xs text-muted-foreground">公司要轉給代課老師 {money(Number(form.amount) - fee)}{fee > 0 ? `，公司留 ${money(fee)}` : ""}</p>
              : <p className="mt-1 text-xs text-red-600">公司留存要小於代課費</p>)}
          </div>
          <div>
            <label className="text-sm font-medium" htmlFor="substitute-note">備註</label>
            <Input id="substitute-note" value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="例如：第 5 週、三年級" />
          </div>
          <p className="text-xs text-muted-foreground">錢進來、轉出去不用在這裡改：財務開收款單、付款單時勾這一筆，狀態會自動更新。</p>
        </div>
      </DocWindow>
    </Card>
  );
}
