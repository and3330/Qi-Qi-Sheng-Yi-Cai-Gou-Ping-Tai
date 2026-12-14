import { parseBankAmount, parseBankDate, parseCsvLine } from "./bank-statement-parse";
import { planPayout, type OpenReceivable, type PayoutLineInput, type PayoutPlan } from "./payment-channel-rules";

/**
 * 金流通路的撥款報表（綠界、藍新等後台匯出的 CSV／Excel）：讀欄位、逐列對到還沒撥款的欠款。
 * 純計算，不碰資料庫。入帳仍然走原本的撥款沖銷（postPayout），這裡只負責把報表變成明細並把差異列出來。
 *
 * 各家報表的欄位名稱不一樣、也會改版，所以不寫死任何一種版面：
 * 用「可能的欄位名稱清單」去找標題列；找不到必要欄位時把讀到的標題回給畫面，讓使用者自己指定。
 */

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

export type ReportField = "ref" | "amount" | "fee" | "net" | "payoutDate";
export const REPORT_FIELDS: ReportField[] = ["ref", "amount", "fee", "net", "payoutDate"];
export const REPORT_FIELD_LABELS: Record<ReportField, string> = {
  ref: "訂單編號", amount: "交易金額", fee: "手續費", net: "撥款金額（扣完手續費）", payoutDate: "撥款日期",
};

/** 每個欄位可能的標題寫法（越前面越優先）。比對前會先去掉空白、括號、底線並轉小寫 */
export const REPORT_HEADER_CANDIDATES: Record<ReportField, string[]> = {
  ref: [
    "特店訂單編號", "廠商訂單編號", "商店訂單編號", "店家訂單編號", "特店交易編號", "廠商交易編號", "商店交易編號",
    "merchanttradeno", "merchantorderno", "訂單編號", "訂單號碼", "訂單號", "orderno", "ordernumber", "orderid",
  ],
  amount: ["交易金額", "訂單金額", "授權金額", "付款金額", "消費金額", "請款金額", "tradeamt", "amount", "amt", "金額"],
  fee: ["交易手續費", "金流手續費", "手續費金額", "手續費合計", "手續費", "處理費", "handlingcharge", "fee"],
  net: ["撥款金額", "應收款項", "實收金額", "撥款淨額", "實際撥款金額", "應撥金額", "入帳金額", "淨額", "netamount", "net"],
  payoutDate: ["撥款日期", "預計撥款日", "實際撥款日", "撥款日", "入帳日期", "payoutdate", "funddate"],
};

export type ReportColumns = Record<ReportField, number | null>;
export interface ReportMapping { headerRow?: number | null; columns?: Partial<Record<ReportField, number | null>> }

export interface ReportRow {
  /** 檔案裡的第幾列（從 1 算），給使用者回頭找 */
  line: number;
  ref: string;
  /** 交易金額（全額）；報表沒有這一欄時是 null，只用訂單編號去對 */
  amount: number | null;
  fee: number;
  /** 報表寫的撥款金額；沒有這一欄是 null */
  net: number | null;
  payoutDate: string | null;
  /** 這一列要提醒使用者的事（例如金額 − 手續費 ≠ 撥款金額） */
  notes: string[];
}

export interface ParsedReport {
  /** 標題列在第幾列（從 0 算）；整份都找不到像標題的列是 null */
  headerRow: number | null;
  headers: string[];
  columns: ReportColumns;
  /** 找不到的必要欄位；有值就代表要請使用者指定欄位 */
  columnsMissing: ReportField[];
  rows: ReportRow[];
  /** 沒有採用的列（看不懂的金額、沒有訂單編號卻有金額…），一律列出來不默默丟掉 */
  skipped: Array<{ line: number; text: string; reason: string }>;
  /** 合計／小計列的數量（不是訂單，不採用） */
  summaryRows: number;
  warnings: string[];
}

const cellText = (value: unknown): string => (value === null || value === undefined ? "" : String(value)).normalize("NFKC").replace(/ /g, " ").trim();
export const normalizeHeader = (value: unknown): string => cellText(value).toLowerCase().replace(/[\s_\-()[\]:：*＊]/g, "");

