/**
 * 付款單上「進項發票」的檢核（純函式）。
 * 進項稅額要能申報扣抵，一定要有憑證號碼；號碼亂填或稅額超過 5% 都會讓申報數字出錯。
 */

/** 整理使用者輸入的號碼：去掉空白和連字號、轉大寫 */
export function normalizeVendorInvoiceNumber(value: unknown): string {
  return String(value ?? "").replace(/[\s-]/g, "").toUpperCase().slice(0, 30);
}

/** 統一發票：兩個英文字母加八個數字 */
export function isUniformInvoiceNumber(value: string): boolean {
  return /^[A-Z]{2}\d{8}$/.test(value);
}

/**
 * 可以當進項憑證的號碼：統一發票（兩個英文字母＋八個數字），
 * 或其他載有稅額的憑證（例如海關代徵營業稅繳納證、水電費收據），至少十碼英數字。
 */
export function isAcceptableVendorInvoiceNumber(value: string): boolean {
  return isUniformInvoiceNumber(value) || /^[A-Z0-9]{10,20}$/.test(value);
}

/** 含稅金額最多能有多少進項稅額（5%，四捨五入到元，再給 1 元的尾差空間） */
export function maxInputTaxOfGross(gross: number): number {
  return Math.round((gross * 5) / 105) + 1;
}

/** 檢查一行的進項稅額與發票號碼，有問題回傳給使用者看的訊息 */
export function vendorInvoiceProblem(line: { amount: number; taxAmount: number; invoiceNumber: string }): string | null {
  if (line.taxAmount <= 0) return null;
  if (!line.invoiceNumber) return "有進項稅額就要填發票號碼，沒有憑證的稅額不能申報扣抵";
  if (!isAcceptableVendorInvoiceNumber(line.invoiceNumber)) return `發票號碼「${line.invoiceNumber}」格式不對：統一發票是兩個英文字母加八個數字（例如 AB12345678）`;
  if (line.taxAmount > maxInputTaxOfGross(line.amount)) return `進項稅額 ${line.taxAmount} 超過這筆金額的 5%（最多 ${maxInputTaxOfGross(line.amount) - 1} 元），請確認金額或稅額`;
  return null;
}
