/**
 * 國泰世華 Global MyB2B「整批付款／薪資撥轉」上傳檔。
 *
 * 格式照銀行提供的「整批轉帳匯款與薪資轉撥工具」巨集一格一格對：每筆一行、固定寬度 361 個位元組、
 * Big5 編碼、行尾 CRLF。中文字算 2 個位元組，所以長度一律用位元組算，不能用字數算。
 * 這個檔只產生文字與位元組，匯款仍然要由人在網銀上傳、放行。
 */

export interface BankPayer { bankCode: string; accountNumber: string; taxId: string; accountName: string }

/** 一筆要匯的錢（還沒檢查過） */
export interface BankBatchItem {
  /** 給人看的來源，例如「SF-202612-0006」；有問題時用來指出是哪一筆 */
  ref: string;
  payeeName: string;
  bankCode?: string | null;
  accountNumber?: string | null;
  /** 收款人統編或身分證字號，可空白 */
  taxId?: string | null;
  email?: string | null;
  amount: number;
  memo?: string | null;
}

export interface BankBatchRow { refs: string[]; bankCode: string; accountNumber: string; taxId: string; name: string; amount: number; notify: "0" | "1"; email: string; feeMode: "15" | "13"; memo: string }
export interface BankBatchProblem { ref: string; payeeName: string; amount: number; reasons: string[] }
export interface BankBatchOptions { feeMode: "15" | "13"; notify: boolean; merge: boolean }

const WIDTH = { payerName: 70, name: 70, email: 50, memo: 50, taxId: 10, account: 16 } as const;
export const BANK_LINE_BYTES = 361;

// ───────── Big5 ─────────
let big5Table: Map<string, number> | null = null;
/** 字 → Big5 兩個位元組。Node 只內建 Big5 解碼，所以把整個碼區解一遍倒過來查 */
function big5Map(): Map<string, number> {
  if (big5Table) return big5Table;
  const decoder = new TextDecoder("big5", { fatal: true });
  const table = new Map<string, number>();
  for (let lead = 0xa1; lead <= 0xf9; lead++) {
    for (let trail = 0x40; trail <= 0xfe; trail++) {
      if (trail > 0x7e && trail < 0xa1) continue;
      // C6A1–C8FE 在銀行用的 Big5（cp950）沒有字，瀏覽器標準卻塞了別的字，跳過才不會寫出銀行不認得的碼
      if ((lead === 0xc6 && trail >= 0xa1) || lead === 0xc7 || lead === 0xc8) continue;
      try {
        const ch = decoder.decode(Uint8Array.of(lead, trail));
        if (ch.length === 1 && ch !== "�" && !table.has(ch)) table.set(ch, (lead << 8) | trail);
      } catch { /* 這個碼位沒有字 */ }
    }
  }
  big5Table = table;
  return table;
}

/** 一個字在 Big5 佔幾個位元組；0 表示 Big5 沒有這個字（銀行會變亂碼） */
function big5Width(ch: string): number {
  const code = ch.codePointAt(0)!;
  if (code >= 0x20 && code <= 0x7e) return 1;
  return big5Map().has(ch) ? 2 : 0;
}

/** Big5 寫不出來的字（難字、簡體字、表情符號） */
export function unsupportedChars(text: string): string[] {
  return Array.from(new Set(Array.from(text).filter(ch => big5Width(ch) === 0)));
}

export function big5ByteLength(text: string): number {
  return Array.from(text).reduce((n, ch) => n + big5Width(ch), 0);
}

/** 截到指定位元組數以內，不會把一個中文字切成半個 */
export function truncateBig5(text: string, maxBytes: number): string {
  let used = 0, out = "";
  for (const ch of Array.from(text)) {
    const w = big5Width(ch);
    if (used + w > maxBytes) break;
    used += w; out += ch;
  }
  return out;
}

function encodeBig5(text: string): Buffer {
  const bytes: number[] = [];
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0)!;
    if (code === 0x0d || code === 0x0a || (code >= 0x20 && code <= 0x7e)) { bytes.push(code); continue; }
    const pair = big5Map().get(ch);
    if (pair === undefined) throw new Error(`「${ch}」沒辦法寫進網銀檔`);
    bytes.push(pair >> 8, pair & 0xff);
  }
  return Buffer.from(bytes);
}