/** 貼上或上傳的 CSV 文字 → 二維表格（逗號或 Tab 分隔，支援引號） */
export function reportGridFromText(text: string): string[][] {
  const grid: string[][] = [];
  for (const raw of String(text ?? "").replace(/^﻿/, "").split(/\r?\n/)) {
    if (!raw.trim()) { grid.push([]); continue; }
    // 有 Tab 而且沒有逗號：當成 Tab 分隔（從 Excel 複製貼上的樣子）
    const cells = raw.includes("\t") && !raw.includes(",") ? raw.split("\t") : parseCsvLine(raw) ?? raw.split(",");
    grid.push(cells.map(c => cellText(c).replace(/^="?(.*?)"?$/, "$1")));
  }
  return grid;
}

/** 在一列標題裡找各欄位的位置：先找完全一樣的，再找「包含」的；一欄只會被一個欄位用掉 */
export function detectReportColumns(headerCells: unknown[]): ReportColumns {
  const headers = headerCells.map(normalizeHeader);
  const taken = new Set<number>();
  const columns: ReportColumns = { ref: null, amount: null, fee: null, net: null, payoutDate: null };
  // 「手續費率」「折扣%」這種不是金額
  const notMoney = (h: string): boolean => /率|%|比例/.test(h);
  const usable = (field: ReportField, index: number): boolean =>
    !taken.has(index) && headers[index] !== "" && !((field === "amount" || field === "fee" || field === "net") && notMoney(headers[index]));
  const assign = (field: ReportField, index: number): void => { columns[field] = index; taken.add(index); };
  // 先找意思最明確的（撥款日期、手續費、撥款金額），最後才輪到最籠統的「金額」
  const order: ReportField[] = ["payoutDate", "fee", "net", "ref", "amount"];
  for (const exact of [true, false]) {
    for (const field of order) {
      if (columns[field] !== null) continue;
      for (const candidate of REPORT_HEADER_CANDIDATES[field]) {
        // 很短的英文（fee、net、amt）只接受完全一樣，免得對到 feetype、internet 這種字
        if (!exact && /^[a-z]{1,6}$/.test(candidate)) continue;
        const index = headers.findIndex((h, i) => usable(field, i) && (exact ? h === candidate : h.includes(candidate)));
        if (index >= 0) { assign(field, index); break; }
      }
    }
  }
  return columns;
}

/** 必要欄位：一定要有訂單編號；交易金額和手續費至少要有一個（都沒有就不知道每筆扣多少） */
export function missingReportFields(columns: ReportColumns): ReportField[] {
  const missing: ReportField[] = [];
  if (columns.ref === null) missing.push("ref");
  if (columns.amount === null && columns.fee === null) missing.push("amount");
  return missing;
}

/** 找標題列：前 30 列裡認得最多欄位的那一列（要認得訂單編號才算數） */
export function findReportHeader(grid: unknown[][]): { headerRow: number | null; columns: ReportColumns } {
  const empty: ReportColumns = { ref: null, amount: null, fee: null, net: null, payoutDate: null };
  let best: { headerRow: number; columns: ReportColumns; score: number } | null = null;
  let firstTable: number | null = null;
  for (let i = 0; i < Math.min(grid.length, 30); i++) {
    const row = Array.isArray(grid[i]) ? grid[i] : [];
    if (row.filter(c => cellText(c) !== "").length < 2) continue;
    if (firstTable === null) firstTable = i;
    const columns = detectReportColumns(row);
    const found = REPORT_FIELDS.filter(f => columns[f] !== null).length;
    if (found === 0) continue;
    const score = found + (columns.ref !== null ? 10 : 0);
    if (!best || score > best.score) best = { headerRow: i, columns, score };
  }
  if (best) return { headerRow: best.headerRow, columns: best.columns };
  // 完全認不得：把第一個像表格的列當標題，讓使用者自己指定欄位
  return { headerRow: firstTable, columns: empty };
}

/** 金額欄：空白回 null、看不懂回 NaN */
function cellMoney(value: unknown): number | null {
  const text = cellText(value).replace(/元$|TWD|NTD/gi, "").trim();
  if (text === "" || text === "-") return null;
  const parsed = parseBankAmount(text);
  return parsed === null ? NaN : parsed;
}

/** 日期欄：民國／西元各種寫法，或 Excel 的日期序號（例如 46361） */
export function parseReportDate(value: unknown): string | null {
  const text = cellText(value);
  if (!text) return null;
  const parsed = parseBankDate(text);
  if (parsed) return parsed;
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    if (serial > 20000 && serial < 80000) return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
  }
  return null;
}

