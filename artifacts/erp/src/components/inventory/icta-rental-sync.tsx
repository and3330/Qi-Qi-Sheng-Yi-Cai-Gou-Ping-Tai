import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { call, post } from "@/lib/call";

/** 資產上的租借現況（從 ICTA PRO 同步來的） */
export interface RentalHolder { orderId: number; name: string; role: string; borrowDate: string; dueDate: string; quantity: number; overdue: boolean }
export interface RentalInfo {
  status: string; statusLabel: string; category: string; gameTypes: string[]; imageUrl: string; accessories: string;
  quantity: number; borrowedQuantity: number; holders: RentalHolder[]; syncedAt: string;
}
interface PullResult {
  applied: boolean; total: number; created: number; updated: number; unchanged: number; pushedNew: number; pushedChanges: number;
  skipped: string[]; missing: Array<{ id: number; itemCode: string; itemName: string }>;
  preview: { create: Array<{ itemCode: string; itemName: string; statusLabel: string }>; update: Array<{ itemCode: string; itemName: string; changes: string[] }>; pushCreate: Array<{ itemCode: string; itemName: string }> };
}
interface Status { configured: boolean; linkedCount: number; lastSyncedAt: string | null; holders: Array<RentalHolder & { itemCode: string; itemName: string }> }

const shortDate = (iso: string) => (iso || "").slice(5, 10).replace("-", "/");
const STATUS_TONE: Record<string, string> = {
  available: "bg-emerald-100 text-emerald-800", paused: "bg-amber-100 text-amber-800", review: "bg-amber-100 text-amber-800",
  spare: "bg-slate-100 text-slate-700", retired: "bg-slate-100 text-slate-500",
};

/** 列表上的小標：租借狀態，以及誰借走了 */
export function RentalBadge({ info }: { info: RentalInfo | null | undefined }) {
  if (!info) return null;
  const holders = Array.isArray(info.holders) ? info.holders : [];
  const overdue = holders.some((h) => h.overdue);
  return (
    <span className="ml-2 inline-flex items-center gap-1 align-middle" data-testid="rental-badge">
      {holders.length > 0 ? (
        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${overdue ? "bg-red-100 text-red-800" : "bg-sky-100 text-sky-800"}`}>
          {overdue ? "逾期：" : "借出："}{holders.map((h) => h.name || "（沒有姓名）").join("、")}（應還 {shortDate(holders[0].dueDate)}）
        </span>
      ) : (
        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[info.status] || "bg-slate-100 text-slate-700"}`}>{info.statusLabel}</span>
      )}
    </span>
  );
}

