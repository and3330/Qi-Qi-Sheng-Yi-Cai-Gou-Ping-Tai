import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { money, selectClass } from "@/lib/call";

/**
 * 上傳金流通路的撥款報表（CSV／Excel）來對帳：
 * 檔案在瀏覽器讀成表格送到後端試算，這裡負責顯示「對上／對不上／帳上有但報表沒有」和各種差額，
 * 以及找不到欄位時讓使用者自己指定。入帳仍然走原本的「確認入帳」。
 */
export type ReportField = "ref" | "amount" | "fee" | "net" | "payoutDate";
const FIELDS: ReportField[] = ["ref", "amount", "fee", "net", "payoutDate"];
export interface ReportFile { fileName: string; rows?: string[][]; text?: string }
export interface ReportMapping { headerRow: number; columns: Record<ReportField, number | null> }
export interface ReportLine { ref: string; amount: number | null; fee: number }
export interface ImportResult {
  headerRow: number | null; headers: string[]; columns: Record<ReportField, number | null>; fieldLabels: Record<ReportField, string>;
  skipped: Array<{ line: number; text: string; reason: string }>; skippedCount: number; summaryRows: number; warnings: string[];
  needMapping: boolean; columnProblem?: string;
  payoutDates?: Array<{ date: string; count: number; net: number }>; reportDate?: string | null; lines?: ReportLine[];
  matched?: Array<{ line: number; ref: string; orderNumber: string | null; entryDate: string | null; amount: number; fee: number; expectedFee: number | null; feeDiff: number | null; reportNet: number | null; notes: string[] }>;
  problems?: Array<{ line: number; ref: string; reason: string }>;
  unmatched?: Array<{ line: number; ref: string; amount: number | null; fee: number; net: number | null; reason: string }>;
  notInReport?: Array<{ receivableId: number; ref: string; orderNumber: string | null; entryDate: string | null; amount: number }>;
  notInReportCount?: number; notInReportAmount?: number; laterCount?: number; laterAmount?: number;
  totals?: {
    reportRows: number; reportAmount: number | null; reportFee: number; reportNet: number | null; reportNetFromColumn: boolean;
    matchedCount: number; matchedGross: number; matchedFee: number; matchedNet: number; netDifference: number | null; feeDiffCount: number; feeDiffTotal: number;
  };
  gross?: number; fee?: number; extraFee?: number; net?: number; balanceProblem?: string | null; inputProblem?: string | null;
  feeWarnings?: Array<{ ref: string; expected: number; actual: number }>;
}

/** 把選到的檔案讀成後端看得懂的樣子：Excel 讀第一個有內容的工作表，CSV 轉成文字（UTF-8 讀出亂碼就改用 Big5） */
export async function readReportFile(file: File): Promise<ReportFile> {
  if (file.size > 10 * 1024 * 1024) throw new Error("檔案超過 10 MB，請在通路後台縮小日期範圍後重新匯出");
  const name = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  if (/\.(xlsx|xls)$/.test(name)) {
    const XLSX = await import("xlsx");
    const book = XLSX.read(buffer, { type: "array" });
    for (const sheetName of book.SheetNames) {
      const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[sheetName], { header: 1, raw: true, defval: "" });
      const rows = grid.map(row => (Array.isArray(row) ? row.map(cell => (cell === null || cell === undefined ? "" : String(cell))) : []));
      if (rows.filter(row => row.some(cell => cell.trim() !== "")).length >= 2) return { fileName: file.name, rows };
    }
    throw new Error("這個 Excel 檔裡沒有讀到資料");
  }
  if (/\.(csv|txt|tsv)$/.test(name)) {
    let text = new TextDecoder("utf-8").decode(buffer);
    if (text.includes("�")) { try { text = new TextDecoder("big5").decode(buffer); } catch { /* 瀏覽器不支援 Big5 就用原本的 */ } }
    if (!text.trim()) throw new Error("這個檔案是空的");
    return { fileName: file.name, text };
  }
  throw new Error("請選 CSV 或 Excel 檔（.csv、.xlsx、.xls）");
}

