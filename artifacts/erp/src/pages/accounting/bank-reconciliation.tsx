import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DocWindow } from "@/components/shared/doc-window";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Plus, Trash2, Link2, Unlink, Wand2, Upload, Sparkles, Check, BookPlus, Undo2, Receipt, GraduationCap, Wallet, FilePlus2, Banknote } from "lucide-react";
import { channelForBankText, payoutLink, type ChannelHint } from "@/lib/bank-channel";
import { MasterLookup } from "@/components/shared/master-lookup";
import { ProjectField } from "@/components/shared/project-field";
import { departmentLabel, selectableDepartments } from "@/lib/select-options";
import { useListDepartments } from "@workspace/erp-api-client-react";
import { LookupSelect } from "@/components/shared/lookup-select";
import { JournalEntryDialog } from "@/components/accounting/journal-entry-dialog";

const api = <T,>(path: string, opts?: RequestInit) =>
  fetch(`/erp-api${path}`, { headers: { "Content-Type": "application/json" }, ...opts })
    .then(async r => {
      if (!r.ok) { const body = await r.json().catch(() => null); throw new Error(body?.error || "請求失敗"); }
      return r.status === 204 ? (undefined as T) : r.json() as Promise<T>;
    });

const uploadForm = (path: string, form: FormData) =>
  fetch(`/erp-api${path}`, { method: "POST", body: form })
    .then(async r => {
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new Error([body?.error || "上傳失敗", ...(body?.errors || [])].join("\n"));
      return body;
    });

const money = (n: number | string | null | undefined) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
/** 跨行費用、手續費這類可以一次入帳到「手續費」的明細 */
const isFeeEntry = (e: { description: string | null; debit: string }) => Number(e.debit) > 0 && /跨行費|手續費|匯費|費用/.test(e.description || "");

interface BankStatement { id: number; bankName: string; accountNumber: string | null; statementDate: string; openingBalance: string; closingBalance: string; status: string; accountId: number | null; periodStart: string | null; periodEnd: string | null; unmatchedCount?: number; }
interface BankEntry { id: number; statementId: number; transactionDate: string; description: string | null; counterparty: string | null; debit: string; credit: string; balance: string; reference: string | null; matchedVoucherId: number | null; matchedJournalEntryId: number | null; matchStatus: string; voucherNumber: string | null; journalEntryNumber?: string | null; journalDescription?: string | null;
  /** 從對方戶名／帳號認出來的老師；認到兩位以上時 teacher 是 null，候選在 teacherCandidates */
  teacher?: { id: number; name: string } | null; teacherBy?: "account" | "name" | null; teacherCandidates?: Array<{ id: number; name: string }>; }
interface LedgerAccount { id: number; accountNumber: string; accountName: string }
interface StatementDetail extends BankStatement { entries: BankEntry[]; account: LedgerAccount | null; bookBalance: number | null; suspenseAccount?: LedgerAccount | null; }
interface TeacherBalances {
  balances: Array<{ teacherId: number; teacherName: string; received: number; paidOut: number; balance: number }>;
  lines: Array<{ journalEntryId: number; entryNumber: string; date: string; description: string | null; teacherId: number; teacherName: string; accountName: string; received: number; paidOut: number }>;
}
interface AiSuggestion { entryId: number; entryDescription: string | null; entryDate: string; amount: number; voucherId: number; voucherNumber: string; confidence: string; reason: string; }
interface JournalCandidate { id: number; entryNumber: string; date: string; description: string | null; signedAmount: number; voucherId: number | null; }

const emptyStmtForm = { accountId: "", bankName: "", statementDate: "", openingBalance: "", closingBalance: "" };

