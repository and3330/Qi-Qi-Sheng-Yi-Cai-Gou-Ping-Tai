/**
 * 服務費修改的內容整理（純計算，不碰資料庫）。
 * 備註、銷貨單、時數、單價不影響帳，可以直接改；
 * 金額、日期、專案、部門、所得類別、代扣會動到帳，要走異動申請。
 */
export interface FeeEdit {
  description: string | null; salesOrderId: number | null; projectId: number; departmentId: number | null;
  serviceDate: string; hours: number | null; rate: number | null; amount: number;
  incomeType: string; withholdingTax: number; nhiSupplement: number;
}
export type FeeCurrent = FeeEdit;

const has = (raw: any, key: string) => raw != null && Object.prototype.hasOwnProperty.call(raw, key);
const idOrNull = (v: unknown): number | null => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const numOrNull = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** 沒送的欄位維持原值；送了空字串的選填欄位清空 */
export function feeEditOf(raw: any, current: FeeCurrent): FeeEdit {
  const pick = <T,>(key: string, parse: (v: unknown) => T, fallback: T): T => (has(raw, key) ? parse(raw[key]) : fallback);
  return {
    description: pick("description", v => (typeof v === "string" ? v.trim().slice(0, 500) || null : null), current.description ?? null),
    salesOrderId: pick("salesOrderId", idOrNull, current.salesOrderId ?? null),
    projectId: pick("projectId", v => idOrNull(v) ?? current.projectId, current.projectId),
    departmentId: pick("departmentId", idOrNull, current.departmentId ?? null),
    serviceDate: pick("serviceDate", v => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : current.serviceDate), current.serviceDate),
    hours: pick("hours", numOrNull, current.hours ?? null),
    rate: pick("rate", numOrNull, current.rate ?? null),
    amount: pick("amount", v => { const n = numOrNull(v); return n == null ? current.amount : round2(n); }, current.amount),
    incomeType: pick("incomeType", v => String(v || current.incomeType), current.incomeType),
    withholdingTax: pick("withholdingTax", v => { const n = numOrNull(v); return n == null ? current.withholdingTax : Math.round(n); }, current.withholdingTax),
    nhiSupplement: pick("nhiSupplement", v => { const n = numOrNull(v); return n == null ? current.nhiSupplement : Math.round(n); }, current.nhiSupplement),
  };
}

const BOOK_FIELDS = ["projectId", "departmentId", "serviceDate", "amount", "incomeType", "withholdingTax", "nhiSupplement"] as const;
export function accountingFieldsChanged(current: FeeCurrent, next: FeeEdit): boolean {
  return BOOK_FIELDS.some(key => (current[key] ?? null) !== (next[key] ?? null));
}
