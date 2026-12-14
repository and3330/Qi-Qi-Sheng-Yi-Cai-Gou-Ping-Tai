/**
 * 供應商的匯款資料：匯款銀行、銀行代碼、匯款帳號（老闆 2026-12-09）。
 * 只整理這次請求有帶的欄位；格式不對回傳要給人看的原因。
 */
export interface SupplierBankFields { bankName?: string | null; bankCode?: string | null; bankAccountNumber?: string | null }

const clean = (value: unknown, max: number): string | null => {
  if (value === null) return null;
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : null;
};

export function supplierBankFields(body: any): SupplierBankFields | string {
  const out: SupplierBankFields = {};
  if (body?.bankName !== undefined) out.bankName = clean(body.bankName, 100);
  if (body?.bankCode !== undefined) {
    // 允許「013」「013-0017」「0130017」這幾種寫法，存成純數字
    const code = clean(body.bankCode, 20)?.replace(/[\s-]/g, "") ?? null;
    if (code && !/^(\d{3}|\d{7})$/.test(code)) return "銀行代碼應該是 3 碼數字（例如 013），或加上分行代碼共 7 碼";
    out.bankCode = code;
  }
  if (body?.bankAccountNumber !== undefined) {
    const account = clean(body.bankAccountNumber, 40)?.replace(/[\s-]/g, "") ?? null;
    if (account && !/^\d{5,20}$/.test(account)) return "匯款帳號只能是數字（可以含空白或連字號），長度 5 到 20 碼";
    out.bankAccountNumber = account;
  }
  return out;
}
