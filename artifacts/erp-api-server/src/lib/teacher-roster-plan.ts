/**
 * 匯入老師清冊（老闆 2026-12-07：把公司以前的老師人員清冊整批匯進來）。
 * 這裡只做比對（不碰資料庫），方便測試。
 *
 * - 清冊每一列是一位老師。先看 ERP 有沒有同一位：人員編號相同 → 身分證字號相同 → 姓名相同
 *   （ERP 的名稱常是暱稱，像「葉柏廷老師」「鄭宜青Joann」，清冊的中文姓名三個字以上、整段出現在裡面也算）。
 * - 對得上的 → 只補 ERP 空著的欄位，已經填的不蓋掉。銀行帳戶：ERP 帳號空著才補；帳號不一樣的列出姓名請人核對。
 * - 對不上的 → 新增一位，編號用清冊的人員編號。
 * - 一位清冊老師對到兩位以上、或兩位清冊老師對到同一位 → 分不出是誰，不動，列出來。
 */
export const ROSTER_FIELDS = [
  "position", "phone", "email", "skills", "address", "registeredAddress", "idNumber", "dateOfBirth",
  "bankName", "bankBranch", "bankAccountName", "bankAccountNumber",
  "otherPositions", "referrer", "teachingExperience", "preferredArea", "notes",
] as const;
export type RosterField = typeof ROSTER_FIELDS[number];
export type RosterRow = { teacherId: string; name: string } & Partial<Record<RosterField, string>>;
export type ExistingRosterTeacher = { id: number; teacherId: string; name: string } & Partial<Record<RosterField, string | null>>;

const LABELS: Record<RosterField, string> = {
  position: "職位", phone: "電話", email: "信箱", skills: "專長", address: "通訊住址", registeredAddress: "戶籍地址", idNumber: "身分證字號", dateOfBirth: "生日",
  bankName: "銀行", bankBranch: "分行", bankAccountName: "戶頭名稱", bankAccountNumber: "銀行帳號",
  otherPositions: "其他職位", referrer: "推薦人", teachingExperience: "教學經歷", preferredArea: "期望區域", notes: "備註",
};
const LIMITS: Partial<Record<RosterField, number>> = { skills: 500, notes: 1000, teachingExperience: 2000, address: 300, registeredAddress: 300, preferredArea: 300 };
const BANK_FIELDS: RosterField[] = ["bankName", "bankBranch", "bankAccountName", "bankAccountNumber"];

export interface RosterPlan {
  create: RosterRow[];
  fill: Array<{ id: number; name: string; set: Partial<Record<RosterField, string>>; filled: string[] }>;
  matched: number;
  /** ERP 已經有銀行帳號、跟清冊不一樣：不蓋掉，只列姓名 */
  bankDiffers: string[];
  /** 清冊的銀行帳號欄不是帳號（例如填了文字）：這位的帳號沒有匯入 */
  badAccount: string[];
  ambiguous: string[];
  /** 沒有人員編號或姓名、或編號重複而略過的列數 */
  skippedRows: number;
}

const clean = (value: unknown, max = 200) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const nameKey = (value: unknown) => String(value ?? "").replace(/\s+/g, "").toLowerCase();
const cjkKey = (value: unknown) => String(value ?? "").replace(/[^一-鿿]/g, "");
const idKey = (value: unknown) => String(value ?? "").replace(/\s+/g, "").toUpperCase();
const accountKey = (value: unknown) => String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
/** 銀行帳號只收數字、橫線、空白；其他的（寫了「同上」之類）不匯入 */
const validAccount = (value: string) => /^[\d\- ]{6,30}$/.test(value);

/** 把清冊一列整理乾淨：去頭尾空白、限長度；沒有編號或姓名回 null */
export function normalizeRosterRow(raw: Record<string, unknown>): RosterRow | null {
  const teacherId = clean(raw.teacherId, 50), name = clean(raw.name, 100);
  if (!teacherId || !name) return null;
  const row: RosterRow = { teacherId, name };
  for (const field of ROSTER_FIELDS) {
    const value = clean(raw[field], LIMITS[field] ?? 200);
    if (value) row[field] = value;
  }
  return row;
}

export function planTeacherRoster(rawRows: Array<Record<string, unknown>>, existing: ExistingRosterTeacher[]): RosterPlan {
  const plan: RosterPlan = { create: [], fill: [], matched: 0, bankDiffers: [], badAccount: [], ambiguous: [], skippedRows: 0 };
  const rows: RosterRow[] = [];
  const seenIds = new Set<string>();
  for (const raw of rawRows) {
    const row = normalizeRosterRow(raw);
    if (!row || seenIds.has(row.teacherId)) { plan.skippedRows += 1; continue; }
    seenIds.add(row.teacherId);
    if (row.bankAccountNumber && !validAccount(row.bankAccountNumber)) { plan.badAccount.push(row.name); delete row.bankAccountNumber; }
    rows.push(row);
  }

  const byTeacherId = new Map(existing.map((t) => [t.teacherId, t]));
  const byIdNumber = new Map<string, ExistingRosterTeacher[]>();
  for (const t of existing) {
    const key = idKey(t.idNumber);
    if (key) byIdNumber.set(key, [...(byIdNumber.get(key) ?? []), t]);
  }
  const findByName = (row: RosterRow) => {
    const key = nameKey(row.name), cjk = cjkKey(row.name);
    const exact = existing.filter((t) => nameKey(t.name) === key);
    if (exact.length > 0) return exact;
    if (cjk.length < 3) return [];
    return existing.filter((t) => cjkKey(t.name) === cjk || nameKey(t.name).includes(cjk));
  };

  // 第一輪：每一列找對應的老師
  const pairs: Array<{ row: RosterRow; target: ExistingRosterTeacher | null }> = [];
  for (const row of rows) {
    const sameId = byTeacherId.get(row.teacherId);
    if (sameId) { pairs.push({ row, target: sameId }); continue; }
    const sameIdNumber = row.idNumber ? byIdNumber.get(idKey(row.idNumber)) ?? [] : [];
    const found = sameIdNumber.length > 0 ? sameIdNumber : findByName(row);
    if (found.length > 1) { plan.ambiguous.push(`「${row.name}」在 ERP 對到 ${found.length} 位（${found.map((t) => t.name).join("、").slice(0, 80)}），分不出是誰，沒有動`); continue; }
    pairs.push({ row, target: found[0] ?? null });
  }
  // 兩位清冊老師對到同一位 ERP 老師：都不動
  const hits = new Map<number, number>();
  for (const p of pairs) if (p.target) hits.set(p.target.id, (hits.get(p.target.id) ?? 0) + 1);

  for (const { row, target } of pairs) {
    if (!target) { plan.create.push(row); continue; }
    if ((hits.get(target.id) ?? 0) > 1) { plan.ambiguous.push(`清冊的「${row.name}」和另一位都對到 ERP 的「${target.name}」，分不出是誰，沒有動`); continue; }
    plan.matched += 1;
    const set: Partial<Record<RosterField, string>> = {}, filled: string[] = [];
    const localAccount = accountKey(target.bankAccountNumber);
    if (localAccount && row.bankAccountNumber && localAccount !== accountKey(row.bankAccountNumber)) plan.bankDiffers.push(target.name);
    for (const field of ROSTER_FIELDS) {
      if (BANK_FIELDS.includes(field) && localAccount) continue;
      const value = row[field];
      if (value && !String(target[field] ?? "").trim()) { set[field] = value; filled.push(LABELS[field]); }
    }
    if (filled.length > 0) plan.fill.push({ id: target.id, name: target.name, set, filled });
  }
  return plan;
}
