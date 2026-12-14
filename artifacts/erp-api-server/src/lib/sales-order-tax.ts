/**
 * 銷貨單的營業稅（老闆 2026-12-01：新開的單要像 Ecount 搬來的歷史單一樣有未稅與稅額，並且可選稅內／稅外）。
 *
 * 規則：
 * - 交易類型是「免稅」「零稅率」：不算稅，金額＝數量 × 單價。
 * - 其他（營業稅，或沒填）：
 *   - 稅內：輸入的單價已含稅。含稅小計＝數量 × 單價；整張單的稅額＝含稅總額 − 四捨五入(含稅總額 ÷ 1.05)。
 *   - 稅外：輸入的單價未稅。未稅小計＝數量 × 單價；整張單的稅額＝四捨五入(未稅總額 × 5%)，含稅＝未稅＋稅。
 * - 稅額先算整張單的（跟開發票同一個算法），再分到各行；尾差補在金額最大的那一行，所以各行相加一定等於整張單。
 *
 * 存進明細的欄位跟歷史單一樣：rate＝含稅單價、amount＝含稅小計、untaxedRate＝未稅單價、netAmount＝未稅小計、taxAmount＝稅額。
 * 訂單總額（totalAmount）一律是含稅金額，所以開發票、收款、應收都不受影響。
 */
export const ORDER_TAX_RATE = 5;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

/** 這種交易類型要不要算營業稅（沒填當作要） */
export function isTaxableOrder(transactionType: unknown): boolean {
  return transactionType !== "免稅" && transactionType !== "零稅率";
}

/** 銷貨單的交易類型對應到發票的稅別（沒填當作應稅） */
export function invoiceTaxTypeOf(transactionType: unknown): "taxable" | "zero_rated" | "exempt" {
  return transactionType === "免稅" ? "exempt" : transactionType === "零稅率" ? "zero_rated" : "taxable";
}

type EnteredLine = { quantity: number; rate: number };
export type TaxedLine<T> = Omit<T, "rate" | "amount" | "untaxedRate" | "netAmount" | "taxAmount"> & {
  rate: number; amount: number; untaxedRate?: number; netAmount?: number; taxAmount?: number;
};

/**
 * lines 的 rate 是「使用者輸入的單價」：稅內時是含稅價，稅外時是未稅價。
 * 回傳可以直接存進 sales_orders.items 的明細，以及含稅總額。
 */
export function applyOrderTax<T extends EnteredLine>(lines: T[], opts: { taxable: boolean; taxIncluded: boolean }): { items: TaxedLine<T>[]; total: number; net: number; tax: number } {
  const strip = (line: T) => {
    const { rate: _rate, amount: _amount, untaxedRate: _untaxedRate, netAmount: _netAmount, taxAmount: _taxAmount, ...rest } = line as T & Record<string, unknown>;
    return rest as Omit<T, "rate" | "amount" | "untaxedRate" | "netAmount" | "taxAmount">;
  };
  const entered = lines.map(line => ({ quantity: Number(line.quantity) || 0, rate: Number(line.rate) || 0 }));
  const base = entered.map(line => round2(line.quantity * line.rate));
  const baseTotal = round2(base.reduce((sum, value) => sum + value, 0));

  if (!opts.taxable) {
    return { items: lines.map((line, i) => ({ ...strip(line), rate: entered[i].rate, amount: base[i] })), total: baseTotal, net: baseTotal, tax: 0 };
  }

  const factor = ORDER_TAX_RATE / 100;
  // 整張單的稅額（跟發票同一個算法），再分到各行
  const totalTax = opts.taxIncluded ? round2(baseTotal - Math.round(baseTotal / (1 + factor))) : Math.round(baseTotal * factor);
  const taxes = base.map(value => opts.taxIncluded ? Math.round(value - value / (1 + factor)) : Math.round(value * factor));
  const diff = round2(totalTax - taxes.reduce((sum, value) => sum + value, 0));
  if (diff !== 0 && base.length > 0) {
    let biggest = 0;
    base.forEach((value, i) => { if (Math.abs(value) > Math.abs(base[biggest])) biggest = i; });
    taxes[biggest] = round2(taxes[biggest] + diff);
  }

  const items = lines.map((line, i) => {
    const quantity = entered[i].quantity;
    const netAmount = opts.taxIncluded ? round2(base[i] - taxes[i]) : base[i];
    const amount = opts.taxIncluded ? base[i] : round2(base[i] + taxes[i]);
    return {
      ...strip(line),
      rate: opts.taxIncluded ? entered[i].rate : (quantity !== 0 ? round4(amount / quantity) : entered[i].rate),
      amount,
      untaxedRate: opts.taxIncluded ? (quantity !== 0 ? round4(netAmount / quantity) : 0) : entered[i].rate,
      netAmount,
      taxAmount: taxes[i],
    };
  });
  const total = round2(items.reduce((sum, line) => sum + line.amount, 0));
  return { items, total, net: round2(total - totalTax), tax: totalTax };
}

/**
 * 從已存的明細還原「使用者當初輸入的單價」，重算時用：稅外的單存的 rate 是含稅價，輸入的其實是 untaxedRate。
 */
export function enteredLinesOf<T extends Record<string, unknown>>(items: unknown, taxIncluded: boolean): Array<T & EnteredLine> {
  return (Array.isArray(items) ? items : []).map((raw: any) => ({
    ...raw,
    quantity: Number(raw?.quantity) || 0,
    rate: !taxIncluded && Number.isFinite(Number(raw?.untaxedRate)) && raw?.untaxedRate != null ? Number(raw.untaxedRate) : Number(raw?.rate) || 0,
  }));
}
