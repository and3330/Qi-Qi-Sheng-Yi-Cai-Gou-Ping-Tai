/** 代課紀錄和收付款單的連結（在開單、作廢的交易裡呼叫） */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { substituteRecordsTable } from "@workspace/erp-db";

type Slip = { id: number; voucherType: string; teacherId: number | null };
const sideOf = (voucherType: string) => (voucherType === "Receipt" ? "receipt" as const : voucherType === "Payment" ? "payment" as const : null);

/** 開單時勾了哪幾筆代課紀錄：收款單連「原老師轉入」，付款單連「轉給代課老師」 */
export async function linkSubstituteRecords(tx: any, rawIds: unknown, voucher: Slip): Promise<void> {
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return;
  const side = sideOf(voucher.voucherType);
  if (!side || !voucher.teacherId) throw new Error("要連到代課紀錄，這張單的對象必須是老師");
  const rows = await tx.select().from(substituteRecordsTable).where(inArray(substituteRecordsTable.id, ids)).for("update");
  if (rows.length !== ids.length) throw new Error("找不到代課紀錄，請重新整理後再試");
  for (const row of rows) {
    if (side === "receipt") {
      if (row.originalTeacherId !== voucher.teacherId) throw new Error("勾選的代課紀錄，原本的老師不是這張收款單的對象");
      if (row.receiptVoucherId) throw new Error("勾選的代課紀錄已經連到別張收款單了");
    } else {
      if (row.substituteTeacherId !== voucher.teacherId) throw new Error("勾選的代課紀錄，代課的老師不是這張付款單的對象");
      if (row.paymentVoucherId) throw new Error("勾選的代課紀錄已經連到別張付款單了");
    }
  }
  await tx.update(substituteRecordsTable).set(side === "receipt" ? { receiptVoucherId: voucher.id } : { paymentVoucherId: voucher.id }).where(inArray(substituteRecordsTable.id, ids));
}

/** 整批開單時：這位老師剛好只有一筆同金額、還沒連的代課紀錄，就自動連上 */
export async function autoLinkSubstituteRecord(tx: any, voucher: Slip, amount: number): Promise<boolean> {
  const side = sideOf(voucher.voucherType);
  if (!side || !voucher.teacherId) return false;
  const rows = await tx.select({ id: substituteRecordsTable.id }).from(substituteRecordsTable).where(and(
    side === "receipt" ? eq(substituteRecordsTable.originalTeacherId, voucher.teacherId) : eq(substituteRecordsTable.substituteTeacherId, voucher.teacherId),
    side === "receipt" ? isNull(substituteRecordsTable.receiptVoucherId) : isNull(substituteRecordsTable.paymentVoucherId),
    // 收進來的是整筆代課費；轉給代課老師的是扣掉公司留存後的金額
    side === "receipt" ? sql`${substituteRecordsTable.amount} = ${String(amount)}::numeric` : sql`${substituteRecordsTable.amount} - ${substituteRecordsTable.companyFee} = ${String(amount)}::numeric`,
  )).limit(2).for("update");
  if (rows.length !== 1) return false;
  await linkSubstituteRecords(tx, [rows[0].id], voucher);
  return true;
}

/** 收付款單作廢：連到它的代課紀錄退回上一步 */
export async function unlinkSubstituteVoucher(tx: any, voucherId: number): Promise<void> {
  await tx.update(substituteRecordsTable).set({ receiptVoucherId: null }).where(eq(substituteRecordsTable.receiptVoucherId, voucherId));
  await tx.update(substituteRecordsTable).set({ paymentVoucherId: null }).where(eq(substituteRecordsTable.paymentVoucherId, voucherId));
}
