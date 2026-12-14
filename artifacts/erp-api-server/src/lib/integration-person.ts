import { eq, sql } from "drizzle-orm";
import { teachersTable, employeesTable, suppliersTable, type IntegrationEvent, type IntegrationResult, type IntegrationSource } from "@workspace/erp-db";
import type { PersonData } from "./integration-format";

/**
 * 人員建檔：對方系統新增了人，ERP 的老師、供應商或員工清單跟著新增一筆。不入帳。
 *
 * - 已經有這個人（同編號，或同身分證字號／Email／電話）就不再新增，只把 ERP 這邊還空著的欄位補上，
 *   不會蓋掉 ERP 自己改過的資料。
 * - 員工清單會進薪資與勞健保計算，所以外部建進來的員工不帶薪資、投保設定，由人資在 ERP 補。
 */

/** 外部人員在 ERP 的編號：來源代號＋對方的人員編號，例如 SY-LIVE-S0012 */
export function externalPersonCode(sourceCode: string, number: string): string {
  return `${sourceCode.toUpperCase()}-${number}`.slice(0, 50);
}

/** 只回傳「ERP 還空著、這次有給」的欄位 */
export function blankFieldsToFill<T extends Record<string, unknown>>(current: T, incoming: Partial<Record<keyof T, string | undefined>>): Partial<T> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (!value) continue;
    const existing = current[key];
    if (existing === null || existing === undefined || String(existing).trim() === "") patch[key] = value;
  }
  return patch as Partial<T>;
}

/** 沒有 Email 的員工用的佔位信箱（員工清單規定 Email 必填且不能重複） */
export function placeholderEmail(code: string): string {
  return `${code.toLowerCase().replace(/[^a-z0-9-]/g, "-")}@placeholder.local`;
}

async function syncTeacher(tx: any, source: IntegrationSource, event: IntegrationEvent, data: PersonData): Promise<IntegrationResult> {
  const code = externalPersonCode(source.code, data.number || event.externalId);
  const fields = {
    email: data.email, phone: data.phone, idNumber: data.idNumber, dateOfBirth: data.birthDate,
    address: data.address, registeredAddress: data.registeredAddress, position: data.position, skills: data.skills, referrer: data.referrer,
    bankName: data.bankName, bankBranch: data.bankBranch, bankAccountName: data.bankAccountName, bankAccountNumber: data.bankAccountNumber,
  };
  let [existing] = await tx.select().from(teachersTable).where(eq(teachersTable.teacherId, code)).limit(1);
  for (const [column, value] of [[teachersTable.idNumber, data.idNumber], [teachersTable.email, data.email], [teachersTable.phone, data.phone]] as const) {
    if (existing || !value) continue;
    [existing] = await tx.select().from(teachersTable).where(sql`lower(${column}) = ${String(value).toLowerCase()}`).orderBy(teachersTable.id).limit(1);
  }
  if (existing) {
    const patch = blankFieldsToFill(existing, fields);
    if (Object.keys(patch).length > 0) await tx.update(teachersTable).set(patch).where(eq(teachersTable.id, existing.id));
    return { teacherId: existing.id, summary: `老師清單已經有「${existing.name}」（${existing.teacherId}），沒有重複新增${Object.keys(patch).length > 0 ? "，補上了空白欄位" : ""}` };
  }
  const [created] = await tx.insert(teachersTable).values({
    teacherId: code, name: data.name, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value)),
    notes: [data.note, `由「${source.name}」自動建立`].filter(Boolean).join("\n").slice(0, 1000),
  }).returning();
  return { teacherId: created.id, summary: `已新增老師「${created.name}」（${code}）` };
}

async function syncEmployee(tx: any, source: IntegrationSource, event: IntegrationEvent, data: PersonData): Promise<IntegrationResult> {
  const code = externalPersonCode(source.code, data.number || event.externalId);
  let [existing] = await tx.select().from(employeesTable).where(eq(employeesTable.employeeId, code)).limit(1);
  if (!existing && data.email) [existing] = await tx.select().from(employeesTable).where(sql`lower(${employeesTable.email}) = ${data.email}`).limit(1);
  if (existing) {
    const patch = blankFieldsToFill(existing, { phone: data.phone, birthDate: data.birthDate, designation: data.position });
    if (Object.keys(patch).length > 0) await tx.update(employeesTable).set(patch).where(eq(employeesTable.id, existing.id));
    return { employeeId: existing.id, summary: `員工清單已經有「${existing.firstName}${existing.lastName}」（${existing.employeeId}），沒有重複新增${Object.keys(patch).length > 0 ? "，補上了空白欄位" : ""}` };
  }
  // 這套系統的中文姓名整個放在 firstName，lastName 留空（跟「從老師匯入員工」一致）
  const [created] = await tx.insert(employeesTable).values({
    employeeId: code, firstName: data.name, lastName: "",
    email: data.email || placeholderEmail(code), phone: data.phone ?? null, designation: data.position ?? null,
    birthDate: data.birthDate ?? null, departmentId: source.defaultDepartmentId ?? null,
    dateOfJoining: data.joinDate || event.occurredAt,
  }).returning();
  const reminders = [data.email ? "" : "對方沒有填 Email，先放了佔位信箱", "薪資與投保設定請人資補上"].filter(Boolean).join("；");
  return { employeeId: created.id, summary: `已新增員工「${data.name}」（${code}）。${reminders}` };
}

