import { and, asc, eq, inArray } from "drizzle-orm";
import { serviceFeePaymentsTable, type ServiceFee, type ServiceFeePayment } from "@workspace/erp-db";
import { planInstallments } from "./service-fee-installments";
import { todayTaipei } from "./inventory-journal";

/** 服務費分次匯款的資料庫操作：建立排程、讀出排程 */

/** 替一筆服務費排好匯款（已經排過就不重排）。第一筆的預定日＝服務日與今天比較晚的那一天 */
export async function ensureInstallments(tx: any, fee: ServiceFee): Promise<ServiceFeePayment[]> {
  const existing: ServiceFeePayment[] = await tx.select().from(serviceFeePaymentsTable).where(eq(serviceFeePaymentsTable.serviceFeeId, fee.id)).orderBy(asc(serviceFeePaymentsTable.seq));
  // 以前排成好幾筆、但一筆都還沒匯的：照現在的規則（一次付清）重排
  const untouched = existing.length > 1 && existing.every(p => p.status === "Planned");
  if (untouched) await tx.delete(serviceFeePaymentsTable).where(eq(serviceFeePaymentsTable.serviceFeeId, fee.id));
  else if (existing.length > 0) return existing;
  const today = todayTaipei();
  const plan = planInstallments({
    netAmount: Number(fee.netAmount), withholdingTax: Number(fee.withholdingTax), nhiSupplement: Number(fee.nhiSupplement),
    startDate: fee.serviceDate > today ? fee.serviceDate : today,
  });
  if (plan.length === 0) return [];
  return tx.insert(serviceFeePaymentsTable).values(plan.map(p => ({
    serviceFeeId: fee.id, seq: p.seq, dueDate: p.dueDate, amount: String(p.amount),
    withholdingTax: String(p.withholdingTax), nhiSupplement: String(p.nhiSupplement),
  }))).returning();
}

export interface InstallmentView { id: number; seq: number; dueDate: string; amount: number; status: string; paidDate: string | null }

/** 多筆服務費的匯款排程（清單畫面用） */
export async function installmentsByFee(database: any, feeIds: number[]): Promise<Map<number, InstallmentView[]>> {
  const out = new Map<number, InstallmentView[]>();
  if (feeIds.length === 0) return out;
  const rows: ServiceFeePayment[] = await database.select().from(serviceFeePaymentsTable)
    .where(and(inArray(serviceFeePaymentsTable.serviceFeeId, feeIds))).orderBy(asc(serviceFeePaymentsTable.serviceFeeId), asc(serviceFeePaymentsTable.seq));
  for (const r of rows) {
    const list = out.get(r.serviceFeeId) ?? [];
    list.push({ id: r.id, seq: r.seq, dueDate: r.dueDate, amount: Number(r.amount), status: r.status, paidDate: r.paidDate });
    out.set(r.serviceFeeId, list);
  }
  return out;
}
