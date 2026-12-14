/**
 * 銷貨單表單上即時顯示的未稅、營業稅、含稅總額。
 * 算法跟伺服器的 lib/sales-order-tax.ts 一樣（存檔時以伺服器算的為準）：
 * 稅內＝單價已含稅；稅外＝單價未稅、另加 5%；免稅與零稅率不算稅。
 */
export const ORDER_TAX_RATE = 5;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function isTaxableOrder(transactionType: unknown): boolean {
  return transactionType !== "免稅" && transactionType !== "零稅率";
}

export function orderTaxSummary(lines: Array<{ quantity: number; rate: number }>, opts: { taxable: boolean; taxIncluded: boolean }): { net: number; tax: number; total: number } {
  const base = round2(lines.reduce((sum, line) => sum + round2((Number(line.quantity) || 0) * (Number(line.rate) || 0)), 0));
  if (!opts.taxable) return { net: base, tax: 0, total: base };
  const factor = ORDER_TAX_RATE / 100;
  if (opts.taxIncluded) {
    const net = Math.round(base / (1 + factor));
    return { net, tax: round2(base - net), total: base };
  }
  const tax = Math.round(base * factor);
  return { net: base, tax, total: round2(base + tax) };
}
