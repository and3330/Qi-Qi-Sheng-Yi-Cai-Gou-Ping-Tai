/**
 * 服務費分次匯款的排程（純計算，不碰資料庫）。
 *
 * 老闆 2026-12-09：銀行單筆轉帳有上限，實付超過兩萬的服務費要拆成好幾筆匯，每隔五天匯一筆。
 * 拆的是「匯款」，不是「給付」：代扣稅款與補充保費照整筆服務費算，全部在第一筆匯款時扣，
 * 所以拆不拆，扣的稅、報的所得都一樣。
 */
// 老闆 2026-12-09 後來改成：官網把報酬分成表演費、獎金、服務費各一筆送來，每一筆都一次付清，不再自動拆。
// 拆筆的算法留著（planInstallments 傳 limit、threshold 就會拆），預設不拆。
export const TRANSFER_LIMIT = Number.POSITIVE_INFINITY;
export const SPLIT_THRESHOLD = Number.POSITIVE_INFINITY;
export const INTERVAL_DAYS = 5;

export interface PlannedInstallment { seq: number; dueDate: string; amount: number; withholdingTax: number; nhiSupplement: number }

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function planInstallments(input: {
  netAmount: number; withholdingTax: number; nhiSupplement: number; startDate: string;
  limit?: number; threshold?: number; intervalDays?: number;
}): PlannedInstallment[] {
  const limit = input.limit ?? TRANSFER_LIMIT, threshold = input.threshold ?? SPLIT_THRESHOLD, interval = input.intervalDays ?? INTERVAL_DAYS;
  const net = round2(input.netAmount);
  if (!(net > 0)) return [];
  const amounts: number[] = [];
  if (net <= threshold) amounts.push(net);
  else {
    let remaining = net;
    while (remaining > 0) {
      const part = round2(Math.min(limit, remaining));
      amounts.push(part);
      remaining = round2(remaining - part);
    }
  }
  return amounts.map((amount, index) => ({
    seq: index + 1,
    dueDate: addDays(input.startDate, index * interval),
    amount,
    withholdingTax: index === 0 ? round2(input.withholdingTax) : 0,
    nhiSupplement: index === 0 ? round2(input.nhiSupplement) : 0,
  }));
}

/** 這一筆匯款的傳票：沖掉的應付＝匯出去的錢＋這一筆一併認列的代扣 */
export function installmentJournalLines(
  fee: { feeNumber: string; payeeName: string },
  part: { seq: number; amount: number; withholdingTax: number; nhiSupplement: number },
  total: number,
  cash: { accountId?: number; accountNumber?: string; accountName: string },
): Array<{ accountId?: number; accountNumber?: string; accountName: string; debit: number; credit: number; description: string }> {
  const label = total > 1 ? `（第 ${part.seq}/${total} 筆）` : "";
  return [
    { accountName: "應付費用", debit: round2(part.amount + part.withholdingTax + part.nhiSupplement), credit: 0, description: `${fee.feeNumber} 沖銷應付${label}` },
    { ...cash, debit: 0, credit: part.amount, description: `${fee.feeNumber} 實付 ${fee.payeeName}${label}` },
    { accountName: "代扣稅款", debit: 0, credit: part.withholdingTax, description: `${fee.feeNumber} 代扣所得稅` },
    { accountName: "代扣補充保費", debit: 0, credit: part.nhiSupplement, description: `${fee.feeNumber} 代扣二代健保補充保費` },
  ];
}