/**
 * 讀撥款報表（純計算）。mapping 是使用者在畫面上指定的欄位，有給就以它為準。
 * 不會修正任何數字：看不懂的列放 skipped、數字怪怪的列加 notes，全部交給畫面顯示。
 */
export function parsePayoutReport(grid: unknown[][], mapping?: ReportMapping | null): ParsedReport {
  const detected = findReportHeader(grid);
  const wantedHeader = mapping?.headerRow;
  const headerRow = typeof wantedHeader === "number" && Number.isInteger(wantedHeader) && wantedHeader >= 0 && wantedHeader < grid.length ? wantedHeader : detected.headerRow;
  const headerCells = headerRow === null ? [] : (Array.isArray(grid[headerRow]) ? grid[headerRow] : []);
  const headers = headerCells.map(cellText);
  const columns: ReportColumns = headerRow === detected.headerRow ? { ...detected.columns } : detectReportColumns(headerCells);
  for (const field of REPORT_FIELDS) {
    if (!mapping?.columns || !(field in mapping.columns)) continue;
    const index = mapping.columns[field];
    columns[field] = typeof index === "number" && Number.isInteger(index) && index >= 0 && index < headers.length ? index : null;
  }
  const result: ParsedReport = { headerRow, headers, columns, columnsMissing: missingReportFields(columns), rows: [], skipped: [], summaryRows: 0, warnings: [] };
  if (headerRow === null || result.columnsMissing.length > 0) return result;

  const at = (row: unknown[], field: ReportField): unknown => (columns[field] === null ? undefined : row[columns[field] as number]);
  let feeFromNet = 0, feeSignFlipped = 0, badDates = 0, decimals = 0;
  for (let i = headerRow + 1; i < grid.length; i++) {
    const row = Array.isArray(grid[i]) ? grid[i] : [];
    const filled = row.map(cellText).filter(c => c !== "");
    if (filled.length === 0) continue;
    const line = i + 1;
    const preview = filled.slice(0, 6).join("｜").slice(0, 120);
    const ref = cellText(at(row, "ref"));
    const amountRaw = cellMoney(at(row, "amount"));
    const feeRaw = cellMoney(at(row, "fee"));
    const netRaw = cellMoney(at(row, "net"));
    // 合計、小計列不是訂單：訂單編號那格是空的或本身就寫「合計」才算，免得把商品名稱剛好是 Total… 的訂單丟掉
    const summaryLabel = /^(合計|總計|小計|總額|總金額|total|subtotal)/i;
    if (summaryLabel.test(ref) || (!ref && filled.some(c => summaryLabel.test(c)))) { result.summaryRows += 1; continue; }
    if (!ref) {
      // 沒有訂單編號卻有金額：可能是通路另外扣的費用，不能默默丟掉
      if ([amountRaw, feeRaw, netRaw].some(n => n !== null && n !== 0)) result.skipped.push({ line, text: preview, reason: "這一列沒有訂單編號但有金額（如果是通路另外扣的費用，請填在「其他扣款」）" });
      continue;
    }
    if (normalizeHeader(ref) === normalizeHeader(headers[columns.ref as number])) continue; // 分頁重複的標題列
    if (/^\d(\.\d+)?e\+\d+$/i.test(ref)) { result.skipped.push({ line, text: preview, reason: "訂單編號被 Excel 變成科學記號（例如 1.23E+15），請把那一欄改成文字格式後重新匯出" }); continue; }
    if ([amountRaw, feeRaw, netRaw].some(n => n !== null && Number.isNaN(n))) { result.skipped.push({ line, text: preview, reason: "金額、手續費或撥款金額不是數字" }); continue; }
    if (columns.amount !== null && amountRaw === null) { result.skipped.push({ line, text: preview, reason: "交易金額是空的" }); continue; }

    const notes: string[] = [];
    const amount = amountRaw === null ? null : round2(amountRaw);
    const net = netRaw === null ? null : round2(netRaw);
    let fee = round2(feeRaw ?? 0);
    if (columns.fee === null && amount !== null && net !== null) {
      // 報表沒有手續費欄：用「交易金額 − 撥款金額」當手續費
      fee = round2(amount - net); feeFromNet += 1;
    } else if (amount !== null && amount > 0 && fee < 0 && net !== null && round2(amount + fee) === net) {
      // 手續費寫成負數（代表扣款），而且跟撥款金額對得起來
      fee = -fee; feeSignFlipped += 1;
    }
    if (amount !== null && net !== null && round2(amount - fee) !== net) notes.push(`報表自己對不起來：交易金額 ${amount} − 手續費 ${fee} = ${round2(amount - fee)}，但撥款金額寫 ${net}`);
    if ([amount, fee, net].some(n => n !== null && !Number.isInteger(n))) decimals += 1;
    const dateCell = cellText(at(row, "payoutDate"));
    const payoutDate = parseReportDate(dateCell);
    if (dateCell && !payoutDate) badDates += 1;
    result.rows.push({ line, ref, amount, fee, net, payoutDate, notes });
  }
  if (columns.amount === null) result.warnings.push("報表沒有交易金額欄：只用訂單編號去對，同一張訂單同時有收款和退款時會分不出來");
  if (columns.fee === null && columns.net === null) result.warnings.push("報表沒有手續費欄，也沒有撥款金額欄：每一筆的手續費都會當成 0，請確認這是對的");
  if (feeFromNet > 0) result.warnings.push(`報表沒有手續費欄：${feeFromNet} 筆的手續費是用「交易金額 − 撥款金額」算出來的`);
  if (feeSignFlipped > 0) result.warnings.push(`有 ${feeSignFlipped} 筆的手續費在報表裡寫成負數，已當成扣款（跟撥款金額對得起來）`);
  if (badDates > 0) result.warnings.push(`有 ${badDates} 筆的撥款日期看不懂，這幾筆不會出現在「依撥款日期挑選」裡`);
  if (decimals > 0) result.warnings.push(`有 ${decimals} 筆的金額帶小數，請確認報表的幣別是新台幣`);
  return result;
}