/** 資產內容視窗裡的租借現況區塊 */
export function RentalDetail({ info }: { info: RentalInfo | null | undefined }) {
  if (!info) return null;
  const holders = Array.isArray(info.holders) ? info.holders : [];
  return (
    <div className="rounded-md border p-3 text-sm" data-testid="rental-detail">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-medium">租借現況（ICTA PRO）</span>
        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[info.status] || "bg-slate-100 text-slate-700"}`}>{info.statusLabel}</span>
        <span className="text-xs text-muted-foreground">數量 {info.quantity}，借出中 {info.borrowedQuantity}</span>
      </div>
      {info.imageUrl && <img src={info.imageUrl} alt="" className="mb-2 h-24 w-24 rounded object-cover" referrerPolicy="no-referrer" />}
      {(info.category || info.gameTypes?.length > 0) && <div className="text-muted-foreground">{[info.category, ...(info.gameTypes || [])].filter(Boolean).join("｜")}</div>}
      {info.accessories && <div className="text-muted-foreground">配件：{info.accessories}</div>}
      {holders.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {holders.map((h) => (
            <li key={`${h.orderId}-${h.name}`} className={h.overdue ? "text-red-700" : ""}>
              {h.name || "（沒有姓名）"} 借走 {h.quantity} 盒，{shortDate(h.borrowDate)} 借、應還 {shortDate(h.dueDate)}{h.overdue ? "（逾期）" : ""}
            </li>
          ))}
        </ul>
      ) : <div className="mt-2 text-muted-foreground">目前沒有人借走。</div>}
      <div className="mt-2 text-xs text-muted-foreground">上次同步：{info.syncedAt ? new Date(info.syncedAt).toLocaleString("zh-TW") : "-"}。在這裡改名稱，下次同步會推到 ICTA PRO；租借狀態與誰借走以 ICTA PRO 為準。</div>
    </div>
  );
}

/** 資產登記冊右上角的按鈕：先預覽、確認後才寫入 */
export function IctaRentalSyncButton({ onDone }: { onDone?: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data: status } = useQuery<Status>({ queryKey: ["icta-rental-status"], queryFn: () => call<Status>("icta-rental/status"), staleTime: 60_000 });
  const preview = useMutation({ mutationFn: () => post<PullResult>("icta-rental/preview") });
  const apply = useMutation({
    mutationFn: () => post<PullResult>("icta-rental/sync"),
    onSuccess: (r) => {
      toast({ title: "同步完成", description: `從 ICTA PRO 新增 ${r.created} 筆、更新 ${r.updated} 筆；推到 ICTA PRO ${r.pushedNew + r.pushedChanges} 筆${r.skipped.length > 0 ? `；有 ${r.skipped.length} 筆沒處理` : ""}` });
      onDone?.();
      queryClient.invalidateQueries({ queryKey: ["icta-rental-status"] });
      setOpen(false);
    },
    onError: (e: Error) => toast({ title: "同步失敗", description: e.message, variant: "destructive" }),
  });
  if (!status?.configured) return null;
  const result = preview.data;
  const nothing = result && result.created === 0 && result.updated === 0 && result.pushedNew === 0;
  return (
    <>
      <Button variant="outline" onClick={() => { setOpen(true); preview.reset(); preview.mutate(); }} data-testid="button-icta-rental-sync">
        <RefreshCw size={16} className="mr-1" />跟 ICTA PRO 同步用品
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>跟 ICTA PRO 同步租借用品</DialogTitle></DialogHeader>
          {preview.isPending && <div className="py-6 text-center text-muted-foreground">正在讀取 ICTA PRO 的用品清單…</div>}
          {preview.isError && <div className="rounded-md bg-red-50 p-3 text-sm text-red-800">{(preview.error as Error).message}</div>}
          {result && (
            <div className="space-y-3 text-sm">
              <div>ICTA PRO 共 {result.total} 筆用品（每盒一筆）：<b>要新增 {result.created} 筆</b>、<b>要更新 {result.updated} 筆</b>、沒變 {result.unchanged} 筆。新增的會建在資產登記冊的「用品器材」類別，成本 0、不提折舊，「位置」欄顯示現在在誰手上。{(result.pushedNew > 0 || result.pushedChanges > 0) && <>另外會<b>推到 ICTA PRO：新資產 {result.pushedNew} 筆、名稱修改 {result.pushedChanges} 筆</b>。</>}</div>
              {result.preview.create.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要新增</div>
                  <ul className="max-h-40 overflow-y-auto rounded border p-2">
                    {result.preview.create.map((c) => <li key={c.itemCode}><span className="font-mono text-xs">{c.itemCode}</span>　{c.itemName}　<span className="text-muted-foreground">{c.statusLabel}</span></li>)}
                  </ul>
                </div>
              )}
              {result.preview.update.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要更新</div>
                  <ul className="max-h-40 overflow-y-auto rounded border p-2">
                    {result.preview.update.map((u) => <li key={u.itemCode}><span className="font-mono text-xs">{u.itemCode}</span>　{u.itemName}　<span className="text-muted-foreground">{u.changes.join("、")}</span></li>)}
                  </ul>
                </div>
              )}
              {result.preview.pushCreate.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要推到 ICTA PRO 的新資產（那邊先是「待確認」，補好照片與類型後再開放借用）</div>
                  <ul className="max-h-40 overflow-y-auto rounded border p-2">
                    {result.preview.pushCreate.map((c) => <li key={c.itemCode}><span className="font-mono text-xs">{c.itemCode}</span>　{c.itemName}</li>)}
                  </ul>
                </div>
              )}
              {result.skipped.length > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                  <div className="font-medium">沒有處理的</div>
                  <ul className="list-disc pl-5">{result.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {result.missing.length > 0 && (
                <div className="rounded-md bg-slate-50 p-2 text-slate-700">
                  <div className="font-medium">ERP 有、但 ICTA PRO 已經沒有的（不會自動刪）</div>
                  <div>{result.missing.map((m) => `${m.itemCode} ${m.itemName}`).join("、")}</div>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>關閉</Button>
            <Button onClick={() => apply.mutate()} disabled={!result || !!nothing || apply.isPending} data-testid="button-icta-rental-apply">
              {apply.isPending ? "同步中…" : nothing ? "沒有要同步的" : "確認同步"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
