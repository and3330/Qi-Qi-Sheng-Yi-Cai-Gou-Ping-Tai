import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { call, post } from "@/lib/call";

interface SyncResult {
  applied: boolean; total: number; created: number; filled: number; matched: number;
  ambiguous: string[]; onlyInErp: Array<{ id: number; teacherId: string; name: string }>;
  withBank?: number; bankNote?: string | null; bankDiffers?: string[];
  preview: { create: Array<{ teacherId: string; name: string }>; fill: Array<{ name: string; filled: string[] }> };
}

/** 老師管理頁右上角：跟 ICTA PRO 的講師清單同步（以姓名比對），先預覽、確認後才寫入 */
export function IctaTeacherSyncButton() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data: status } = useQuery<{ configured: boolean }>({ queryKey: ["icta-status"], queryFn: () => call<{ configured: boolean }>("icta-status"), staleTime: 60_000 });
  const preview = useMutation({ mutationFn: () => post<SyncResult>("icta-teachers/preview") });
  const apply = useMutation({
    mutationFn: () => post<SyncResult>("icta-teachers/sync"),
    onSuccess: (r) => {
      toast({ title: "同步完成", description: `新增 ${r.created} 位、補資料 ${r.filled} 位` });
      queryClient.invalidateQueries({ queryKey: ["/erp-api/teachers"] });
      setOpen(false);
    },
    onError: (e: Error) => toast({ title: "同步失敗", description: e.message, variant: "destructive" }),
  });
  if (!status?.configured) return null;
  const result = preview.data;
  const nothing = result && result.created === 0 && result.filled === 0;
  return (
    <>
      <Button variant="outline" onClick={() => { setOpen(true); preview.reset(); preview.mutate(); }} data-testid="button-icta-teacher-sync">
        <RefreshCw size={16} className="mr-1" />跟 ICTA PRO 同步老師
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>跟 ICTA PRO 同步老師清單</DialogTitle></DialogHeader>
          {preview.isPending && <div className="py-6 text-center text-muted-foreground">正在讀取 ICTA PRO 的講師清單…</div>}
          {preview.isError && <div className="rounded-md bg-red-50 p-3 text-sm text-red-800">{(preview.error as Error).message}</div>}
          {result && (
            <div className="space-y-3 text-sm">
              <div>ICTA PRO 共 {result.total} 位已核准的講師，用姓名比對：對得上 {result.matched} 位、<b>要新增 {result.created} 位</b>、<b>要補資料 {result.filled} 位</b>。只會補 ERP 空著的專長、偏好地區、教學經歷與銀行帳戶，已經填的不會蓋掉。{!result.bankNote && <> ICTA PRO 有填銀行帳戶的講師 {result.withBank ?? 0} 位。</>}</div>
              {result.bankNote && <div className="rounded-md bg-amber-50 p-2 text-amber-900">{result.bankNote}</div>}
              {(result.bankDiffers?.length ?? 0) > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                  <div className="font-medium">ERP 的銀行帳號跟 ICTA PRO 不一樣、沒有蓋掉的 {result.bankDiffers!.length} 位（請人工核對）</div>
                  <div className="max-h-32 overflow-y-auto">{result.bankDiffers!.join("、")}</div>
                </div>
              )}
              {result.preview.create.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要新增到 ERP</div>
                  <div className="max-h-40 overflow-y-auto rounded border p-2">{result.preview.create.map((c) => c.name).join("、")}</div>
                </div>
              )}
              {result.preview.fill.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要補資料</div>
                  <ul className="max-h-40 overflow-y-auto rounded border p-2">{result.preview.fill.map((f) => <li key={f.name}>{f.name}　<span className="text-muted-foreground">{f.filled.join("、")}</span></li>)}</ul>
                </div>
              )}
              {result.ambiguous.length > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                  <div className="font-medium">分不出是誰、沒有處理的</div>
                  <ul className="list-disc pl-5">{result.ambiguous.map((s, i) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {result.onlyInErp.length > 0 && (
                <div className="rounded-md bg-slate-50 p-2 text-slate-700">
                  <div className="font-medium">ERP 有、但 ICTA PRO 沒有的 {result.onlyInErp.length} 位（要請老師自己到 ICTA PRO 註冊，ERP 不能代建帳號）</div>
                  <div className="max-h-32 overflow-y-auto">{result.onlyInErp.map((t) => t.name).join("、")}</div>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>關閉</Button>
            <Button onClick={() => apply.mutate()} disabled={!result || !!nothing || apply.isPending} data-testid="button-icta-teacher-apply">
              {apply.isPending ? "同步中…" : nothing ? "沒有要同步的" : "確認同步"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