/** 找不到必要欄位時給使用者看的說明：缺什麼、檔案裡讀到哪些標題 */
export function reportColumnProblem(parsed: ParsedReport): string | null {
  if (parsed.headerRow === null) return "這個檔案裡找不到像表格的內容（至少要有一列標題和一列資料）";
  if (parsed.columnsMissing.length === 0) return null;
  const need = parsed.columnsMissing.map(f => (f === "amount" ? "交易金額（或手續費）" : REPORT_FIELD_LABELS[f])).join("、");
  const found = parsed.headers.filter(h => h !== "");
  return `找不到「${need}」這一欄。檔案第 ${parsed.headerRow + 1} 列讀到的標題是：${found.length > 0 ? found.join("、") : "（空白）"}。請在下面指定各欄位對應哪一個標題`;
}

/** 報表裡有幾個不同的撥款日期（一份報表常常包含好幾次撥款） */
export function reportPayoutDates(rows: ReportRow[]): Array<{ date: string; count: number; net: number }> {
  const groups = new Map<string, { date: string; count: number; net: number }>();
  for (const row of rows) {
    if (!row.payoutDate) continue;
    const group = groups.get(row.payoutDate) ?? { date: row.payoutDate, count: 0, net: 0 };
    group.count += 1;
    group.net = round2(group.net + (row.net ?? round2((row.amount ?? 0) - row.fee)));
    groups.set(row.payoutDate, group);
  }
  return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export interface ReportMatchedRow {
  line: number; receivableId: number; ref: string; orderNumber: string | null; entryDate: string | null;
  amount: number; fee: number; expectedFee: number | null;
  /** 這次實際扣的 − 訂單進來時來源網站回報的；沒有回報過是 null */
  feeDiff: number | null;
  reportNet: number | null; notes: string[];
}
export interface ReportReconciliation {
  /** 交給原本撥款沖銷用的明細（訂單編號、金額、手續費），跟報表列一一對應 */
  lines: PayoutLineInput[];
  plan: PayoutPlan;
  matched: ReportMatchedRow[];
  /** 報表有、帳上對不到的列 */
  unmatched: Array<{ line: number; ref: string; amount: number | null; fee: number; net: number | null; reason: string }>;
  /** 帳上還沒撥款、日期不晚於這批最後一筆、但報表裡沒有的欠款（最多列 200 筆） */
  notInReport: Array<{ receivableId: number; ref: string; orderNumber: string | null; entryDate: string | null; amount: number }>;
  notInReportCount: number; notInReportAmount: number;
  /** 比這批還晚的欠款（正常會在之後的撥款出現），只給數量 */
  laterCount: number; laterAmount: number;
  totals: {
    reportRows: number; reportAmount: number | null; reportFee: number;
    /** 報表全部列的撥款金額合計；報表沒有撥款金額欄時用「交易金額 − 手續費」算 */
    reportNet: number | null; reportNetFromColumn: boolean;
    matchedCount: number; matchedGross: number; matchedFee: number; matchedNet: number;
    /** 報表撥款合計 − 帳上對到的淨額；0 才是完全一致 */
    netDifference: number | null;
    feeDiffCount: number; feeDiffTotal: number;
  };
}

/** 把報表的列對到還沒撥款的欠款（純計算）。比對規則跟手動貼明細完全一樣（planPayout），這裡只多整理差異 */
export function reconcileReport(open: OpenReceivable[], rows: ReportRow[], extraFee = 0): ReportReconciliation {
  const lines: PayoutLineInput[] = rows.map(r => ({ ref: r.ref, amount: r.amount, fee: r.fee }));
  const plan = planPayout(open, lines, extraFee);
  const reasonByIndex = new Map(plan.problems.map(p => [p.line - 1, p.reason]));
  const byId = new Map(open.map(r => [r.id, r]));
  const matched: ReportMatchedRow[] = [];
  const unmatched: ReportReconciliation["unmatched"] = [];
  let cursor = 0;
  rows.forEach((row, index) => {
    const reason = reasonByIndex.get(index);
    if (reason !== undefined) { unmatched.push({ line: row.line, ref: row.ref, amount: row.amount, fee: row.fee, net: row.net, reason }); return; }
    const m = plan.matched[cursor++];
    if (!m) return;
    const notes = [...row.notes];
    // 退款：帳上是負數，報表可能寫正數；撥款金額的正負也跟著不同，這裡只提醒不判斷
    if (row.amount !== null && row.amount !== m.amount) notes.push(`報表金額寫 ${row.amount}，帳上這筆是 ${m.amount}（退款）`);
    matched.push({
      line: row.line, receivableId: m.receivableId, ref: row.ref, orderNumber: m.orderNumber, entryDate: byId.get(m.receivableId)?.entryDate ?? null,
      amount: m.amount, fee: m.fee, expectedFee: m.expectedFee, feeDiff: m.expectedFee === null ? null : round2(m.fee - m.expectedFee), reportNet: row.net, notes,
    });
  });

  const usedIds = new Set(matched.map(m => m.receivableId));
  const lastDate = matched.reduce<string>((max, m) => (m.entryDate && m.entryDate > max ? m.entryDate : max), "");
  const notInReport: ReportReconciliation["notInReport"] = [];
  let notInReportCount = 0, notInReportAmount = 0, laterCount = 0, laterAmount = 0;
  for (const r of open) {
    if (usedIds.has(r.id)) continue;
    const date = r.entryDate ?? null;
    if (lastDate && date && date <= lastDate) {
      notInReportCount += 1; notInReportAmount = round2(notInReportAmount + r.amount);
      if (notInReport.length < 200) notInReport.push({ receivableId: r.id, ref: r.externalRef, orderNumber: r.orderNumber, entryDate: date, amount: r.amount });
    } else { laterCount += 1; laterAmount = round2(laterAmount + r.amount); }
  }

  const hasAmount = rows.length > 0 && rows.every(r => r.amount !== null);
  const netFromColumn = rows.length > 0 && rows.every(r => r.net !== null);
  const reportAmount = hasAmount ? round2(rows.reduce((sum, r) => sum + (r.amount as number), 0)) : null;
  const reportFee = round2(rows.reduce((sum, r) => sum + r.fee, 0));
  const reportNet = netFromColumn ? round2(rows.reduce((sum, r) => sum + (r.net as number), 0)) : reportAmount === null ? null : round2(reportAmount - reportFee);
  const matchedNet = round2(plan.gross - plan.fee);
  const feeDiffs = matched.filter(m => m.feeDiff !== null && m.feeDiff !== 0);
  return {
    lines, plan, matched, unmatched, notInReport, notInReportCount, notInReportAmount, laterCount, laterAmount,
    totals: {
      reportRows: rows.length, reportAmount, reportFee, reportNet, reportNetFromColumn: netFromColumn,
      matchedCount: matched.length, matchedGross: plan.gross, matchedFee: plan.fee, matchedNet,
      netDifference: reportNet === null ? null : round2(reportNet - matchedNet),
      feeDiffCount: feeDiffs.length, feeDiffTotal: round2(feeDiffs.reduce((sum, m) => sum + (m.feeDiff as number), 0)),
    },
  };
}
