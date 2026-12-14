import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { post } from "@/lib/call";

interface ImportResult {
  applied: boolean; total: number; created: number; filled: number; matched: number; skippedRows: number;
  bankDiffers: string[]; badAccount: string[]; ambiguous: string[];
  preview: { create: string[]; fill: Array<{ name: string; filled: string[] }> };
}

/** 清冊的欄位名稱（開頭相同就算）→ 老師資料的欄位 */
const COLUMNS: Array<[string, string]> = [
  ["人員編號", "teacherId"], ["姓名", "name"], ["本次合作職位", "position"], ["通訊住址", "address"], ["聯絡電話", "phone"],
  ["專業技能", "skills"], ["匯款銀行", "bankName"], ["戶頭名稱", "bankAccountName"], ["銀行帳號", "bankAccountNumber"], ["分行", "bankBranch"],
  ["其他配合職位", "otherPositions"], ["推薦人", "referrer"], ["相關教學經歷", "teachingExperience"], ["期望教課區域", "preferredArea"],
  ["電子信箱", "email"], ["出生年月日", "dateOfBirth"], ["戶籍地址", "registeredAddress"], ["身分證字號", "idNumber"], ["備註", "notes"],
];

/** 讀 Excel：找到有「人員編號」「姓名」的那一列當標題，底下每一列轉成一位老師 */
async function readRoster(file: File): Promise<Array<Record<string, string>>> {
  const XLSX = await import("xlsx");
  const book = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheet = book.Sheets[book.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "" });
  const text = (value: unknown) => String(value ?? "").trim();
  const headerIndex = grid.findIndex((row) => row.some((cell) => text(cell) === "姓名") && row.some((cell) => text(cell).startsWith("人員編號")));
  if (headerIndex < 0) throw new Error("這個檔案找不到「人員編號」和「姓名」欄位，請確認是老師人員清冊");
  const columns = new Map<number, string>();
  grid[headerIndex].forEach((cell, index) => {
    const header = text(cell);
    const hit = COLUMNS.find(([prefix, field]) => header.startsWith(prefix) && ![...columns.values()].includes(field));
    if (hit) columns.set(index, hit[1]);
  });
  const rows: Array<Record<string, string>> = [];
  for (const line of grid.slice(headerIndex + 1)) {
    const row: Record<string, string> = {};
    for (const [index, field] of columns) { const value = text(line[index]); if (value) row[field] = value; }
    if (row.teacherId && row.name) rows.push(row);
  }
  if (rows.length === 0) throw new Error("清冊裡沒有讀到任何老師");
  return rows;
}

/** 老師管理頁右上角：匯入老師人員清冊（Excel）。先預覽，確認後才寫入；對得上的只補空欄位，對不上的新增 */
export function TeacherRosterImportButton() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Array<Record<string, string>> | null>(null);
  const [fileName, setFileName] = useState("");
  const preview = useMutation({
    mutationFn: async (file: File) => {
      const parsed = await readRoster(file);
      setRows(parsed);
      return post<ImportResult>("teachers/import-roster", { rows: parsed, apply: false });
    },
    onError: (e: Error) => { toast({ title: "讀取清冊失敗", description: e.message, variant: "destructive" }); setRows(null); },
  });
  const apply = useMutation({
    mutationFn: () => post<ImportResult>("teachers/import-roster", { rows, apply: true }),
    onSuccess: (r) => {
      toast({ title: "匯入完成", description: `新增 ${r.created} 位、補資料 ${r.filled} 位` });
      queryClient.invalidateQueries({ queryKey: ["/erp-api/teachers"] });
      queryClient.invalidateQueries({ queryKey: ["master-lookup", "teachers"] });
      setRows(null); preview.reset();
    },
    onError: (e: Error) => toast({ title: "匯入失敗", description: e.message, variant: "destructive" }),
  });
  const result = preview.data;
  const open = preview.isPending || rows !== null;
  const nothing = result && result.created === 0 && result.filled === 0;
  const close = () => { if (apply.isPending) return; setRows(null); preview.reset(); };
  return (
    <>
      <input ref={input} type="file" accept=".xlsx,.xls" className="hidden" data-testid="input-teacher-roster-file"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) { setFileName(file.name); preview.reset(); preview.mutate(file); } }} />
      <Button variant="outline" onClick={() => input.current?.click()} disabled={preview.isPending} data-testid="button-teacher-roster-import">
        <FileUp size={16} className="mr-1" />匯入老師清冊
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>匯入老師清冊</DialogTitle></DialogHeader>
          {preview.isPending && <div className="py-6 text-center text-muted-foreground">正在讀取 {fileName}…</div>}
          {result && (
            <div className="space-y-3 text-sm">
              <div>
                {fileName} 共 {result.total} 位老師：<b>要新增 {result.created} 位</b>、系統裡已經有的 {result.matched} 位（其中<b>要補資料 {result.filled} 位</b>）。
                已經有的只會補空著的欄位，已經填的不會蓋掉。
              </div>
              {result.preview.create.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要新增（{result.created} 位）</div>
                  <div className="max-h-40 overflow-y-auto rounded border p-2">{result.preview.create.join("、")}</div>
                </div>
              )}
              {result.preview.fill.length > 0 && (
                <div>
                  <div className="mb-1 font-medium">要補資料（{result.filled} 位）</div>
                  <ul className="max-h-40 overflow-y-auto rounded border p-2">{result.preview.fill.map((f, i) => <li key={i}>{f.name}　<span className="text-muted-foreground">{f.filled.join("、")}</span></li>)}</ul>
                </div>
              )}
              {result.bankDiffers.length > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                  <div className="font-medium">系統裡的銀行帳號跟清冊不一樣、沒有蓋掉的 {result.bankDiffers.length} 位（請人工核對）</div>
                  <div className="max-h-32 overflow-y-auto">{result.bankDiffers.join("、")}</div>
                </div>
              )}
              {result.badAccount.length > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                  <div className="font-medium">清冊的銀行帳號欄不是帳號、帳號沒有匯入的 {result.badAccount.length} 位</div>
                  <div className="max-h-32 overflow-y-auto">{result.badAccount.join("、")}</div>
                </div>
              )}
              {result.ambiguous.length > 0 && (
                <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                  <div className="font-medium">分不出是誰、沒有處理的 {result.ambiguous.length} 筆</div>
                  <ul className="max-h-32 list-disc overflow-y-auto pl-5">{result.ambiguous.map((s, i) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {nothing && <div className="rounded-md bg-muted p-2">清冊上的老師系統裡都有了，也沒有需要補的資料。</div>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={apply.isPending}>{nothing ? "關閉" : "取消"}</Button>
            {result && !nothing && (
              <Button onClick={() => apply.mutate()} disabled={apply.isPending} data-testid="button-teacher-roster-apply">
                {apply.isPending ? "匯入中…" : `確認匯入（新增 ${result.created}、補資料 ${result.filled}）`}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
