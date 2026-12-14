/**
 * ICTA PRO 的講師清單 ↔ ERP 的老師清單（老闆 2026-12-02：要同步，以名字為主）。
 * 這裡只做比對（不碰資料庫、不連線），方便測試。
 *
 * - 用姓名比對（去掉空白再比）。ICTA 有、ERP 沒有的 → 在 ERP 建一筆。
 * - 兩邊都有的 → 只把 ERP「空著」的專長、偏好地區、教學經歷補上，已經填的不蓋掉。
 * - 同名的有兩位以上（不管哪一邊）→ 分不出是誰，不動，列出來請人處理。
 * - ERP 有、ICTA 沒有的 → 只列出來。講師要自己到 ICTA PRO 註冊，ERP 不能代建帳號。
 * - 銀行帳戶（老闆 2026-12-02：連同銀行帳戶一起同步過來）：從 ICTA 的 ERP 專用入口讀，一樣只補 ERP 空著的；
 *   ERP 已經填了、但帳號跟 ICTA 不一樣的，不蓋掉，只列出姓名請人核對。
 * - ERP 不會把任何老師資料送出去。
 */
/** ICTA 那邊的收款帳戶（欄位名稱照 ICTA 的） */
export interface RemoteBank { bankName?: unknown; branchCode?: unknown; accountName?: unknown; accountNumber?: unknown }
export interface RemoteTeacher { id: number; name: string; regions?: unknown; teachingTypes?: unknown; specializations?: unknown; experienceYears?: unknown; bank?: RemoteBank | null }
export interface BankFields { bankName: string; bankBranch: string; bankAccountName: string; bankAccountNumber: string }
export interface ExistingTeacher extends Partial<{ [K in keyof BankFields]: string | null }> { id: number; teacherId: string; name: string; skills: string | null; preferredArea: string | null; teachingExperience: string | null; status: string }
export interface TeacherFields extends BankFields { teacherId: string; name: string; skills: string; preferredArea: string; teachingExperience: string }
export interface TeacherPlan {
  create: TeacherFields[];
  fill: Array<{ id: number; name: string; set: Partial<Omit<TeacherFields, "teacherId" | "name">>; filled: string[] }>;
  /** ERP 已經填了銀行帳號、但跟 ICTA 的不一樣：不蓋掉，只列姓名 */
  bankDiffers: string[];
  matched: number;
  ambiguous: string[];
  onlyInErp: Array<{ id: number; teacherId: string; name: string }>;
}

export const teacherNameKey = (name: unknown) => String(name ?? "").replace(/\s+/g, "").toLowerCase();
const words = (value: unknown) => (Array.isArray(value) ? value : []).map((v) => String(v ?? "").trim()).filter(Boolean);
const joined = (parts: string[], max: number) => [...new Set(parts)].join("、").slice(0, max);
const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);

export function teacherFields(remote: RemoteTeacher): TeacherFields {
  const years = Number(remote.experienceYears);
  return {
    teacherId: `ICTA-${remote.id}`, name: String(remote.name ?? "").trim().slice(0, 100),
    skills: joined([...words(remote.specializations), ...words(remote.teachingTypes)], 500),
    preferredArea: joined(words(remote.regions), 300),
    teachingExperience: Number.isFinite(years) && years > 0 ? `${years} 年` : "",
    bankName: text(remote.bank?.bankName, 100), bankBranch: text(remote.bank?.branchCode, 50),
    bankAccountName: text(remote.bank?.accountName, 100), bankAccountNumber: text(remote.bank?.accountNumber, 50),
  };
}

const BANK_LABELS: Array<[keyof BankFields, string]> = [["bankName", "銀行"], ["bankBranch", "分行"], ["bankAccountName", "戶頭名稱"], ["bankAccountNumber", "銀行帳號"]];
/** 帳號比對不看空白與橫線 */
const accountKey = (value: unknown) => String(value ?? "").replace(/[\s-]/g, "");

export function planTeacherSync(remote: RemoteTeacher[], existing: ExistingTeacher[]): TeacherPlan {
  const plan: TeacherPlan = { create: [], fill: [], matched: 0, ambiguous: [], onlyInErp: [], bankDiffers: [] };
  const remoteByName = new Map<string, RemoteTeacher[]>(), localByName = new Map<string, ExistingTeacher[]>();
  for (const r of remote) {
    const key = teacherNameKey(r.name);
    if (!key || key === "未知") continue;
    remoteByName.set(key, [...(remoteByName.get(key) ?? []), r]);
  }
  for (const l of existing) {
    const key = teacherNameKey(l.name);
    if (key) localByName.set(key, [...(localByName.get(key) ?? []), l]);
  }
  const usedIds = new Set(existing.map((l) => l.teacherId));
  for (const [key, remotes] of remoteByName) {
    const locals = localByName.get(key) ?? [];
    const name = String(remotes[0].name).trim();
    if (remotes.length > 1) { plan.ambiguous.push(`「${name}」在 ICTA PRO 有 ${remotes.length} 位同名，分不出是誰，沒有動`); continue; }
    if (locals.length > 1) { plan.ambiguous.push(`「${name}」在 ERP 有 ${locals.length} 位同名，分不出是誰，沒有動`); continue; }
    const fields = teacherFields(remotes[0]);
    if (locals.length === 0) {
      if (usedIds.has(fields.teacherId)) { plan.ambiguous.push(`「${name}」要用的編號 ${fields.teacherId} 在 ERP 已經是別人，沒有建立`); continue; }
      plan.create.push(fields);
      continue;
    }
    plan.matched += 1;
    const local = locals[0], set: TeacherPlan["fill"][number]["set"] = {}, filled: string[] = [];
    if (!String(local.skills ?? "").trim() && fields.skills) { set.skills = fields.skills; filled.push("專長"); }
    if (!String(local.preferredArea ?? "").trim() && fields.preferredArea) { set.preferredArea = fields.preferredArea; filled.push("偏好地區"); }
    if (!String(local.teachingExperience ?? "").trim() && fields.teachingExperience) { set.teachingExperience = fields.teachingExperience; filled.push("教學經歷"); }
    // 銀行帳戶：ERP 帳號空著才整組補（四個欄位各補各的空格）；ERP 已經有帳號就不動，帳號不一樣的列出來
    const localAccount = accountKey(local.bankAccountNumber);
    if (localAccount && fields.bankAccountNumber && localAccount !== accountKey(fields.bankAccountNumber)) plan.bankDiffers.push(local.name);
    if (!localAccount) {
      for (const [key, label] of BANK_LABELS) {
        if (!String(local[key] ?? "").trim() && fields[key]) { set[key] = fields[key]; filled.push(label); }
      }
    }
    if (filled.length > 0) plan.fill.push({ id: local.id, name: local.name, set, filled });
  }
  for (const [key, locals] of localByName) {
    if (remoteByName.has(key)) continue;
    for (const l of locals) if (l.status !== "Inactive") plan.onlyInErp.push({ id: l.id, teacherId: l.teacherId, name: l.name });
  }
  return plan;
}
