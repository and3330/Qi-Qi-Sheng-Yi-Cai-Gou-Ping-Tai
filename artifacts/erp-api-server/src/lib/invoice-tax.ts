/**
 * 發票的未稅額與稅額（新台幣）。稅額一律是整數元，跟統一發票上印的一樣：
 * 含稅：未稅＝四捨五入(含稅 ÷ 1.05)、稅額＝含稅 − 未稅；未稅：稅額＝四捨五入(未稅 × 稅率)。
 * 以前存到小數兩位（1,000 元存成 952.38／47.62），加總後會和發票、申報數字差幾元。
 */
export function taxFields(total: number, exchangeRate: number, taxType: string, taxRate: number, taxIncluded: boolean) {
  const totalTwdInput = total * exchangeRate;
  if (taxType !== "taxable") {
    return { totalAmount: total, netAmount: Math.round(totalTwdInput * 100) / 100, taxAmount: 0 };
  }
  if (taxIncluded) {
    const totalTwd = Math.round(totalTwdInput * 100) / 100;
    const netAmount = Math.round(totalTwd / (1 + taxRate / 100));
    return { totalAmount: total, netAmount, taxAmount: Math.round((totalTwd - netAmount) * 100) / 100 };
  }
  const netAmount = Math.round(totalTwdInput * 100) / 100;
  const taxAmount = Math.round(netAmount * taxRate / 100);
  return { totalAmount: (netAmount + taxAmount) / exchangeRate, netAmount, taxAmount };
}