/**
 * 銀行通匯代碼：對方有給就用（只留數字）；沒給時，銀行名稱開頭寫了 3 碼銀行代號（例如「004臺灣銀行」）就先帶那 3 碼。
 * 網銀付款檔要 7 碼（銀行 3 碼＋分行 4 碼），只有 3 碼時匯出會提醒補分行。
 */
export function bankCodeOf(data: { bankCode?: string; bankName?: string }): string | undefined {
  const given = (data.bankCode ?? "").replace(/\D/g, "");
  if (given.length === 3 || given.length === 7) return given;
  return /^\s*(\d{3})(?!\d)/.exec(data.bankName ?? "")?.[1];
}

/** 供應商清單要的欄位：個人的身分證字號放在統一編號那一格；匯款的銀行、通匯代碼、帳號對方有給就帶進來（老闆 2026-12-11） */
export function supplierFieldsOf(data: Pick<PersonData, "email" | "phone" | "idNumber" | "address" | "registeredAddress" | "bankName" | "bankBranch" | "bankCode" | "bankAccountNumber">) {
  const account = (data.bankAccountNumber ?? "").replace(/[\s-]/g, "");
  return {
    email: data.email, mobile: data.phone, taxId: data.idNumber, address: data.address || data.registeredAddress,
    bankName: [data.bankName, data.bankBranch].filter(Boolean).join(" ") || undefined,
    bankCode: bankCodeOf(data),
    bankAccountNumber: /^\d{6,20}$/.test(account) ? account : undefined,
  };
}

/** 找已經有的供應商：先認編號，再依統編／身分證、Email、手機 */
export async function findSupplier(tx: any, code: string | null, keys: { idNumber?: string; email?: string; phone?: string }) {
  if (code) {
    const [byCode] = await tx.select().from(suppliersTable).where(eq(suppliersTable.supplierCode, code)).limit(1);
    if (byCode) return byCode;
  }
  for (const [column, value] of [[suppliersTable.taxId, keys.idNumber], [suppliersTable.email, keys.email], [suppliersTable.mobile, keys.phone], [suppliersTable.phone, keys.phone]] as const) {
    if (!value) continue;
    const [found] = await tx.select().from(suppliersTable).where(sql`lower(${column}) = ${String(value).toLowerCase()}`).orderBy(suppliersTable.id).limit(1);
    if (found) return found;
  }
  return null;
}

async function syncSupplier(tx: any, source: IntegrationSource, event: IntegrationEvent, data: PersonData): Promise<IntegrationResult> {
  const code = externalPersonCode(source.code, data.number || event.externalId);
  const fields = supplierFieldsOf(data);
  const existing = await findSupplier(tx, code, data);
  if (existing) {
    const patch = blankFieldsToFill(existing, fields);
    if (Object.keys(patch).length > 0) await tx.update(suppliersTable).set(patch).where(eq(suppliersTable.id, existing.id));
    return { supplierId: existing.id, summary: `供應商清單已經有「${existing.name}」（${existing.supplierCode || "沒有編號"}），沒有重複新增${Object.keys(patch).length > 0 ? "，補上了空白欄位" : ""}` };
  }
  const [created] = await tx.insert(suppliersTable).values({
    supplierCode: code, name: data.name, contactPerson: data.name, category: data.position || "個人",
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value)),
  }).returning();
  return { supplierId: created.id, summary: `已新增供應商「${created.name}」（${code}）。${created.bankAccountNumber ? (/^\d{7}$/.test(created.bankCode ?? "") ? "匯款帳號已帶入" : "匯款帳號已帶入，銀行通匯代碼請補成 7 碼") : "匯款帳號請財務補上"}` };
}

export async function processPerson(tx: any, source: IntegrationSource, event: IntegrationEvent, data: PersonData): Promise<IntegrationResult> {
  if (data.role === "supplier") return syncSupplier(tx, source, event, data);
  return data.role === "employee" ? syncEmployee(tx, source, event, data) : syncTeacher(tx, source, event, data);
}