// ───────── 整理資料 ─────────
/** 全形英數與符號轉半形、去掉頭尾空白 */
export function toHalfWidth(text: string): string {
  return text.replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/　/g, " ").trim();
}
const digitsOnly = (text: string | null | undefined) => toHalfWidth(String(text ?? "")).replace(/[\s-]/g, "");
const padRight = (text: string, bytes: number) => text + " ".repeat(Math.max(0, bytes - big5ByteLength(text)));

/** 付款人（公司帳戶）資料有沒有問題；沒問題回傳 null */
export function payerProblem(payer: BankPayer): string | null {
  if (!/^\d{7}$/.test(digitsOnly(payer.bankCode))) return "付款行通匯代碼要 7 碼數字（國泰世華是 0130000 加分行，例如 0130017）";
  if (!/^\d{12}$/.test(digitsOnly(payer.accountNumber))) return "付款帳號要 12 碼數字";
  const taxId = toHalfWidth(payer.taxId).toUpperCase();
  if (!/^(\d{8}|[A-Z]\d{9})$/.test(taxId)) return "付款人統編要 8 碼（個人戶填身分證字號 10 碼）";
  const name = toHalfWidth(payer.accountName);
  if (!name) return "請填付款人戶名";
  const bad = unsupportedChars(name);
  if (bad.length > 0) return `付款人戶名有網銀不接受的字：${bad.join("、")}`;
  if (big5ByteLength(name) > WIDTH.payerName) return "付款人戶名太長（最多 35 個中文字）";
  return null;
}

/**
 * 把要付的單整理成網銀檔的一行一行。資料不齊的不會進檔案，另外列出原因，
 * 絕不替人補帳號或猜銀行代碼。merge 時同一個帳戶的幾張單合成一筆匯款。
 */
export function buildBankBatch(items: BankBatchItem[], opts: BankBatchOptions): { rows: BankBatchRow[]; problems: BankBatchProblem[]; total: number } {
  const rows: BankBatchRow[] = [];
  const problems: BankBatchProblem[] = [];
  const byAccount = new Map<string, BankBatchRow>();
  for (const item of items) {
    const reasons: string[] = [];
    const bankCode = digitsOnly(item.bankCode);
    const accountNumber = digitsOnly(item.accountNumber);
    const taxId = toHalfWidth(String(item.taxId ?? "")).toUpperCase();
    const name = toHalfWidth(item.payeeName || "");
    const email = toHalfWidth(String(item.email ?? ""));
    const amount = Number(item.amount);
    if (!bankCode) reasons.push("沒有銀行通匯代碼");
    else if (!/^\d{7}$/.test(bankCode)) reasons.push("銀行通匯代碼要 7 碼（銀行 3 碼＋分行 4 碼）");
    if (!accountNumber) reasons.push("沒有銀行帳號");
    else if (!/^\d{1,16}$/.test(accountNumber)) reasons.push("銀行帳號只能是數字，最多 16 碼");
    if (!name) reasons.push("沒有戶名");
    else {
      const bad = unsupportedChars(name);
      if (bad.length > 0) reasons.push(`戶名有網銀不接受的字：${bad.join("、")}`);
      else if (big5ByteLength(name) > WIDTH.name) reasons.push("戶名太長（最多 35 個中文字）");
    }
    if (taxId && (big5ByteLength(taxId) > WIDTH.taxId || unsupportedChars(taxId).length > 0)) reasons.push("統編或身分證字號格式不對");
    if (!Number.isFinite(amount) || amount <= 0) reasons.push("沒有要付的金額");
    else if (!Number.isInteger(amount)) reasons.push("金額有小數，網銀只收整數元");
    else if (amount > 999_999_999_999) reasons.push("金額太大");
    if (reasons.length > 0) { problems.push({ ref: item.ref, payeeName: item.payeeName, amount: Number.isFinite(amount) ? amount : 0, reasons }); continue; }

    const sendMail = opts.notify && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && unsupportedChars(email).length === 0 && email.length <= WIDTH.email;
    const memoSource = toHalfWidth(String(item.memo ?? "")).replace(/[\r\n\t]+/g, " ");
    const cleanMemo = Array.from(memoSource).filter(ch => big5Width(ch) > 0).join("");
    const key = `${bankCode}|${accountNumber}`;
    const existing = opts.merge ? byAccount.get(key) : undefined;
    if (existing) {
      existing.amount += amount;
      existing.refs.push(item.ref);
      existing.memo = truncateBig5([existing.memo, cleanMemo].filter(Boolean).join(" "), WIDTH.memo);
      continue;
    }
    const row: BankBatchRow = {
      refs: [item.ref], bankCode, accountNumber, taxId, name, amount,
      notify: sendMail ? "1" : "0", email: sendMail ? email : "", feeMode: opts.feeMode, memo: truncateBig5(cleanMemo, WIDTH.memo),
    };
    rows.push(row);
    byAccount.set(key, row);
  }
  return { rows, problems, total: rows.reduce((sum, r) => sum + r.amount, 0) };
}

