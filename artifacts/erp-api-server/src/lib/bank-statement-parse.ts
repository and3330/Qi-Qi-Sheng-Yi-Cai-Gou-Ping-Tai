/**
 * 銀行明細解析：CSV（含國泰等網銀匯出的「提出／存入」欄位、民國年日期、Big5 編碼）與國泰世華企業網銀列印的 PDF。
 * 純函式，不碰資料庫，方便測試。
 */

export interface ParsedBankRow {
  transactionDate: string; // YYYY-MM-DD
  description: string | null;
  /** 支出（提出） */
  debit: number;
  /** 存入 */
  credit: number;
  balance: number | null;
  reference: string | null;
  counterparty: string | null;
}

export interface ParsedStatement {
  rows: ParsedBankRow[];
  errors: string[];
  accountNumber: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  openingBalance: number | null;
  closingBalance: number | null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 民國年（1151102、115/11/02、115.11.2）與西元（2026-11-02、2026/11/2、20261102）日期 → YYYY-MM-DD */
export function parseBankDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.normalize("NFKC").trim();
  let y: number, m: number, d: number;
  let mt = s.match(/^(\d{3})(\d{2})(\d{2})$/);
  if (mt) { y = Number(mt[1]) + 1911; m = Number(mt[2]); d = Number(mt[3]); }
  else if ((mt = s.match(/^(\d{4})(\d{2})(\d{2})$/))) { y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]); }
  else if ((mt = s.match(/^(\d{2,4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?:\D.*)?$/))) {
    y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]);
    if (y < 1000) y += 1911;
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** 金額：去千分位、貨幣符號；空白視為 0；無法解析回傳 null */
export function parseBankAmount(raw: string | null | undefined): number | null {
  if (raw == null) return 0;
  const cleaned = raw.normalize("NFKC").replace(/[,$\s]/g, "").replace(/^NT\$?/i, "");
  if (cleaned === "" || cleaned === "-") return 0;
  const neg = /^\(.*\)$/.test(cleaned);
  const n = Number(neg ? cleaned.slice(1, -1) : cleaned);
  if (!Number.isFinite(n)) return null;
  return Math.round((neg ? -n : n) * 100) / 100;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** 檔頭的帳號與期間（國泰：「帳戶： 123456789012 … 自2026/11/01至2026/11/30」） */
function parseHeaderInfo(text: string) {
  const acct = text.match(/帳\s*(?:戶|號)\s*[:：,\s"]*(\d[\d-]{7,})/);
  const period = text.match(/自\s*(\d{2,4}[/\-.]\d{1,2}[/\-.]\d{1,2})\s*至\s*(\d{2,4}[/\-.]\d{1,2}[/\-.]\d{1,2})/);
  return {
    accountNumber: acct ? acct[1].replace(/-/g, "") : null,
    periodStart: period ? parseBankDate(period[1]) : null,
    periodEnd: period ? parseBankDate(period[2]) : null,
  };
}

/** 位元組 → 文字：先試 UTF-8，有亂碼再用 Big5（台灣銀行網銀常見） */
export function decodeBankText(buf: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (!utf8.includes("�")) return utf8.replace(/^﻿/, "");
  try { return new TextDecoder("big5").decode(buf); } catch { return utf8.replace(/^﻿/, ""); }
}

/** 支援引號欄位的 CSV 單行解析；引號未閉合回傳 null */
export function parseCsvLine(line: string): string[] | null {
  const cols: string[] = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") { cols.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  if (inQ) return null;
  cols.push(cur.trim());
  return cols;
}

const findCol = (header: string[], keys: string[]) => {
  for (const k of keys) {
    const i = header.findIndex(h => h.includes(k));
    if (i >= 0) return i;
  }
  return -1;
};

/**
 * 依餘額變化判斷每筆是存入還是提出。
 * 第一筆沒有前一筆餘額，改用期末合計（提出／存入總金額）或期初餘額判斷，最後才看摘要關鍵字。
 */
function resolveDirections(
  items: { amount: number; balance: number; summary: string }[],
  totals: { withdrawal: number | null; deposit: number | null },
  errors: string[],
  label: (i: number) => string,
): ("in" | "out")[] {
  const dirs: ("in" | "out" | null)[] = items.map((it, i) => {
    if (i === 0) return null;
    const diff = round2(it.balance - items[i - 1].balance);
    if (near(diff, it.amount)) return "in";
    if (near(diff, -it.amount)) return "out";
    return null;
  });
  const keywordDir = (s: string): "in" | "out" => (/存入|轉入|匯入|入帳|利息|退款|收入/.test(s) ? "in" : "out");
  // 第一筆：用合計反推
  if (items.length > 0) {
    let sumOut = 0, sumIn = 0;
    dirs.forEach((d, i) => { if (i > 0 && d === "out") sumOut += items[i].amount; if (i > 0 && d === "in") sumIn += items[i].amount; });
    const a0 = items[0].amount;
    if (totals.withdrawal != null && near(round2(totals.withdrawal - sumOut), a0) && !(totals.deposit != null && near(round2(totals.deposit - sumIn), a0))) dirs[0] = "out";
    else if (totals.deposit != null && near(round2(totals.deposit - sumIn), a0)) dirs[0] = "in";
  }
  return dirs.map((d, i) => {
    if (d) return d;
    if (i > 0) errors.push(`${label(i)}: 餘額和金額對不起來，依摘要「${items[i].summary}」判斷${keywordDir(items[i].summary) === "in" ? "存入" : "提出"}，請核對`);
    return keywordDir(items[i].summary);
  });
}

/** 一般網銀 CSV：自動找標題列，認得 提出/支出/借、存入/收入/貸、帳務日/交易日/日期、存摺摘要/摘要、對方帳號、備註、餘額 */
export function parseBankCsv(text: string): ParsedStatement {
  const normalized = text.replace(/^﻿/, "").normalize("NFKC");
  const lines = normalized.split(/\r?\n/).filter(l => l.trim());
  const errors: string[] = [];
  const info = parseHeaderInfo(lines.slice(0, 10).join("\n"));
  const empty: ParsedStatement = { rows: [], errors, ...info, openingBalance: null, closingBalance: null };

  const dateKeys = ["帳務日", "交易日期", "交易日", "日期", "date"];
  let headerIdx = -1;
  let header: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const cols = parseCsvLine(lines[i]);
    if (!cols) continue;
    const lower = cols.map(c => c.toLowerCase());
    if (findCol(lower, dateKeys) >= 0 && lower.some(c => /提出|支出|存入|收入|借|貸|金額|debit|credit|amount|withdraw|deposit/.test(c))) {
      headerIdx = i; header = lower; break;
    }
  }
  if (headerIdx < 0) { errors.push("找不到標題列：需要日期欄位（帳務日／交易日／日期）和金額欄位（提出／存入、支出／收入或借／貸）"); return empty; }

  const dateIdx = findCol(header, dateKeys);
  const outIdx = findCol(header, ["提出", "支出", "提款", "withdraw", "debit", "借"]);
  const inIdx = findCol(header, ["存入", "收入", "存款", "deposit", "credit", "貸"]);
  const amountIdx = outIdx < 0 && inIdx < 0 ? findCol(header, ["金額", "amount"]) : -1;
  const balIdx = findCol(header, ["餘額", "balance"]);
  const descIdx = findCol(header, ["存摺摘要", "摘要", "說明", "desc", "memo"]);
  const cpIdx = findCol(header, ["對方帳號", "對方戶名", "對方", "戶名", "payee"]);
  const noteIdx = findCol(header, ["備註", "附言", "參考", "ref", "note"]);

  type Raw = { line: number; date: string; out: number; inn: number; signed: number | null; balance: number | null; desc: string; cp: string; note: string };
  const raws: Raw[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (!cols) { errors.push(`第 ${i + 1} 行: 格式錯誤（引號未閉合），已略過`); continue; }
    const dateVal = cols[dateIdx];
    const date = parseBankDate(dateVal);
    if (!date) {
      // 合計列、空白列、頁尾說明不是交易，安靜略過；看起來像日期卻解析失敗才回報
      if (dateVal && /\d/.test(dateVal) && !/合計|總計|累計/.test(lines[i])) errors.push(`第 ${i + 1} 行: 日期格式無效 "${dateVal}"`);
      continue;
    }
    const out = outIdx >= 0 ? parseBankAmount(cols[outIdx]) : 0;
    const inn = inIdx >= 0 ? parseBankAmount(cols[inIdx]) : 0;
    const signed = amountIdx >= 0 ? parseBankAmount(cols[amountIdx]) : null;
    const balance = balIdx >= 0 && cols[balIdx] ? parseBankAmount(cols[balIdx]) : null;
    if (out === null || inn === null || (amountIdx >= 0 && signed === null)) { errors.push(`第 ${i + 1} 行: 金額格式無效，已略過`); continue; }
    raws.push({ line: i + 1, date, out: Math.abs(out), inn: Math.abs(inn), signed, balance, desc: descIdx >= 0 ? cols[descIdx] || "" : "", cp: cpIdx >= 0 ? cols[cpIdx] || "" : "", note: noteIdx >= 0 ? cols[noteIdx] || "" : "" });
  }

  const rows: ParsedBankRow[] = [];
  for (const r of raws) {
    let debit = r.out, credit = r.inn;
    if (r.signed !== null) { debit = r.signed < 0 ? -r.signed : 0; credit = r.signed > 0 ? r.signed : 0; }
    if (debit === 0 && credit === 0) { errors.push(`第 ${r.line} 行: 提出、存入都是 0，已略過`); continue; }
    if (debit > 0 && credit > 0) { errors.push(`第 ${r.line} 行: 提出、存入同時有金額，已略過`); continue; }
    rows.push({
      transactionDate: r.date,
      description: r.desc || null,
      debit, credit,
      balance: r.balance,
      reference: null,
      counterparty: [r.note, r.cp].filter(Boolean).join(" ") || null,
    });
  }
  const first = rows[0], last = rows[rows.length - 1];
  return {
    ...empty,
    rows,
    openingBalance: first && first.balance != null ? round2(first.balance - first.credit + first.debit) : null,
    closingBalance: last && last.balance != null ? last.balance : null,
  };
}

const CJK = /[　-鿿＀-￯]/;
const TAIL = /^(?:(\S*分行|營業部|自動化交易?)\s+)?(\d{7})\s+(\d{6})$/;
const SKIP = /企業網路銀行|^https?:|^===\s*page|^序號|^目前累計|^\d+\.\s*(本表|用戶)/;

/** 國泰世華企業網銀「帳戶明細」列印的 PDF 文字（由 unpdf 抽出） */
export function parseCathayPdfText(text: string): ParsedStatement {
  const norm = text.normalize("NFKC");
  const errors: string[] = [];
  const info = parseHeaderInfo(norm);
  const tw = norm.match(/提出\s*(\d+)\s*筆\s*[,，]?\s*總金額\s*[:：]\s*([\d,]+(?:\.\d+)?)/);
  const td = norm.match(/存入\s*(\d+)\s*筆\s*[,，]?\s*總金額\s*[:：]\s*([\d,]+(?:\.\d+)?)/);
  const totals = { withdrawal: tw ? parseBankAmount(tw[2]) : null, deposit: td ? parseBankAmount(td[2]) : null };

  type Row = { seq: number; date: string; amount: number; balance: number; body: string; tail: string };
  const rows: Row[] = [];
  let cur: Row | null = null;
  for (const rawLine of norm.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^帳\s*戶/.test(line)) { cur = null; continue; }
    if (SKIP.test(line)) { cur = null; continue; }
    const m = line.match(/^(\d{1,4})\s+(\d{7})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s*(.*)$/);
    if (m) {
      const date = parseBankDate(m[2]);
      if (!date) { errors.push(`序號 ${m[1]}: 帳務日無效 "${m[2]}"`); cur = null; continue; }
      cur = { seq: Number(m[1]), date, amount: parseBankAmount(m[3]) ?? 0, balance: parseBankAmount(m[4]) ?? 0, body: "", tail: "" };
      rows.push(cur);
      let rest = m[5].trim();
      const t = rest.match(/\s*((?:\S*分行|營業部|自動化交易?)\s+)?(\d{7})\s+(\d{6})$/);
      if (t) { cur.tail = t[0]; rest = rest.slice(0, t.index).trim(); }
      cur.body = rest;
      continue;
    }
    if (!cur) continue;
    if (TAIL.test(line)) { cur.tail = line; continue; }
    // 欄位內換行：中文接中文直接接起來，其他加空白
    if (cur.body && CJK.test(cur.body.slice(-1)) && CJK.test(line[0])) cur.body += line;
    else cur.body = cur.body ? `${cur.body} ${line}` : line;
  }

  // 尾端的分行名稱（可能因換行留在本文最後）也拿掉
  const items = rows.map(r => {
    const body = r.body.replace(/\s+(\S*分行|營業部|自動化交易?)$/, "").trim();
    const tokens = body.split(/\s+/).filter(Boolean);
    const summary = tokens.shift() || "";
    const account = tokens[0] && /^\d{10,}$/.test(tokens[0]) ? tokens.shift()! : "";
    const note = tokens.join(" ");
    return { ...r, summary, account, note };
  });

  const dirs = resolveDirections(items, totals, errors, i => `序號 ${items[i].seq}`);
  const out: ParsedBankRow[] = items.map((it, i) => ({
    transactionDate: it.date,
    description: it.summary || null,
    debit: dirs[i] === "out" ? it.amount : 0,
    credit: dirs[i] === "in" ? it.amount : 0,
    balance: it.balance,
    reference: null,
    counterparty: [it.note, it.account].filter(Boolean).join(" ") || null,
  }));

  if (rows.length === 0) errors.push("PDF 裡找不到交易明細（目前只認得國泰世華企業網銀的帳戶明細列印格式）");
  const sumOut = round2(out.reduce((s, r) => s + r.debit, 0));
  const sumIn = round2(out.reduce((s, r) => s + r.credit, 0));
  if (totals.withdrawal != null && !near(sumOut, totals.withdrawal)) errors.push(`提出合計 ${sumOut} 和銀行頁尾 ${totals.withdrawal} 不符，請核對`);
  if (totals.deposit != null && !near(sumIn, totals.deposit)) errors.push(`存入合計 ${sumIn} 和銀行頁尾 ${totals.deposit} 不符，請核對`);

  const first = out[0], last = out[out.length - 1];
  return {
    rows: out, errors, ...info,
    openingBalance: first && first.balance != null ? round2(first.balance - first.credit + first.debit) : null,
    closingBalance: last ? last.balance : null,
  };
}

/** 從 PDF 位元組抽文字再解析（unpdf 延遲載入，只有上傳 PDF 時才用到） */
export async function parseBankPdf(buf: Uint8Array): Promise<ParsedStatement> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(buf);
  const { text } = await extractText(pdf, { mergePages: false });
  return parseCathayPdfText((text as string[]).join("\n"));
}

