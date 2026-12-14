/** 銀行明細和單據金額的比對（不碰資料庫，方便測試） */
/** 轉出時銀行可能另外扣手續費，帳上連手續費一起記在同一張單 */
const TRANSFER_FEES = [10, 15, 30];
export const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
export const round2 = (value: number) => Math.round(value * 100) / 100;

/** 分錄在某個科目的淨額（借 − 貸） */
export function journalNetOnAccount(lines: unknown, accountId: number): number {
  if (!Array.isArray(lines)) return 0;
  return round2(lines.filter((l: any) => Number(l?.accountId) === accountId).reduce((sum: number, l: any) => sum + num(l.debit) - num(l.credit), 0));
}

/** 單據在銀行科目進出的金額，跟銀行明細是不是同一筆（存入要一樣；轉出可以多一筆手續費） */
export function bankAmountMatches(bankSigned: number, bookNet: number): boolean {
  return [0, ...(bankSigned < 0 ? TRANSFER_FEES.map((fee) => -fee) : [])].some((fee) => Math.abs(bookNet - (bankSigned + fee)) < 0.005);
}

/**
 * 多筆銀行明細開成同一張單：全部同方向，合計要等於單據在銀行科目進出的金額；
 * 轉出時每一筆最多容許 30 元手續費一起記在單上。
 */
export function bankAmountsMatch(bankSigned: number[], bookNet: number): boolean {
  if (bankSigned.length === 0) return false;
  if (bankSigned.length === 1) return bankAmountMatches(bankSigned[0], bookNet);
  const deposits = bankSigned.every((v) => v > 0), withdrawals = bankSigned.every((v) => v < 0);
  if (!deposits && !withdrawals) return false;
  const total = round2(bankSigned.reduce((sum, v) => sum + v, 0));
  if (deposits) return Math.abs(bookNet - total) < 0.005;
  const extra = round2(total - bookNet);
  return extra > -0.005 && extra <= Math.max(...TRANSFER_FEES) * bankSigned.length + 0.005;
}
