// 出貨單的純規則（不碰資料庫）：銷貨單狀態怎麼跟著出貨走、庫存夠不夠

/**
 * 出貨或退貨變動後，銷貨單該是什麼狀態：全部出完＝已完成；出了一部分＝待出貨；
 * 一件都還沒出時，已成立的單維持成立（不會因為刪掉或作廢出貨單就被退回草稿、把已入的帳沖掉），
 * 原本是已完成的退成待出貨。
 */
export function nextOrderStatus(current: string, allFulfilled: boolean, anyFulfilled: boolean): string {
  if (allFulfilled) return "Completed";
  if (anyFulfilled) return "To Deliver";
  if (current === "Draft" || current === "Confirmed") return current;
  return "To Deliver";
}

/** 草稿出貨單裡庫存不夠的品項：同一品項多行合併計算，虛擬服務不算 */
export function stockShortages(
  items: Array<{ itemId: number; itemName: string; quantity: number; isVirtual?: boolean }>,
  stockOf: Map<number, { stock: number; isVirtual: boolean }>,
): Array<{ itemId: number; itemName: string; need: number; stock: number }> {
  const need = new Map<number, { itemName: string; need: number }>();
  for (const item of items || []) {
    const info = stockOf.get(item.itemId);
    if (!info || (item.isVirtual ?? info.isVirtual)) continue;
    const row = need.get(item.itemId) ?? { itemName: item.itemName, need: 0 };
    row.need += Number(item.quantity) || 0;
    need.set(item.itemId, row);
  }
  const out: Array<{ itemId: number; itemName: string; need: number; stock: number }> = [];
  for (const [itemId, row] of need) {
    const stock = stockOf.get(itemId)!.stock;
    if (row.need > stock) out.push({ itemId, itemName: row.itemName, need: row.need, stock });
  }
  return out;
}