/** 一筆匯款在檔案裡的那一行（不含換行），位置和銀行工具的巨集完全一樣 */
export function bankBatchLine(payer: BankPayer, row: BankBatchRow, payDate: string): string {
  return "0" + " ".repeat(8) + payDate + "SPU" + " ".repeat(10)
    + digitsOnly(payer.bankCode) + padRight(digitsOnly(payer.accountNumber), WIDTH.account)
    + padRight(toHalfWidth(payer.taxId).toUpperCase(), WIDTH.taxId) + padRight(toHalfWidth(payer.accountName), WIDTH.payerName)
    + "TWD+" + String(row.amount).padStart(12, "0") + "00"
    + row.bankCode + padRight(row.accountNumber, WIDTH.account) + padRight(row.taxId, WIDTH.taxId) + padRight(row.name, WIDTH.name)
    + row.notify + padRight(row.email, WIDTH.email) + row.feeMode + "0000" + padRight(row.memo, WIDTH.memo);
}

/** 整個上傳檔的內容（Big5）。payDate 是預定交易日，格式 YYYYMMDD */
export function bankBatchFile(payer: BankPayer, rows: BankBatchRow[], payDate: string): Buffer {
  const problem = payerProblem(payer);
  if (problem) throw new Error(problem);
  if (!/^\d{8}$/.test(payDate)) throw new Error("預定交易日期要 8 碼（例如 20261215）");
  if (rows.length === 0) throw new Error("沒有可以匯出的資料");
  const chunks = rows.map(row => {
    const bytes = encodeBig5(bankBatchLine(payer, row, payDate) + "\r\n");
    if (bytes.length !== BANK_LINE_BYTES + 2) throw new Error(`「${row.name}」這一筆的長度不對，沒有產生檔案`);
    return bytes;
  });
  return Buffer.concat(chunks);
}

/**
 * 員工薪資匯款帳戶的欄位整理：只處理這次有帶的欄位，格式不對回傳要給人看的原因。
 * 留空就是清掉；不會替人補資料。
 */
export function employeeBankFields(body: any): { bankName?: string | null; bankCode?: string | null; bankAccountNumber?: string | null; bankAccountName?: string | null } | string {
  const out: { bankName?: string | null; bankCode?: string | null; bankAccountNumber?: string | null; bankAccountName?: string | null } = {};
  const text = (value: unknown, max: number) => toHalfWidth(String(value ?? "")).slice(0, max) || null;
  if (body?.bankName !== undefined) out.bankName = text(body.bankName, 100);
  if (body?.bankAccountName !== undefined) {
    const name = text(body.bankAccountName, 60);
    if (name && unsupportedChars(name).length > 0) return `戶名有網銀不接受的字：${unsupportedChars(name).join("、")}`;
    out.bankAccountName = name;
  }
  if (body?.bankCode !== undefined) {
    const code = digitsOnly(body.bankCode) || null;
    if (code && !/^\d{7}$/.test(code)) return "銀行通匯代碼要 7 碼數字（銀行 3 碼＋分行 4 碼）";
    out.bankCode = code;
  }
  if (body?.bankAccountNumber !== undefined) {
    const account = digitsOnly(body.bankAccountNumber) || null;
    if (account && !/^\d{5,16}$/.test(account)) return "銀行帳號只能是數字（可以含空白或連字號），長度 5 到 16 碼";
    out.bankAccountNumber = account;
  }
  return out;
}
