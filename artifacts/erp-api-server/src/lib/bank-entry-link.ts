/**
 * 從銀行明細開的收付款單，存檔後直接把那筆明細對到這張單（老闆 2026-12-07）。
 * 在開單的同一個交易裡呼叫：對不起來就整張單不存，免得單開了、明細卻沒對上。
 */
import { eq, inArray } from "drizzle-orm";
import { bankStatementsTable, bankReconciliationEntriesTable, journalEntriesTable } from "@workspace/erp-db";

import { bankAmountsMatch, journalNetOnAccount, num, round2 } from "./bank-entry-amount";

export async function linkVoucherToBankEntries(tx: any, bankEntryIds: number[], voucher: { id: number; journalEntryId: number | null }): Promise<void> {
  const ids = [...new Set(bankEntryIds)];
  if (ids.length === 0 || ids.length > 200) throw new Error("一次最多把 200 筆銀行明細開成一張單");
  const entries = await tx.select().from(bankReconciliationEntriesTable).where(inArray(bankReconciliationEntriesTable.id, ids)).for("update");
  if (entries.length !== ids.length) throw new Error("找不到銀行明細，請回銀行對帳頁重新開單");
  if (entries.some((e: any) => e.matchStatus !== "Unmatched")) throw new Error("有銀行明細已經對過帳了，請回銀行對帳頁重新整理");
  if (new Set(entries.map((e: any) => e.statementId)).size > 1) throw new Error("不同對帳單的明細不能開成同一張單");
  const [statement] = await tx.select({ accountId: bankStatementsTable.accountId }).from(bankStatementsTable).where(eq(bankStatementsTable.id, entries[0].statementId));
  if (!statement?.accountId) throw new Error("這張對帳單還沒設定是哪一個銀行科目，請先在銀行對帳頁設定");
  if (!voucher.journalEntryId) throw new Error("這張單沒有產生分錄，無法對到銀行明細");
  const [journal] = await tx.select({ lines: journalEntriesTable.lines }).from(journalEntriesTable).where(eq(journalEntriesTable.id, voucher.journalEntryId));
  const signed = entries.map((e: any) => round2(num(e.credit) - num(e.debit)));
  const bankTotal = round2(signed.reduce((sum: number, v: number) => sum + v, 0));
  const bookNet = journalNetOnAccount(journal?.lines, statement.accountId);
  if (!bankAmountsMatch(signed, bookNet)) {
    throw new Error(`這張單在銀行帳戶${bookNet >= 0 ? "收進" : "付出"} ${Math.abs(bookNet)}，和銀行明細${ids.length > 1 ? `（${ids.length} 筆合計）` : ""}的${bankTotal >= 0 ? "存入" : "轉出"} ${Math.abs(bankTotal)} 不一樣。請確認收付款帳戶是這張對帳單的銀行、金額合計相同`);
  }
  await tx.update(bankReconciliationEntriesTable)
    .set({ matchedVoucherId: voucher.id, matchedJournalEntryId: voucher.journalEntryId, matchStatus: "Matched" })
    .where(inArray(bankReconciliationEntriesTable.id, ids));
}
