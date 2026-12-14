/**
 * 已經開立發票的銷貨單不能再更動（老闆 2026-12-07）。
 * 發票開出去之後，銷貨單的內容（品項、金額、客戶、專案、備註、課程資訊…全部）都鎖住，
 * 也不能退回草稿、取消或刪除；要改，先把發票作廢。
 * 往前走的狀態（成立、待出貨、完成）不算更動，照常可以推進；出貨、收款也不受影響。
 */
const BLOCKED_STATUSES = new Set(["Draft", "Cancelled"]);

/** 這次修改會不會動到已開發票的銷貨單 */
export function invoicedOrderBlocks(touchedFields: string[], nextStatus: unknown, currentStatus: string): boolean {
  if (touchedFields.length > 0) return true;
  return typeof nextStatus === "string" && nextStatus !== currentStatus && BLOCKED_STATUSES.has(nextStatus);
}

export function invoiceLockMessage(invoiceNumbers: string[]): string {
  const shown = invoiceNumbers.slice(0, 3).join("、") + (invoiceNumbers.length > 3 ? ` 等 ${invoiceNumbers.length} 張` : "");
  return `這張銷貨單已經開立發票（${shown}），不能再更動。要改請先把發票作廢`;
}

/**
 * 已成立的銷貨單退回草稿（老闆 2026-12-08）：品項、金額、客戶要改時先退回草稿，改完再成立。
 * 退回時營收分錄會一起沖掉，所以底下已經有出貨單、發票或收款的單不能退，要先處理那些單據。
 * 已完成的單不能退回。
 */
export function backToDraftBlocker(state: { hasDelivery: boolean; hasInvoice: boolean; paid: number }): string | null {
  if (state.hasDelivery || state.hasInvoice) return "這張銷貨單已經有出貨單或發票，不能退回草稿。請先取消出貨單、作廢發票";
  if (state.paid > 0) return `這張銷貨單已經收款 ${state.paid.toLocaleString()} 元，不能退回草稿。請先取消收款`;
  return null;
}