export default function BankReconciliationPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [createFile, setCreateFile] = useState<File | null>(null);
  const [entryOpen, setEntryOpen] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  // 從收付款單存檔回來會帶 ?statement=：直接打開那張對帳單
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const id = Number(new URLSearchParams(window.location.search).get("statement"));
    return Number.isInteger(id) && id > 0 ? id : null;
  });
  const [matchingEntry, setMatchingEntry] = useState<BankEntry | null>(null);
  // 金流通路清單：用來認出「綠界」「藍新」這類撥款，沒權限看就不顯示入口
  const { data: payChannels = [] } = useQuery({
    queryKey: ["/integrations/channels", "bank-hint"], retry: false, staleTime: 300_000,
    queryFn: async (): Promise<ChannelHint[]> => { const r = await fetch("/erp-api/integrations/channels"); return r.ok ? ((await r.json()).channels ?? []) : []; },
  });
  const [matchVoucherId, setMatchVoucherId] = useState("");
  const [stmtForm, setStmtForm] = useState(emptyStmtForm);
  const [entryRows, setEntryRows] = useState([{ transactionDate: "", description: "", debit: "", credit: "", reference: "" }]);
  const [aiSuggestions, setAiSuggestions] = useState<AiSuggestion[]>([]);
  const [postingEntry, setPostingEntry] = useState<BankEntry | null>(null);
  const [batchIds, setBatchIds] = useState<number[] | null>(null);
  const [, navigate] = useLocation();
  const [postForm, setPostForm] = useState({ accountId: "", bankAccountId: "", description: "", projectId: "", teacherId: "" });
  const [balancesOpen, setBalancesOpen] = useState(false);
  const [viewEntryId, setViewEntryId] = useState<number | null>(null);
  const [balanceTeacherId, setBalanceTeacherId] = useState<number | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["bank-statement", selectedId] });
    qc.invalidateQueries({ queryKey: ["bank-statements"] });
    qc.invalidateQueries({ queryKey: ["bank-teacher-balances"] });
  };

  const { data: statements = [] } = useQuery<BankStatement[]>({ queryKey: ["bank-statements"], queryFn: () => api("/bank-statements") });
  const { data: detail } = useQuery<StatementDetail>({ queryKey: ["bank-statement", selectedId], queryFn: () => api(`/bank-statements/${selectedId}`), enabled: !!selectedId });
  const { data: teacherBalances } = useQuery<TeacherBalances>({ queryKey: ["bank-teacher-balances"], queryFn: () => api("/bank-reconciliation/teacher-balances"), enabled: balancesOpen });
  const { data: vouchers = [] } = useQuery<any[]>({ queryKey: ["vouchers"], queryFn: () => api("/vouchers"), enabled: matchOpen });
  const { data: candidates } = useQuery<{ journals: JournalCandidate[] }>({
    queryKey: ["bank-entry-candidates", matchingEntry?.id],
    queryFn: () => api(`/bank-reconciliation/entries/${matchingEntry!.id}/candidates`),
    enabled: matchOpen && !!matchingEntry,
  });

  const summary = useMemo(() => {
    const entries = detail?.entries || [];
    const unmatched = entries.filter(e => e.matchStatus === "Unmatched");
    return {
      matched: entries.filter(e => e.matchStatus === "Matched").length,
      posted: entries.filter(e => e.matchStatus === "Posted").length,
      unmatched: unmatched.length,
      unmatchedIn: unmatched.reduce((s, e) => s + Number(e.credit || 0), 0),
      unmatchedOut: unmatched.reduce((s, e) => s + Number(e.debit || 0), 0),
      fees: unmatched.filter(isFeeEntry),
      // 認得出是哪位老師轉進來、還沒對到任何單據的存入
      teacherDeposits: unmatched.filter(e => Number(e.credit) > 0 && !!e.teacher),
    };
  }, [detail]);
  const checkedEntries = (detail?.entries || []).filter(e => checked.has(e.id));
  const checkedDeposit = checkedEntries.length > 0 && Number(checkedEntries[0].credit) > 0;
  const checkedMixed = checkedEntries.some(e => (Number(e.credit) > 0) !== checkedDeposit);
  const visibleEntries = (detail?.entries || []).filter(e => !onlyUnmatched || e.matchStatus === "Unmatched");

  const createStmt = useMutation({
    mutationFn: async () => {
      if (createFile) {
        const form = new FormData();
        form.append("file", createFile);
        if (stmtForm.accountId) form.append("accountId", stmtForm.accountId);
        if (stmtForm.bankName) form.append("bankName", stmtForm.bankName);
        return uploadForm("/bank-statements/import", form);
      }
      return api<{ id: number }>("/bank-statements", { method: "POST", body: JSON.stringify(stmtForm) });
    },
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["bank-statements"] });
      setCreateOpen(false);
      const newId = data?.statementId ?? data?.id;
      if (newId) setSelectedId(newId);
      toast({
        title: data?.imported != null ? `已建立對帳單，匯入 ${data.imported} 筆明細` : "已建立銀行對帳單",
        description: data?.errors?.length ? data.errors.join("\n") : (data?.imported != null ? "下一步：按「自動對帳」" : undefined),
      });
    },
    onError: (err: any) => toast({ title: "建立失敗", description: err.message, variant: "destructive" }),
  });
  const bindAccount = useMutation({
    mutationFn: (accountId: string) => api(`/bank-statements/${selectedId}`, { method: "PATCH", body: JSON.stringify({ accountId: Number(accountId) }) }),
    onSuccess: () => { refresh(); toast({ title: "已綁定銀行科目" }); },
    onError: (err: any) => toast({ title: "綁定失敗", description: err.message, variant: "destructive" }),
  });
  const deleteStmt = useMutation({
    mutationFn: (id: number) => api(`/bank-statements/${id}`, { method: "DELETE" }),
    onSuccess: (_d, id) => { qc.invalidateQueries({ queryKey: ["bank-statements"] }); if (selectedId === id) setSelectedId(null); toast({ title: "已刪除" }); },
    onError: (err: any) => toast({ title: "刪除失敗", description: err.message, variant: "destructive" }),
  });
  const addEntries = useMutation({
    mutationFn: ({ id, entries }: { id: number; entries: any[] }) => api(`/bank-statements/${id}/entries`, { method: "POST", body: JSON.stringify({ entries }) }),
    onSuccess: () => { refresh(); setEntryOpen(false); toast({ title: "已新增明細" }); },
  });
  const uploadMut = useMutation({
    mutationFn: ({ id, file }: { id: number; file: File }) => { const f = new FormData(); f.append("file", file); return uploadForm(`/bank-statements/${id}/upload-csv`, f); },
    onSuccess: (data: any) => {
      refresh();
      const msg = `已匯入 ${data.imported} 筆${data.skipped ? `，略過已匯入過的 ${data.skipped} 筆` : ""}`;
      toast({ title: msg, description: data.errors?.length ? data.errors.join("\n") : undefined });
    },
    onError: (err: any) => toast({ title: "匯入失敗", description: err.message, variant: "destructive" }),
  });
  const autoMatch = useMutation({
    mutationFn: (id: number) => api<{ matched: number; total: number; unmatched: number; mode: string }>(`/bank-reconciliation/auto-match/${id}`, { method: "POST" }),
    onSuccess: (data) => {
      refresh();
      toast({
        title: `自動對帳完成：配到 ${data.matched} 筆`,
        description: data.unmatched > 0 ? `還有 ${data.unmatched} 筆在帳上找不到，代表還沒建立傳票或日期金額不同` : "全部都對上了",
      });
    },
    onError: (err: any) => toast({ title: "自動對帳失敗", description: err.message, variant: "destructive" }),
  });
  const aiSuggest = useMutation({
    mutationFn: (id: number) => api<{ suggestions: AiSuggestion[]; unmatchedCount?: number }>(`/ai/bank-match/${id}`, { method: "POST" }),
    onSuccess: (data) => {
      setAiSuggestions(data.suggestions);
      toast({ title: data.suggestions.length > 0 ? `AI 找到 ${data.suggestions.length} 筆建議配對` : "AI 未找到可建議的配對" });
    },
    onError: (err: any) => toast({ title: "AI 對帳建議失敗", description: err.message, variant: "destructive" }),
  });
  const applySuggestion = useMutation({
    mutationFn: (s: AiSuggestion) => api(`/bank-reconciliation/entries/${s.entryId}/match`, { method: "PATCH", body: JSON.stringify({ matchedVoucherId: s.voucherId }) }),
    onSuccess: (_d, s) => {
      refresh();
      setAiSuggestions(prev => prev.filter(x => x.entryId !== s.entryId));
      toast({ title: `已配對 ${s.voucherNumber}` });
    },
  });
  const manualMatch = useMutation({
    mutationFn: ({ entryId, body }: { entryId: number; body: Record<string, unknown> }) =>
      api(`/bank-reconciliation/entries/${entryId}/match`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: () => { refresh(); setMatchOpen(false); toast({ title: "已更新配對" }); },
    onError: (err: any) => toast({ title: "配對失敗", description: err.message, variant: "destructive" }),
  });

  const postJournal = useMutation({
    mutationFn: async ({ ids, body }: { ids: number[]; body: Record<string, unknown> }) => {
      if (ids.length === 1) {
        const r = await api<{ journalEntryNumber: string }>(`/bank-reconciliation/entries/${ids[0]}/journal`, { method: "POST", body: JSON.stringify(body) });
        return { posted: 1, journalEntryNumbers: [r.journalEntryNumber] };
      }
      return api<{ posted: number; journalEntryNumbers: string[] }>("/bank-reconciliation/post-batch", { method: "POST", body: JSON.stringify({ ...body, entryIds: ids }) });
    },
    onSuccess: (data) => {
      refresh(); setPostingEntry(null); setBatchIds(null); setChecked(new Set());
      toast({ title: `已入帳 ${data.posted} 筆`, description: data.journalEntryNumbers.length <= 3 ? `分錄 ${data.journalEntryNumbers.join("、")}` : undefined });
    },
    onError: (err: any) => toast({ title: "入帳失敗", description: err.message, variant: "destructive" }),
  });
  /** 勾選的明細「每筆各開一張」收付款單：科目、專案填一次，對象由系統認 */
  const [eachOpen, setEachOpen] = useState(false);
  const [eachForm, setEachForm] = useState({ accountId: "", projectId: "", departmentId: "" });
  const { data: departments } = useListDepartments();
  const openEach = useMutation({
    mutationFn: (ids: number[]) => api<{ created: Array<{ entryId: number; voucherNumber: string }>; skipped: Array<{ entryId: number; reason: string }> }>("/bank-reconciliation/vouchers-each", {
      method: "POST", body: JSON.stringify({ ids, lineAccountId: Number(eachForm.accountId), projectId: Number(eachForm.projectId), departmentId: Number(eachForm.departmentId) }),
    }),
    onSuccess: (data) => {
      refresh(); setEachOpen(false);
      // 認不出對象而略過的留著勾選，方便接著一筆一筆開
      setChecked(new Set(data.skipped.map(x => x.entryId)));
      toast({ title: `已開 ${data.created.length} 張單`, description: data.skipped.length > 0 ? `有 ${data.skipped.length} 筆認不出對方是誰，沒有開單（還勾著），請一筆一筆按開單選對象` : "每一筆銀行明細都對到自己的單了" });
    },
    onError: (err: any) => toast({ title: "開單失敗", description: err.message, variant: "destructive" }),
  });
  const undoJournal = useMutation({
    mutationFn: (entryId: number) => api(`/bank-reconciliation/entries/${entryId}/journal`, { method: "DELETE" }),
    onSuccess: () => { refresh(); toast({ title: "已取消入帳" }); },
    onError: (err: any) => toast({ title: "取消入帳失敗", description: err.message, variant: "destructive" }),
  });
  const markReconciled = useMutation({
    mutationFn: (status: string) => api(`/bank-statements/${selectedId}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
    onSuccess: () => { refresh(); toast({ title: "已更新狀態" }); },
  });
  const isLeafAccount = (row: Record<string, any>) => !row.isGroup;

  const addEntryRow = () => setEntryRows([...entryRows, { transactionDate: "", description: "", debit: "", credit: "", reference: "" }]);
  const updateEntryRow = (idx: number, field: string, value: string) => {
    const rows = [...entryRows];
    (rows[idx] as any)[field] = value;
    setEntryRows(rows);
  };
  const removeEntryRow = (idx: number) => setEntryRows(entryRows.filter((_, i) => i !== idx));
  const toggle = (id: number, on: boolean) => setChecked(prev => { const n = new Set(prev); if (on) n.add(id); else n.delete(id); return n; });
  const pickFile = (accept: string, onFile: (f: File) => void) => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = accept;
    input.onchange = (e: any) => { const file = e.target.files?.[0]; if (file) onFile(file); };
    input.click();
  };
  const postingIds = postingEntry ? [postingEntry.id] : batchIds || [];
  const postingEntries = (detail?.entries || []).filter(e => postingIds.includes(e.id));
  const diff = detail?.bookBalance != null ? Math.round((Number(detail.closingBalance) - detail.bookBalance) * 100) / 100 : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-bold">銀行對帳</h1>
        <div className="flex-1" />
        <Button asChild variant="outline"><Link href="/sales/substitutes" data-testid="link-substitutes"><GraduationCap className="w-4 h-4 mr-1" />代課代收代付</Link></Button>
        <Button variant="outline" onClick={() => { setBalanceTeacherId(null); setBalancesOpen(true); }} data-testid="button-teacher-balances">
          <Wallet className="w-4 h-4 mr-1" />老師暫收餘額
        </Button>
        <Button onClick={() => { setStmtForm(emptyStmtForm); setCreateFile(null); setCreateOpen(true); }}>
          <Plus className="w-4 h-4 mr-1" />新增對帳單
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        流程：① 新增對帳單時選銀行科目、上傳網銀明細（CSV 或國泰 PDF）→ ② 按「自動對帳」比對帳上分錄 → ③ 剩下「未配對」的就是還沒建立傳票的：手續費可勾選一次入帳，其他去開收款單／付款單後再對一次。老師轉進來的錢，系統會用老師的銀行帳號和戶名認出是誰，可以一次記到暫收款。
      </p>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">對帳單列表</h2>
          {statements.length === 0 && <Card><CardContent className="text-center text-muted-foreground py-8">尚無對帳單</CardContent></Card>}
          {statements.map(s => (
            <Card key={s.id} className={`cursor-pointer transition-colors ${selectedId === s.id ? "border-primary" : "hover:border-primary/50"}`} onClick={() => { setSelectedId(s.id); setChecked(new Set()); setAiSuggestions([]); }}>
              <CardHeader className="p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-sm truncate">{s.bankName}</CardTitle>
                    <CardDescription className="text-xs">
                      {s.periodStart && s.periodEnd ? `${s.periodStart} ~ ${s.periodEnd}` : s.statementDate} · {s.accountNumber || "N/A"}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {s.status === "Reconciled" ? (
                      <Badge variant="secondary" className="bg-green-100 text-green-800">已對帳</Badge>
                    ) : (
                      <Badge variant="secondary" className="bg-yellow-100 text-yellow-800">{s.unmatchedCount ? `未配對 ${s.unmatchedCount}` : "待處理"}</Badge>
                    )}
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={e => { e.stopPropagation(); if (confirm("確定刪除這張對帳單？")) deleteStmt.mutate(s.id); }}>
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  </div>
                </div>
              </CardHeader>
            </Card>
          ))}
        </div>

        <div className="lg:col-span-3 space-y-4">
          {!selectedId ? (
            <Card><CardContent className="text-center text-muted-foreground py-16">請選擇對帳單以檢視明細</CardContent></Card>
          ) : detail ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">{detail.bankName}</h2>
                <span className="text-sm text-muted-foreground">{detail.periodStart && detail.periodEnd ? `${detail.periodStart} ~ ${detail.periodEnd}` : detail.statementDate}</span>
                <div className="flex-1" />
                <Button variant="outline" size="sm" onClick={() => { setEntryRows([{ transactionDate: "", description: "", debit: "", credit: "", reference: "" }]); setEntryOpen(true); }}>
                  <Plus className="w-4 h-4 mr-1" />新增明細
                </Button>
                <Button variant="outline" size="sm" disabled={uploadMut.isPending} onClick={() => pickFile(".csv,.txt,.pdf", file => uploadMut.mutate({ id: selectedId, file }))}>
                  <Upload className="w-4 h-4 mr-1" />匯入明細
                </Button>
                <Button size="sm" disabled={autoMatch.isPending} onClick={() => autoMatch.mutate(selectedId)}>
                  <Wand2 className="w-4 h-4 mr-1" />自動對帳
                </Button>
                <Button variant="outline" size="sm" disabled={aiSuggest.isPending} onClick={() => aiSuggest.mutate(selectedId)}>
                  <Sparkles className="w-4 h-4 mr-1" />{aiSuggest.isPending ? "AI 分析中…" : "AI 對帳建議"}
                </Button>
              </div>

              <Card>
                <CardContent className="p-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                  <div>
                    <div className="text-muted-foreground">銀行科目</div>
                    {detail.account ? (
                      <div className="font-medium">{detail.account.accountNumber} {detail.account.accountName}</div>
                    ) : (
                      <div className="space-y-1">
                        <MasterLookup source="accounts" value="" onValueChange={v => v && bindAccount.mutate(v)} filter={isLeafAccount} placeholder="選擇銀行科目" />
                        <div className="text-xs text-amber-700">綁定後自動對帳才會比帳上分錄</div>
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-muted-foreground">銀行期初 → 期末</div>
                    <div className="font-medium">{money(detail.openingBalance)} → {money(detail.closingBalance)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">帳上餘額（{detail.periodEnd || detail.statementDate}）</div>
                    <div className="font-medium">{detail.bookBalance != null ? money(detail.bookBalance) : "-"}</div>
                    {diff != null && (
                      <div className={`text-xs ${diff === 0 ? "text-green-700" : "text-red-600"}`}>{diff === 0 ? "和銀行一致" : `和銀行差 ${money(diff)}`}</div>
                    )}
                  </div>
                  <div>
                    <div className="text-muted-foreground">對帳進度</div>
                    <div className="font-medium">已配對 {summary.matched}・已入帳 {summary.posted}・<span className={summary.unmatched ? "text-red-600" : ""}>未配對 {summary.unmatched}</span></div>
                    {summary.unmatched > 0 && <div className="text-xs text-muted-foreground">還沒建立傳票：存入 {money(summary.unmatchedIn)}／提出 {money(summary.unmatchedOut)}</div>}
                    {summary.unmatched === 0 && (detail.entries?.length || 0) > 0 && detail.status !== "Reconciled" && (
                      <Button size="sm" variant="outline" className="mt-1 h-7" onClick={() => markReconciled.mutate("Reconciled")}><Check className="w-3 h-3 mr-1" />標記已對帳</Button>
                    )}
                  </div>
                </CardContent>
              </Card>

              {aiSuggestions.length > 0 && (
                <Card className="border-primary/40">
                  <CardHeader className="py-3"><CardTitle className="text-sm flex items-center gap-1"><Sparkles className="w-4 h-4" />AI 建議配對（{aiSuggestions.length}）</CardTitle></CardHeader>
                  <CardContent className="p-0 overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow>
                        <TableHead>交易日期</TableHead><TableHead>說明</TableHead><TableHead className="text-right">金額</TableHead>
                        <TableHead>建議傳票</TableHead><TableHead>信心</TableHead><TableHead>理由</TableHead><TableHead className="w-16">套用</TableHead>
                      </TableRow></TableHeader>
                      <TableBody>
                        {aiSuggestions.map(s => (
                          <TableRow key={s.entryId}>
                            <TableCell className="text-sm">{s.entryDate}</TableCell>
                            <TableCell className="text-sm">{s.entryDescription || "-"}</TableCell>
                            <TableCell className="text-right">{money(s.amount)}</TableCell>
                            <TableCell className="text-sm font-medium">{s.voucherNumber}</TableCell>
                            <TableCell>
                              <Badge variant="secondary" className={s.confidence === "high" ? "bg-green-100 text-green-800" : s.confidence === "medium" ? "bg-yellow-100 text-yellow-800" : "bg-gray-100 text-gray-800"}>
                                {s.confidence === "high" ? "高" : s.confidence === "medium" ? "中" : "低"}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{s.reason}</TableCell>
                            <TableCell>
                              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => applySuggestion.mutate(s)}>
                                <Check className="w-4 h-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={onlyUnmatched} onCheckedChange={v => setOnlyUnmatched(!!v)} />只看未配對（還沒建立傳票的）
                </label>
                <div className="flex-1" />
                {summary.teacherDeposits.length > 0 && (
                  <Button variant="outline" size="sm" data-testid="button-check-teacher-deposits" onClick={() => setChecked(new Set(summary.teacherDeposits.map(e => e.id)))}>
                    <GraduationCap className="w-4 h-4 mr-1" />勾選老師轉入（{summary.teacherDeposits.length}）
                  </Button>
                )}
                {summary.fees.length > 0 && (
                  <Button variant="outline" size="sm" onClick={() => setChecked(new Set(summary.fees.map(e => e.id)))}>
                    <Receipt className="w-4 h-4 mr-1" />勾選全部跨行費用（{summary.fees.length}）
                  </Button>
                )}
                {checked.size > 0 && (
                  <>
                    <Button size="sm" data-testid="button-voucher-merged" title="勾選的明細合成一張收款單或付款單（同一個對象）"
                      onClick={() => { if (checkedMixed) { toast({ title: "存入和轉出不能開在同一張單", description: "請分開勾選", variant: "destructive" }); return; } navigate(`/accounting/${checkedDeposit ? "receipts" : "payments"}?bankEntryIds=${[...checked].join(",")}`); }}>
                      <FilePlus2 className="w-4 h-4 mr-1" />{checked.size > 1 ? `${checked.size} 筆開成一張${checkedMixed ? "單" : checkedDeposit ? "收款單" : "付款單"}` : `開${checkedDeposit ? "收款單" : "付款單"}`}
                    </Button>
                    {checked.size > 1 && (
                      <Button size="sm" variant="outline" data-testid="button-voucher-each" title="每一筆各開一張單，對象由系統認（例如整批老師的錢）"
                        onClick={() => { if (checkedMixed) { toast({ title: "存入和轉出請分開勾選", variant: "destructive" }); return; } setEachForm(f => ({ ...f, accountId: checkedDeposit && checkedEntries.every(e => e.teacher) && detail.suspenseAccount ? String(detail.suspenseAccount.id) : "" })); setEachOpen(true); }}>
                        <FilePlus2 className="w-4 h-4 mr-1" />每筆各開一張（{checked.size}）
                      </Button>
                    )}
                    <Button size="sm" variant="outline" title="手續費、利息這類不用開單的" onClick={() => { setPostingEntry(null); setBatchIds([...checked]); setPostForm(f => ({ ...f, accountId: "", description: "", teacherId: "" })); }}>
                      <BookPlus className="w-4 h-4 mr-1" />直接入帳（{checked.size}）
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setChecked(new Set())}>取消勾選</Button>
                  </>
                )}
              </div>

              <Card><CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead className="w-8" />
                    <TableHead>日期</TableHead><TableHead>摘要</TableHead><TableHead>對方／備註</TableHead>
                    <TableHead className="text-right">提出</TableHead><TableHead className="text-right">存入</TableHead><TableHead className="text-right">餘額</TableHead>
                    <TableHead>狀態</TableHead><TableHead>對到的單據</TableHead><TableHead className="w-24">操作</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {visibleEntries.length === 0 && <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground py-8">{detail.entries?.length ? "全部都對上了" : "尚無明細，請按「匯入明細」"}</TableCell></TableRow>}
                    {visibleEntries.map(e => (
                      <TableRow key={e.id}>
                        <TableCell>
                          {e.matchStatus === "Unmatched" && <Checkbox checked={checked.has(e.id)} onCheckedChange={v => toggle(e.id, !!v)} aria-label="勾選" />}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{e.transactionDate}</TableCell>
                        <TableCell className="whitespace-nowrap">{e.description || "-"}</TableCell>
                        <TableCell className="text-sm text-muted-foreground max-w-[240px]">
                          <div className="truncate" title={e.counterparty || ""}>{e.counterparty || e.reference || "-"}</div>
                          {e.teacher ? (
                            <Badge variant="secondary" className="mt-0.5 bg-indigo-50 text-indigo-800 font-normal" title={e.teacherBy === "account" ? "銀行帳號和老師資料相符" : "戶名和老師姓名相符"}>
                              <GraduationCap className="w-3 h-3 mr-1" />老師：{e.teacher.name}（{e.teacherBy === "account" ? "帳號相符" : "戶名相符"}）
                            </Badge>
                          ) : e.teacherCandidates?.length ? (
                            <div className="text-xs text-amber-700 truncate" title={e.teacherCandidates.map(t => t.name).join("、")}>可能是老師（{e.teacherCandidates.length} 位同名，請自己選）</div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right">{Number(e.debit) > 0 ? money(e.debit) : "-"}</TableCell>
                        <TableCell className="text-right">{Number(e.credit) > 0 ? money(e.credit) : "-"}</TableCell>
                        <TableCell className="text-right text-muted-foreground">{Number(e.balance) ? money(e.balance) : "-"}</TableCell>
                        <TableCell>
                          <Badge variant="secondary" className={e.matchStatus === "Matched" ? "bg-green-100 text-green-800" : e.matchStatus === "Posted" ? "bg-blue-100 text-blue-800" : "bg-red-50 text-red-700"}>
                            {e.matchStatus === "Matched" ? "已配對" : e.matchStatus === "Posted" ? "已入帳" : "未配對"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm" title={e.journalDescription || ""}>
                          {e.matchedJournalEntryId ? (
                            <button type="button" className="inline-flex min-h-[32px] items-center text-left font-medium text-primary hover:underline" title="點開看這張傳票／分錄"
                              data-testid={`link-bank-entry-doc-${e.id}`} onClick={() => setViewEntryId(e.matchedJournalEntryId)}>
                              {e.voucherNumber || e.journalEntryNumber || "查看分錄"}
                            </button>
                          ) : (e.voucherNumber || e.journalEntryNumber || "-")}
                        </TableCell>
                        <TableCell>
                          {e.matchStatus === "Matched" ? (
                            <Button variant="ghost" size="icon" className="h-7 w-7" title="取消配對" aria-label="取消配對" onClick={() => { if (confirm("確定取消這筆的配對嗎？取消後會回到未配對。")) manualMatch.mutate({ entryId: e.id, body: { matchedVoucherId: null, matchedJournalEntryId: null } }); }}>
                              <Unlink className="w-4 h-4" />
                            </Button>
                          ) : e.matchStatus === "Posted" ? (
                            <Button variant="ghost" size="icon" className="h-7 w-7" title="取消入帳" onClick={() => { if (confirm("取消入帳會刪除這筆明細的分錄，確定嗎？")) undoJournal.mutate(e.id); }}>
                              <Undo2 className="w-4 h-4" />
                            </Button>
                          ) : (
                            <div className="flex gap-1">
                              <Button variant="ghost" size="icon" className="h-7 w-7" title="手動配對" onClick={() => { setMatchingEntry(e); setMatchVoucherId(""); setMatchOpen(true); }}>
                                <Link2 className="w-4 h-4" />
                              </Button>
                              {(() => {
                                const channel = Number(e.credit) > 0 ? channelForBankText(payChannels, e.description, e.counterparty) : null;
                                return channel && (
                                  <Button asChild variant="ghost" size="icon" className="h-7 w-7 text-primary" title={`${channel.name}的撥款：上傳對帳單，逐筆沖銷訂單、認列手續費`}>
                                    <Link href={payoutLink({ channelId: channel.id, payoutDate: e.transactionDate.slice(0, 10), bankAmount: String(Number(e.credit)), bankAccountId: detail.account ? String(detail.account.id) : "", statementId: detail.id })} data-testid={`link-bank-payout-${e.id}`} aria-label={`${channel.name}撥款沖銷`}>
                                      <Banknote className="w-4 h-4" />
                                    </Link>
                                  </Button>
                                );
                              })()}
                              {detail.account && (
                                <Button asChild variant="ghost" size="icon" className="h-7 w-7" title={Number(e.credit) > 0 ? "開收款單（沖銷貨單／發票，或記老師暫收）" : "開付款單（付給老師或廠商）"}>
                                  <Link href={`/accounting/${Number(e.credit) > 0 ? "receipts" : "payments"}?bankEntryId=${e.id}`} data-testid={`link-bank-voucher-${e.id}`} aria-label={Number(e.credit) > 0 ? "開收款單" : "開付款單"}>
                                    <FilePlus2 className="w-4 h-4" />
                                  </Link>
                                </Button>
                              )}
                              <Button variant="ghost" size="icon" className="h-7 w-7" title="沒有傳票，直接入帳" onClick={() => { setBatchIds(null); setPostingEntry(e); setPostForm(f => ({ accountId: e.teacher && detail.suspenseAccount ? String(detail.suspenseAccount.id) : "", projectId: f.projectId, bankAccountId: "", description: [e.description, e.counterparty].filter(Boolean).join(" "), teacherId: e.teacher ? String(e.teacher.id) : "" })); }}>
                                <BookPlus className="w-4 h-4" />
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent></Card>
            </>
          ) : null}
        </div>
      </div>

      <DocWindow
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        name="新增銀行對帳單"
        footer={<>
          <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
          <Button onClick={() => createStmt.mutate()} disabled={createStmt.isPending || (createFile ? !stmtForm.accountId && !stmtForm.bankName : (!stmtForm.accountId && !stmtForm.bankName) || !stmtForm.statementDate)}>
            {createFile ? "建立並匯入" : "建立"}
          </Button>
        </>}
      >
          <div className="grid gap-4">
            <div>
              <label className="text-sm font-medium">銀行科目 *</label>
              <MasterLookup source="accounts" value={stmtForm.accountId} onValueChange={v => setStmtForm({ ...stmtForm, accountId: v })} filter={isLeafAccount} placeholder="例如：1113 銀行存款-國泰板橋" data-testid="select-bank-statement-account" />
              <p className="text-xs text-muted-foreground mt-1">自動對帳只會比這個科目在帳上的分錄。</p>
            </div>
            <div>
              <label className="text-sm font-medium">網銀明細檔</label>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => pickFile(".csv,.txt,.pdf", setCreateFile)}><Upload className="w-4 h-4 mr-1" />選擇檔案</Button>
                <span className="text-sm text-muted-foreground truncate">{createFile ? createFile.name : "CSV，或國泰世華企業網銀「帳戶明細」PDF"}</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">有附檔時，期間、帳號、期初／期末餘額會從檔案自動帶入。</p>
            </div>
            {!createFile && (
              <>
                <div><label className="text-sm font-medium">名稱（不填用科目名稱）</label><Input value={stmtForm.bankName} onChange={e => setStmtForm({ ...stmtForm, bankName: e.target.value })} /></div>
                <div><label className="text-sm font-medium">對帳日期 *</label><Input type="date" value={stmtForm.statementDate} onChange={e => setStmtForm({ ...stmtForm, statementDate: e.target.value })} /></div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div><label className="text-sm font-medium">期初餘額</label><Input type="number" value={stmtForm.openingBalance} onChange={e => setStmtForm({ ...stmtForm, openingBalance: e.target.value })} /></div>
                  <div><label className="text-sm font-medium">期末餘額</label><Input type="number" value={stmtForm.closingBalance} onChange={e => setStmtForm({ ...stmtForm, closingBalance: e.target.value })} /></div>
                </div>
              </>
            )}
          </div>
      </DocWindow>

      <DocWindow
        open={entryOpen}
        onClose={() => setEntryOpen(false)}
        name="新增對帳明細"
        wide
        footer={<>
          <Button variant="outline" onClick={() => setEntryOpen(false)}>取消</Button>
          <Button onClick={() => addEntries.mutate({ id: selectedId!, entries: entryRows.filter(r => r.transactionDate) })} disabled={!entryRows.some(r => r.transactionDate)}>儲存</Button>
        </>}
      >
          <div className="space-y-3">
            {entryRows.map((row, idx) => (
              <div key={idx} className="grid grid-cols-2 gap-2 items-end rounded-md border p-2 md:grid-cols-6 md:border-0 md:p-0">
                <div className="col-span-2 md:col-span-1"><label className="text-xs">日期</label><Input type="date" value={row.transactionDate} onChange={e => updateEntryRow(idx, "transactionDate", e.target.value)} /></div>
                <div className="col-span-2"><label className="text-xs">說明</label><Input value={row.description} onChange={e => updateEntryRow(idx, "description", e.target.value)} /></div>
                <div><label className="text-xs">提出</label><Input type="number" value={row.debit} onChange={e => updateEntryRow(idx, "debit", e.target.value)} /></div>
                <div><label className="text-xs">存入</label><Input type="number" value={row.credit} onChange={e => updateEntryRow(idx, "credit", e.target.value)} /></div>
                <Button variant="ghost" size="icon" className="col-span-2 justify-self-end md:col-span-1" aria-label="刪除這一筆" onClick={() => removeEntryRow(idx)} disabled={entryRows.length === 1}><Trash2 className="w-4 h-4" /></Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={addEntryRow}><Plus className="w-4 h-4 mr-1" />增加一列</Button>
          </div>
      </DocWindow>

      <Dialog open={matchOpen} onOpenChange={setMatchOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>手動配對</DialogTitle></DialogHeader>
          <div className="space-y-4">
            {matchingEntry && (
              <div className="text-sm p-3 bg-muted rounded">
                <p>日期：{matchingEntry.transactionDate}</p>
                <p>摘要：{[matchingEntry.description, matchingEntry.counterparty].filter(Boolean).join(" ") || "-"}</p>
                <p>{Number(matchingEntry.credit) > 0 ? `存入 ${money(matchingEntry.credit)}` : `提出 ${money(matchingEntry.debit)}`}</p>
              </div>
            )}
            {detail?.accountId ? (
              <div>
                <label className="text-sm font-medium">帳上同金額的分錄（前後 45 天）</label>
                {!candidates ? <p className="text-sm text-muted-foreground">載入中…</p> : candidates.journals.length === 0 ? (
                  <p className="text-sm text-muted-foreground">帳上找不到同金額的分錄，代表還沒建立傳票。{" "}
                    <Link className="text-primary underline" href={`/accounting/${Number(matchingEntry!.credit) > 0 ? "receipts" : "payments"}?bankEntryId=${matchingEntry!.id}`}>
                      {Number(matchingEntry!.credit) > 0 ? "開收款單" : "開付款單"}
                    </Link>
                    （貨款、老師的錢），或用「直接入帳」（手續費、利息）。</p>
                ) : (
                  <div className="space-y-1 max-h-60 overflow-y-auto">
                    {candidates.journals.map(j => (
                      <button key={j.id} type="button" className="w-full text-left text-sm p-2 rounded border hover:bg-muted"
                        onClick={() => manualMatch.mutate({ entryId: matchingEntry!.id, body: { matchedJournalEntryId: j.id } })}>
                        <span className="font-medium">{j.entryNumber}</span> · {j.date} · {money(Math.abs(j.signedAmount))}
                        <div className="text-xs text-muted-foreground truncate">{j.description || ""}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
            <div>
              <label className="text-sm font-medium">或選收付款單</label>
              <LookupSelect value={matchVoucherId} onValueChange={setMatchVoucherId}>
                <SelectTrigger><SelectValue placeholder="選擇單據" /></SelectTrigger>
                <SelectContent>
                  {vouchers.map((v: any) => (
                    <SelectItem key={v.id} value={String(v.id)}>
                      {v.voucherNumber} - {v.voucherType} - {money(v.totalAmount)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </LookupSelect>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMatchOpen(false)}>取消</Button>
            <Button onClick={() => manualMatch.mutate({ entryId: matchingEntry!.id, body: { matchedVoucherId: Number(matchVoucherId) } })} disabled={!matchVoucherId}>確認配對</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DocWindow open={eachOpen} onClose={() => setEachOpen(false)} name={`每筆各開一張${checkedDeposit ? "收款單" : "付款單"}`} number={`${checkedEntries.length} 筆`}
        footer={<>
          <Button variant="outline" onClick={() => setEachOpen(false)}>取消</Button>
          <Button disabled={!eachForm.accountId || !eachForm.projectId || !eachForm.departmentId || openEach.isPending} onClick={() => openEach.mutate(checkedEntries.map(e => e.id))} data-testid="button-confirm-voucher-each">
            {openEach.isPending ? "開單中…" : `開 ${checkedEntries.length} 張單`}
          </Button>
        </>}
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">每一筆銀行明細各開一張{checkedDeposit ? "收款單" : "付款單"}，日期、金額照明細，存檔後自動對好帳。對象由系統認：先用銀行帳號、戶名認老師，認不到再用名稱認{checkedDeposit ? "客戶" : "廠商"}；認不出來的不開單。</p>
          <div className="text-sm p-3 bg-muted rounded space-y-0.5 max-h-56 overflow-y-auto">
            {checkedEntries.map(e => (
              <p key={e.id} className="flex flex-wrap gap-x-2">
                <span>{e.transactionDate}</span><span>{money(checkedDeposit ? e.credit : e.debit)}</span>
                <span className={e.teacher ? "font-medium" : "text-muted-foreground"}>{e.teacher ? `老師 ${e.teacher.name}` : `${(e.counterparty || e.description || "-").replace(/\d{6,}/g, "").trim() || "-"}（存檔時比對${checkedDeposit ? "客戶" : "廠商"}名稱）`}</span>
              </p>
            ))}
            <p className="font-medium pt-1">合計 {money(checkedEntries.reduce((sum, e) => sum + Number(checkedDeposit ? e.credit : e.debit), 0))}</p>
          </div>
          <div>
            <label className="text-sm font-medium">這批錢記到哪個科目 *</label>
            <MasterLookup source="accounts" value={eachForm.accountId} onValueChange={v => setEachForm(f => ({ ...f, accountId: v }))} filter={isLeafAccount} clearable={false}
              placeholder={checkedDeposit ? "例如：暫收款（替老師收的錢）" : "例如：暫收款（把代收的錢轉出去）、薪資支出"} data-testid="select-voucher-each-account" />
            <p className="text-xs text-muted-foreground mt-1">要沖銷貨單、發票的貨款不適合整批開，請用「開成一張單」或一筆一筆開，才能選要沖哪一張。</p>
          </div>
          <ProjectField value={eachForm.projectId} onChange={v => setEachForm(f => ({ ...f, projectId: v }))} />
          <div>
            <label className="text-sm font-medium">所屬部門 *</label>
            <select className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={eachForm.departmentId} onChange={e => setEachForm(f => ({ ...f, departmentId: e.target.value }))} required aria-required="true" data-testid="select-voucher-each-department">
              <option value="">請選擇這批單算哪個部門</option>
              {selectableDepartments(departments as any[], eachForm.departmentId).map((d: any) => <option key={d.id} value={d.id}>{departmentLabel(d)}</option>)}
            </select>
          </div>
        </div>
      </DocWindow>

      <DocWindow
        open={postingIds.length > 0}
        onClose={() => { setPostingEntry(null); setBatchIds(null); }}
        name={postingIds.length > 1 ? `一次入帳 ${postingIds.length} 筆` : "直接入帳"}
        footer={<>
          <Button variant="outline" onClick={() => { setPostingEntry(null); setBatchIds(null); }}>取消</Button>
          <Button
            disabled={!postForm.accountId || postJournal.isPending}
            onClick={() => postJournal.mutate({ ids: postingIds, body: { accountId: Number(postForm.accountId), bankAccountId: postForm.bankAccountId ? Number(postForm.bankAccountId) : null, description: postingIds.length > 1 ? "" : postForm.description, projectId: postForm.projectId ? Number(postForm.projectId) : null, teacherId: postForm.teacherId ? Number(postForm.teacherId) : null } })}
          >確認入帳</Button>
        </>}
      >
          <div className="space-y-4">
            <div className="text-sm p-3 bg-muted rounded space-y-0.5 max-h-40 overflow-y-auto">
              {postingEntries.map(e => (
                <p key={e.id}>{e.transactionDate} · {e.description || "-"} · {Number(e.credit) > 0 ? `存入 ${money(e.credit)}` : `提出 ${money(e.debit)}`}</p>
              ))}
              {postingEntries.length > 1 && <p className="font-medium pt-1">合計：提出 {money(postingEntries.reduce((s, e) => s + Number(e.debit || 0), 0))}・存入 {money(postingEntries.reduce((s, e) => s + Number(e.credit || 0), 0))}</p>}
            </div>
            <p className="text-sm text-muted-foreground">給沒有對應傳票的交易用，例如手續費、利息。每筆會產生一張已過帳的分錄，之後可以個別取消。</p>
            <div>
              <label className="text-sm font-medium">對方科目 *</label>
              <MasterLookup source="accounts" value={postForm.accountId} onValueChange={v => setPostForm(f => ({ ...f, accountId: v }))} filter={isLeafAccount} clearable={false} placeholder="例如：手續費、利息收入" data-testid="select-bank-post-account" />
            </div>
            <div>
              <label className="text-sm font-medium">銀行科目</label>
              <MasterLookup source="accounts" value={postForm.bankAccountId} onValueChange={v => setPostForm(f => ({ ...f, bankAccountId: v }))} filter={isLeafAccount}
                placeholder={detail?.account ? `預設：${detail.account.accountNumber} ${detail.account.accountName}` : "不指定則使用預設的現金/銀行科目"} />
            </div>
            <div>
              <label className="text-sm font-medium">這筆錢是哪位老師的</label>
              <MasterLookup source="teachers" value={postForm.teacherId} onValueChange={v => setPostForm(f => ({ ...f, teacherId: v }))} placeholder="不是老師的錢就不用選" data-testid="select-bank-post-teacher" />
              <p className="text-xs text-muted-foreground mt-1">老師轉進來暫收的、之後轉出去的，都選「錢是誰的」那位老師，暫收餘額才會對。{postingIds.length > 1 ? "一次入帳多筆時，全部掛在同一位老師名下。" : ""}</p>
            </div>
            <ProjectField required={false} value={postForm.projectId} onChange={v => setPostForm(f => ({ ...f, projectId: v }))} />
            <p className="text-xs text-muted-foreground -mt-2">對方科目是收入或費用（手續費、利息）時一定要選；單純帳戶之間的轉帳可以不選。</p>
            {postingIds.length === 1 && <div><label className="text-sm font-medium">摘要</label><Input value={postForm.description} onChange={e => setPostForm(f => ({ ...f, description: e.target.value }))} /></div>}
          </div>
      </DocWindow>

      <DocWindow open={balancesOpen} onClose={() => setBalancesOpen(false)} name="老師暫收餘額"
        footer={<Button variant="outline" onClick={() => setBalancesOpen(false)}>關閉</Button>}>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">入帳時有選老師的銀行明細會算在這裡。餘額 = 替這位老師收進來的 − 已經轉出去的；大於 0 表示錢還在公司。</p>
          {!teacherBalances ? <p className="text-sm text-muted-foreground">載入中…</p> : teacherBalances.balances.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">還沒有掛在老師名下的入帳。在對帳單上按「老師轉入一次記暫收」，或直接入帳時選老師。</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>老師</TableHead><TableHead className="text-right">收進來</TableHead><TableHead className="text-right">已轉出</TableHead><TableHead className="text-right">還在公司</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {teacherBalances.balances.map(b => (
                    <TableRow key={b.teacherId} className={`cursor-pointer ${balanceTeacherId === b.teacherId ? "bg-muted" : ""}`} onClick={() => setBalanceTeacherId(balanceTeacherId === b.teacherId ? null : b.teacherId)}>
                      <TableCell className="font-medium">{b.teacherName}</TableCell>
                      <TableCell className="text-right">{money(b.received)}</TableCell>
                      <TableCell className="text-right">{money(b.paidOut)}</TableCell>
                      <TableCell className={`text-right font-medium ${b.balance > 0 ? "text-amber-700" : b.balance < 0 ? "text-red-600" : "text-green-700"}`}>{money(b.balance)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {teacherBalances && balanceTeacherId != null && (
            <div className="overflow-x-auto border rounded">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>日期</TableHead><TableHead>分錄</TableHead><TableHead>摘要</TableHead><TableHead className="text-right">收進來</TableHead><TableHead className="text-right">轉出</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {teacherBalances.lines.filter(l => l.teacherId === balanceTeacherId).map((l, i) => (
                    <TableRow key={`${l.journalEntryId}-${i}`}>
                      <TableCell className="text-sm whitespace-nowrap">{l.date}</TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setViewEntryId(l.journalEntryId)}>{l.entryNumber}</button>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{l.description || "-"}</TableCell>
                      <TableCell className="text-right">{l.received ? money(l.received) : "-"}</TableCell>
                      <TableCell className="text-right">{l.paidOut ? money(l.paidOut) : "-"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {teacherBalances && teacherBalances.balances.length > 0 && balanceTeacherId == null && <p className="text-xs text-muted-foreground">點老師那一列可以看每一筆進出。</p>}
        </div>
      </DocWindow>
      {viewEntryId !== null && <JournalEntryDialog entryId={viewEntryId} onClose={() => setViewEntryId(null)} />}
    </div>
  );
}