/** 銀行入帳日和帳上日期最多差幾天還算同一筆 */
export const MATCH_WINDOW_DAYS = 10;

export const dayNum = (d: string) => Math.round(Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`) / 86400000);
export const shiftDate = (d: string, days: number) => new Date((dayNum(d) + days) * 86400000).toISOString().slice(0, 10);

/**
 * 一對一配對：每筆銀行明細找同金額、同方向、日期最接近的帳上紀錄；
 * 依日期差由小到大分配，同一筆帳上紀錄只配一次（例如多筆 15 元跨行費用各配各的）。
 */
export function greedyMatch<C extends { key: number; date: string; signedAmount: number }>(
  entries: { id: number; date: string; signedAmount: number }[],
  candidates: C[],
  windowDays = MATCH_WINDOW_DAYS,
): Map<number, C> {
  const pairs: { e: number; c: C; dist: number }[] = [];
  for (const e of entries) {
    for (const c of candidates) {
      if (Math.abs(c.signedAmount - e.signedAmount) >= 0.005) continue;
      const dist = Math.abs(dayNum(c.date) - dayNum(e.date));
      if (dist <= windowDays) pairs.push({ e: e.id, c, dist });
    }
  }
  pairs.sort((a, b) => a.dist - b.dist || a.e - b.e || a.c.key - b.c.key);
  const usedE = new Set<number>(), usedC = new Set<number>();
  const out = new Map<number, C>();
  for (const p of pairs) {
    if (usedE.has(p.e) || usedC.has(p.c.key)) continue;
    usedE.add(p.e); usedC.add(p.c.key);
    out.set(p.e, p.c);
  }
  return out;
}


/** 跨行費用、手續費這類明細 */
export const isBankFee = (description: string | null | undefined) => /跨行費|手續費|匯費/.test(description || "");

/**
 * 第二輪：帳上把「轉帳＋手續費」記成一張分錄（例如 10,015 = 轉出 10,000 + 跨行費用 15），
 * 銀行卻是兩筆。把一筆轉出和緊接在後、同一天的手續費加起來再找一次。
 * entries 要照銀行明細原本的順序；回傳 [轉出明細 id, 手續費明細 id, 分錄]。
 */
export function matchTransferWithFee<C extends { key: number; date: string; signedAmount: number }>(
  entries: { id: number; date: string; signedAmount: number; description: string | null }[],
  candidates: C[],
  windowDays = MATCH_WINDOW_DAYS,
): [number, number, C][] {
  const pairs: { a: number; b: number; c: C; dist: number }[] = [];
  for (let i = 0; i < entries.length - 1; i++) {
    const a = entries[i], b = entries[i + 1];
    if (a.signedAmount >= 0 || isBankFee(a.description) || !isBankFee(b.description) || b.signedAmount >= 0 || a.date !== b.date) continue;
    const sum = Math.round((a.signedAmount + b.signedAmount) * 100) / 100;
    for (const c of candidates) {
      if (Math.abs(c.signedAmount - sum) >= 0.005) continue;
      const dist = Math.abs(dayNum(c.date) - dayNum(a.date));
      if (dist <= windowDays) pairs.push({ a: a.id, b: b.id, c, dist });
    }
  }
  pairs.sort((x, y) => x.dist - y.dist || x.a - y.a);
  const used = new Set<number>(), usedC = new Set<number>();
  const out: [number, number, C][] = [];
  for (const p of pairs) {
    if (used.has(p.a) || used.has(p.b) || usedC.has(p.c.key)) continue;
    used.add(p.a); used.add(p.b); usedC.add(p.c.key);
    out.push([p.a, p.b, p.c]);
  }
  return out;
}
