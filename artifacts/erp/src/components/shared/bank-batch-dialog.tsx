import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Download, Plus, Trash2 } from "lucide-react";

type Kind = "service-fees" | "payment-requests" | "salary-slips";
interface Payer { id: number; label: string; bankCode: string; accountNumberMasked: string; taxId: string; accountName: string }
interface Preview {
  rows: Array<{ refs: string[]; bankCode: string; accountNumberMasked: string; name: string; amount: number; notify: boolean; memo: string }>;
  problems: Array<{ ref: string; payeeName: string; amount: number; reasons: string[] }>;
  total: number;
}

const selectClass = "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
const money = (n: number) => `$${Math.round(Number(n) || 0).toLocaleString()}`;
const today = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/erp-api/bank-batch/${path}`, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  if (response.status === 204) return undefined as T;
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || `HTTP ${response.status}`);
  return json as T;
}

const emptyPayer = { bankCode: "", accountNumber: "", taxId: "", accountName: "" };

/**
 * 把勾選的單匯出成國泰世華網銀「整批付款」可以直接上傳的檔案。
 * 只下載檔案，不會把單據改成已付款；匯款由使用者自己在網銀上傳、放行。
 */
export function BankBatchDialog({ open, onOpenChange, kind, ids }: { open: boolean; onOpenChange: (open: boolean) => void; kind: Kind; ids: number[] }) {
  const { toast } = useToast();
  const [payers, setPayers] = useState<Payer[]>([]);
  const [payerId, setPayerId] = useState("");
  const [addingPayer, setAddingPayer] = useState(false);
  const [payerForm, setPayerForm] = useState(emptyPayer);
  const [payDate, setPayDate] = useState(today());
  const [feeMode, setFeeMode] = useState<"15" | "13">("15");
  const [merge, setMerge] = useState(true);
  const [notify, setNotify] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const request = { kind, ids, feeMode, merge, notify };
  const idsKey = ids.join(",");

  useEffect(() => {
    if (!open) return;
    setPayDate(today());
    api<Payer[]>("payers").then(list => {
      setPayers(list);
      setPayerId(current => current && list.some(p => String(p.id) === current) ? current : list[0] ? String(list[0].id) : "");
      setAddingPayer(list.length === 0);
    }).catch(e => setError(e.message));
  }, [open]);

  useEffect(() => {
    if (!open || ids.length === 0) return;
    let cancelled = false;
    setPreview(null); setError("");
    api<Preview>("preview", { method: "POST", body: JSON.stringify(request) })
      .then(p => { if (!cancelled) setPreview(p); })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind, idsKey, feeMode, merge, notify]);

  const savePayer = async () => {
    setBusy(true);
    try {
      const created = await api<Payer>("payers", { method: "POST", body: JSON.stringify(payerForm) });
      setPayers(list => [...list, created]);
      setPayerId(String(created.id));
      setPayerForm(emptyPayer);
      setAddingPayer(false);
    } catch (e: any) { toast({ title: "付款帳戶沒有存成功", description: e?.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const removePayer = async () => {
    const target = payers.find(p => String(p.id) === payerId);
    if (!target || !window.confirm(`刪除付款帳戶「${target.label}」？`)) return;
    try {
      await api(`payers/${target.id}`, { method: "DELETE" });
      const rest = payers.filter(p => p.id !== target.id);
      setPayers(rest);
      setPayerId(rest[0] ? String(rest[0].id) : "");
      setAddingPayer(rest.length === 0);
    } catch (e: any) { toast({ title: "刪除失敗", description: e?.message, variant: "destructive" }); }
  };

  const download = async () => {
    setBusy(true);
    try {
      const response = await fetch("/erp-api/bank-batch/file", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...request, payerId: Number(payerId), payDate }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `HTTP ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `國泰整批付款_${payDate.replace(/-/g, "")}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast({ title: `已下載 ${preview?.rows.length ?? 0} 筆匯款的檔案`, description: "到國泰網銀「整批付款」上傳這個檔案。匯出去之後，記得回來把這些單按付款。" });
    } catch (e: any) { toast({ title: "沒有產生檔案", description: e?.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const rows = preview?.rows ?? [];
  const problems = preview?.problems ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="md:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>匯出網銀整批付款檔（國泰世華）</DialogTitle></DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="bank-batch-payer">公司付款帳戶</Label>
              <div className="flex gap-2">
                <select id="bank-batch-payer" className={selectClass} value={payerId} onChange={e => setPayerId(e.target.value)} disabled={payers.length === 0}>
                  {payers.length === 0 && <option value="">還沒有設定</option>}
                  {payers.map(p => <option key={p.id} value={p.id}>{p.label}（{p.accountNumberMasked}）</option>)}
                </select>
                <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="新增付款帳戶" title="新增付款帳戶" onClick={() => setAddingPayer(v => !v)}><Plus className="h-4 w-4" /></Button>
                {payerId && <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="刪除這個付款帳戶" title="刪除這個付款帳戶" onClick={removePayer}><Trash2 className="h-4 w-4" /></Button>}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bank-batch-date">預定交易日期</Label>
              <Input id="bank-batch-date" type="date" value={payDate} onChange={e => setPayDate(e.target.value)} />
            </div>
          </div>

          {addingPayer && (
            <div className="rounded-lg border bg-muted/40 p-3 space-y-3">
              <div className="font-medium">新增公司付款帳戶（只要設定一次）</div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="payer-bank-code">付款行通匯代碼（7 碼）</Label>
                  <Input id="payer-bank-code" inputMode="numeric" maxLength={7} placeholder="例如 0130017" value={payerForm.bankCode} onChange={e => setPayerForm({ ...payerForm, bankCode: e.target.value })} />
                  <p className="text-xs text-muted-foreground">國泰世華 013 加上開戶分行 4 碼。</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="payer-account">付款帳號（12 碼）</Label>
                  <Input id="payer-account" inputMode="numeric" maxLength={14} autoComplete="off" value={payerForm.accountNumber} onChange={e => setPayerForm({ ...payerForm, accountNumber: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="payer-tax-id">公司統編</Label>
                  <Input id="payer-tax-id" maxLength={10} value={payerForm.taxId} onChange={e => setPayerForm({ ...payerForm, taxId: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="payer-name">戶名</Label>
                  <Input id="payer-name" maxLength={35} value={payerForm.accountName} onChange={e => setPayerForm({ ...payerForm, accountName: e.target.value })} />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                {payers.length > 0 && <Button type="button" variant="ghost" onClick={() => setAddingPayer(false)}>取消</Button>}
                <Button type="button" onClick={savePayer} disabled={busy || !payerForm.bankCode || !payerForm.accountNumber || !payerForm.taxId || !payerForm.accountName}>儲存付款帳戶</Button>
              </div>
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="bank-batch-fee">匯款手續費</Label>
              <select id="bank-batch-fee" className={selectClass} value={feeMode} onChange={e => setFeeMode(e.target.value as "15" | "13")}>
                <option value="15">公司另外付（外加）</option>
                <option value="13">從匯款金額扣（內扣）</option>
              </select>
            </div>
            <label className="flex items-center gap-2 md:pt-7 min-h-11">
              <input type="checkbox" className="h-4 w-4" checked={merge} onChange={e => setMerge(e.target.checked)} />
              同一個帳戶合併成一筆匯款
            </label>
            <label className="flex items-center gap-2 md:pt-7 min-h-11">
              <input type="checkbox" className="h-4 w-4" checked={notify} onChange={e => setNotify(e.target.checked)} />
              用 e-mail 通知收款人
            </label>
          </div>

          {error && <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive" role="alert">{error}</div>}
          {!preview && !error && <div className="text-muted-foreground">整理中…</div>}

          {preview && (
            <>
              <div className="font-medium">會進檔案的匯款：{rows.length} 筆，合計 {money(preview.total)}</div>
              {rows.length > 0 && (
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-left">
                      <tr><th className="px-3 py-2">收款人</th><th className="px-3 py-2">銀行代碼</th><th className="px-3 py-2">帳號</th><th className="px-3 py-2 text-right">金額</th><th className="px-3 py-2">備註</th></tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={i} className="border-t">
                          <td className="px-3 py-2">{r.name}</td>
                          <td className="px-3 py-2 tabular-nums">{r.bankCode}</td>
                          <td className="px-3 py-2 tabular-nums">{r.accountNumberMasked}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{money(r.amount)}</td>
                          <td className="px-3 py-2 text-muted-foreground">{r.memo}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {problems.length > 0 && (
                <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 space-y-1" role="alert">
                  <div className="font-medium">有 {problems.length} 筆不會進檔案，請先補資料或另外處理：</div>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {problems.map((p, i) => <li key={i}>{p.ref}　{p.payeeName}　{money(p.amount)}：{p.reasons.join("、")}</li>)}
                  </ul>
                </div>
              )}
            </>
          )}
          <p className="text-xs text-muted-foreground">這裡只產生檔案，不會匯款，也不會把單據改成已付款。上傳到網銀後請核對筆數與總金額再放行。</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>關閉</Button>
          <Button onClick={download} disabled={busy || rows.length === 0 || !payerId || !payDate}><Download className="h-4 w-4 mr-1" />{busy ? "處理中…" : `下載檔案（${rows.length} 筆）`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