/** 有任何差異或提醒時，要先勾「我看過了」才能入帳 */
export function reportIssues(result: ImportResult | null): string[] {
  if (!result || result.needMapping || !result.totals) return [];
  const issues: string[] = [];
  const t = result.totals;
  if (t.netDifference !== null && t.netDifference !== 0) issues.push(`報表的撥款合計和帳上對到的淨額差 ${money(Math.abs(t.netDifference))}`);
  if (t.feeDiffCount > 0) issues.push(`${t.feeDiffCount} 筆的手續費和訂單進來時回報的不一樣（合計差 ${money(t.feeDiffTotal)}）`);
  const noted = (result.matched ?? []).filter(m => m.notes.length > 0).length;
  if (noted > 0) issues.push(`${noted} 筆有備註要看`);
  if ((result.notInReportCount ?? 0) > 0) issues.push(`帳上有 ${result.notInReportCount} 筆較早的欠款不在這份報表裡`);
  if (result.skippedCount > 0) issues.push(`報表有 ${result.skippedCount} 列沒有採用`);
  if (result.warnings.length > 0) issues.push(`${result.warnings.length} 則讀檔提醒`);
  return issues;
}

const Stat = ({ label, value, tone }: { label: string; value: string; tone?: "bad" | "warn" }) => (
  <div className="min-w-0">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className={`font-semibold tabular-nums break-words ${tone === "bad" ? "text-red-600 dark:text-red-400" : tone === "warn" ? "text-amber-700 dark:text-amber-400" : ""}`}>{value}</p>
  </div>
);
const Section = ({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) => (
  <details className="rounded-md border bg-background" open={open}>
    <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium min-h-11 flex items-center">{title}</summary>
    <div className="border-t max-h-64 overflow-y-auto divide-y text-sm">{children}</div>
  </details>
);
const Row = ({ title, sub, right, rightSub, tone }: { title: string; sub?: string; right?: string; rightSub?: string; tone?: "bad" | "warn" }) => (
  <div className="flex items-start gap-3 px-3 py-2">
    <span className="min-w-0 flex-1"><span className="font-medium break-all">{title}</span>{sub ? <span className={`block text-xs break-words ${tone === "bad" ? "text-red-600 dark:text-red-400" : tone === "warn" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{sub}</span> : null}</span>
    {right !== undefined && <span className="shrink-0 text-right tabular-nums">{right}{rightSub ? <span className="block text-xs text-muted-foreground">{rightSub}</span> : null}</span>}
  </div>
);

export function ReportImportPanel({ result, busy, bankAmountEmpty, acknowledged, onAcknowledge, onMapping, onDate, onUseBankAmount }: {
  result: ImportResult; busy: boolean; bankAmountEmpty: boolean; acknowledged: boolean;
  onAcknowledge: (value: boolean) => void; onMapping: (mapping: ReportMapping) => void; onDate: (date: string | null) => void; onUseBankAmount: (amount: number) => void;
}) {
  const [draft, setDraft] = useState<ReportMapping>({ headerRow: result.headerRow ?? 0, columns: result.columns });
  useEffect(() => { setDraft({ headerRow: result.headerRow ?? 0, columns: result.columns }); }, [result]);
  const issues = reportIssues(result);
  const t = result.totals;
  const dates = result.payoutDates ?? [];
  const unmatched = result.unmatched ?? [];
  const matched = result.matched ?? [];
  const headerChanged = draft.headerRow !== (result.headerRow ?? 0);

  const mappingForm = (
    <div className="space-y-3 p-3">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {FIELDS.map(field => (
          <div key={field} className="space-y-1">
            <Label htmlFor={`map-${field}`}>{result.fieldLabels[field]}{field === "ref" ? " *" : ""}</Label>
            <select id={`map-${field}`} className={selectClass} disabled={headerChanged} value={draft.columns[field] ?? ""}
              onChange={e => setDraft({ ...draft, columns: { ...draft.columns, [field]: e.target.value === "" ? null : Number(e.target.value) } })}>
              <option value="">（報表沒有這一欄）</option>
              {result.headers.map((header, index) => <option key={index} value={index}>{header || `第 ${index + 1} 欄（沒有標題）`}</option>)}
            </select>
          </div>
        ))}
        <div className="space-y-1">
          <Label htmlFor="map-header">標題在檔案的第幾列</Label>
          <Input id="map-header" type="number" inputMode="numeric" min={1} value={draft.headerRow + 1} onChange={e => setDraft({ ...draft, headerRow: Math.max(0, (Number(e.target.value) || 1) - 1) })} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{headerChanged ? "改了標題列：先按「重新比對」讀出那一列的標題，再選欄位。" : "訂單編號要選「你們網站自己的訂單編號」那一欄，不是通路自己編的交易序號。交易金額和手續費至少要有一個。"}</p>
      <Button size="sm" className="h-10 w-full md:w-auto" disabled={busy} onClick={() => onMapping(headerChanged ? { headerRow: draft.headerRow, columns: {} as ReportMapping["columns"] } : draft)} data-testid="button-report-remap">{busy ? "比對中…" : "重新比對"}</Button>
    </div>
  );

  if (result.needMapping) {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 text-sm" data-testid="report-mapping">
        <p className="p-3 pb-0 font-medium text-amber-800 dark:text-amber-300">要請你指定欄位</p>
        <p className="px-3 pt-1 break-words">{result.columnProblem}</p>
        {mappingForm}
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="report-result">
      {dates.length > 1 && (
        <div className="space-y-1">
          <Label htmlFor="report-date">這份報表有 {dates.length} 個撥款日期，一次沖一個</Label>
          <select id="report-date" className={selectClass} disabled={busy} value={result.reportDate ?? ""} onChange={e => onDate(e.target.value || null)}>
            <option value="">全部一起</option>
            {dates.map(d => <option key={d.date} value={d.date}>{d.date}（{d.count} 筆，撥款 {money(d.net)}）</option>)}
          </select>
          <p className="text-xs text-muted-foreground">銀行通常是一個撥款日期進一筆錢。選了之後，上面「撥款進銀行的日期」請照存摺填。</p>
        </div>
      )}

      {t && (
        <div className="rounded-lg border p-3 space-y-2 text-sm">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Stat label="報表明細" value={`${t.reportRows} 筆`} />
            <Stat label="對上" value={`${t.matchedCount} 筆`} />
            <Stat label="報表有、帳上對不到" value={`${unmatched.length} 筆`} tone={unmatched.length > 0 ? "bad" : undefined} />
            <Stat label="帳上有、報表沒有" value={`${result.notInReportCount ?? 0} 筆`} tone={(result.notInReportCount ?? 0) > 0 ? "warn" : undefined} />
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 border-t pt-2">
            <Stat label={t.reportNetFromColumn ? "報表撥款合計" : "報表撥款合計（金額−手續費）"} value={t.reportNet === null ? "報表沒有金額" : money(t.reportNet)} />
            <Stat label="帳上對到的淨額" value={money(t.matchedNet)} />
            <Stat label="兩邊相差" value={t.netDifference === null ? "—" : money(t.netDifference)} tone={t.netDifference ? "bad" : undefined} />
            <Stat label="手續費（報表／帳上對到）" value={`${money(t.reportFee)}／${money(t.matchedFee)}`} />
          </div>
          {t.reportNet !== null && bankAmountEmpty && (
            <Button size="sm" variant="outline" className="h-10 w-full md:w-auto" disabled={busy} onClick={() => onUseBankAmount(t.reportNet as number)}>把 {money(t.reportNet)} 填進「銀行實際入帳金額」</Button>
          )}
          {t.reportNet !== null && bankAmountEmpty && <p className="text-xs text-muted-foreground">填進去之後請對一下存摺上的數字；不一樣的話以存摺為準，差額要找出原因。</p>}
        </div>
      )}

      {unmatched.length > 0 && (
        <Section title={`報表有、帳上對不到：${unmatched.length} 筆（要先處理才能入帳）`} open>
          {unmatched.map(u => <Row key={u.line} title={u.ref || "（沒有編號）"} sub={`檔案第 ${u.line} 列：${u.reason}`} tone="bad" right={u.amount === null ? "—" : money(u.amount)} rightSub={`手續費 ${money(u.fee)}`} />)}
          <p className="px-3 py-2 text-xs text-muted-foreground">常見原因：這張訂單還沒進 ERP、已經在別次撥款沖過、屬於別的通路，或訂單編號選錯欄。處理好再重新上傳；有任何一筆對不上，整批都不會入帳。</p>
        </Section>
      )}
      {(result.notInReportCount ?? 0) > 0 && (
        <Section title={`帳上有、報表沒有：${result.notInReportCount} 筆，${money(result.notInReportAmount)}`}>
          {(result.notInReport ?? []).map(r => <Row key={r.receivableId} title={r.ref} sub={`${r.entryDate ?? ""}${r.orderNumber ? `・${r.orderNumber}` : ""}`} right={money(r.amount)} />)}
          <p className="px-3 py-2 text-xs text-muted-foreground">這些欠款的日期不晚於這批最後一筆，卻沒有出現在報表裡。可能是通路還沒撥、客人其實沒付成功，或已經退款。這次不會動到它們，它們會繼續留在「還沒撥款」。</p>
        </Section>
      )}
      {matched.length > 0 && (
        <Section title={`對上的 ${matched.length} 筆${t && t.feeDiffCount > 0 ? `（${t.feeDiffCount} 筆手續費和原本回報的不同）` : ""}`}>
          {matched.map(m => {
            const feeNote = m.feeDiff ? `手續費原本回報 ${money(m.expectedFee)}，這次實扣 ${money(m.fee)}（${m.feeDiff > 0 ? "多" : "少"} ${money(Math.abs(m.feeDiff))}）` : "";
            const sub = [feeNote, ...m.notes].filter(Boolean).join("；");
            return <Row key={m.line} title={m.ref} sub={sub || `${m.entryDate ?? ""}${m.orderNumber ? `・${m.orderNumber}` : ""}`} tone={sub ? "warn" : undefined} right={money(m.amount)} rightSub={`手續費 ${money(m.fee)}`} />;
          })}
        </Section>
      )}
      {result.skippedCount > 0 && (
        <Section title={`報表裡沒有採用的 ${result.skippedCount} 列`}>
          {result.skipped.map(s => <Row key={s.line} title={`檔案第 ${s.line} 列`} sub={`${s.reason}｜${s.text}`} tone="warn" />)}
        </Section>
      )}
      {result.warnings.length > 0 && <ul className="text-xs text-amber-800 dark:text-amber-300 list-disc pl-5 space-y-0.5">{result.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
      {(result.laterCount ?? 0) > 0 && <p className="text-xs text-muted-foreground">另外有 {result.laterCount} 筆（{money(result.laterAmount)}）比這批晚的欠款，會等之後的撥款。</p>}

      <Section title={`欄位對應（標題在第 ${(result.headerRow ?? 0) + 1} 列${result.summaryRows > 0 ? `，略過 ${result.summaryRows} 列合計` : ""}）`}>{mappingForm}</Section>

      {issues.length > 0 && unmatched.length === 0 && (
        <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-3 text-sm cursor-pointer">
          <input type="checkbox" className="h-5 w-5 mt-0.5 shrink-0" checked={acknowledged} onChange={e => onAcknowledge(e.target.checked)} data-testid="checkbox-report-ack" />
          <span>我看過以下差異，確定照這份報表入帳：<span className="block text-xs mt-1">{issues.join("；")}。系統不會自動調整任何數字。</span></span>
        </label>
      )}
    </div>
  );
}
