import { z } from "zod/v4";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, customersTable, salesOrdersTable } from "@workspace/erp-db";
import { date, id } from "./drafts";
import { callErp } from "./bank-tools";
import { todayTaipei } from "../lib/inventory-journal";

/**
 * 出貨（老闆 2026-12-06）：倉庫人員口頭跟助理說「哪間學校的貨出完了」，
 * 助理用客戶名稱找到還沒出完的銷貨單，確認後轉成出貨單並扣庫存。
 * 全部走 ERP 自己的出貨單路由，庫存檢查、成本、訂單狀態、分錄都跟人在畫面上操作一樣；
 * 出貨單會掛在那張銷貨單底下（關聯單據看得到）。
 */
export const shippingToolSchemas = {
  list_orders_to_ship: z.object({ keyword: z.string().trim().min(1).max(100), limit: z.number().int().min(1).max(20).default(10) }).strict(),
  ship_sales_order: z.object({ sales_order_id: id, warehouse_id: id.optional(), delivery_date: date.optional() }).strict(),
};

const failed = (r: { status: number; json: any }, fallback: string) => ({ ok: false, status: r.status, error: r.json?.error || fallback });

/** 用客戶名稱、簡稱、訂單標題或單號找還沒出完貨的銷貨單，附上各自還剩什麼沒出 */
export async function listOrdersToShip(args: unknown) {
  const p = shippingToolSchemas.list_orders_to_ship.parse(args);
  const like = `%${p.keyword.replace(/[%_\\]/g, m => `\\${m}`)}%`;
  const orders = await db.select({
    id: salesOrdersTable.id, orderNumber: salesOrdersTable.orderNumber, customerName: customersTable.name,
    orderDate: salesOrdersTable.orderDate, label: salesOrdersTable.label, status: salesOrdersTable.status,
  }).from(salesOrdersTable)
    .innerJoin(customersTable, eq(salesOrdersTable.customerId, customersTable.id))
    .where(and(
      sql`${salesOrdersTable.status} NOT IN ('Completed','Cancelled')`,
      sql`COALESCE(${salesOrdersTable.orderSource}, '') <> 'ecount'`,
      sql`(${customersTable.name} ILIKE ${like} OR COALESCE(${customersTable.shortName}, '') ILIKE ${like} OR COALESCE(${salesOrdersTable.label}, '') ILIKE ${like} OR ${salesOrdersTable.orderNumber} ILIKE ${like})`,
    ))
    .orderBy(desc(salesOrdersTable.orderDate), desc(salesOrdersTable.id)).limit(p.limit);
  const rows = [];
  for (const order of orders) {
    const r = await callErp("GET", `/delivery-notes/order-remaining/${order.id}`);
    const lines = r.ok && Array.isArray(r.json?.lines) ? r.json.lines : [];
    if (lines.length === 0) continue; // 已經出完，或都是不能出貨的文字行
    rows.push({
      salesOrderId: order.id, orderNumber: order.orderNumber, customerName: order.customerName, orderDate: order.orderDate, title: order.label ?? null, status: order.status,
      remaining: lines.map((l: any) => ({ itemId: l.itemId, itemName: l.itemName, quantity: l.quantity, orderQuantity: l.orderQuantity })),
    });
  }
  return { keyword: p.keyword, count: rows.length, orders: rows, ...(rows.length === 0 ? { note: "找不到這個名稱還沒出完貨的銷貨單。請跟使用者確認客戶名稱，或用 search_customers 找正確名稱。" } : {}) };
}

/** 把一張銷貨單還沒出的貨全部出掉：建出貨單（掛在銷貨單底下）→ 提交 → 扣庫存。庫存不夠就整張不成立 */
export async function shipSalesOrder(args: unknown) {
  const p = shippingToolSchemas.ship_sales_order.parse(args);
  const created = await callErp("POST", `/delivery-notes/from-order/${p.sales_order_id}`, p.warehouse_id ? { warehouseId: p.warehouse_id } : {});
  if (!created.ok) return failed(created, "建立出貨單失敗");
  const note = created.json;
  const undo = async () => { await callErp("DELETE", `/delivery-notes/${note.id}`).catch(() => null); };
  const dated = await callErp("PATCH", `/delivery-notes/${note.id}`, { deliveryDate: p.delivery_date ?? todayTaipei() });
  if (!dated.ok) { await undo(); return failed(dated, "設定出貨日期失敗"); }
  const submitted = await callErp("PATCH", `/delivery-notes/${note.id}`, { status: "Submitted" });
  if (!submitted.ok) {
    // 最常見是庫存不足：草稿出貨單收掉，免得佔住訂單的可出貨數量
    await undo();
    return { ...failed(submitted, "出貨失敗"), note: "沒有出貨，庫存和訂單都沒有變動。" };
  }
  return {
    ok: true, deliveryNoteId: note.id, deliveryNoteNumber: note.noteNumber, salesOrderId: p.sales_order_id, customerName: note.customerName,
    deliveryDate: p.delivery_date ?? todayTaipei(), status: "Submitted",
    items: (note.items || []).map((i: any) => ({ itemName: i.itemName, quantity: i.quantity })),
    note: "已出貨並扣庫存；出貨單掛在這張銷貨單底下，在銷貨單的關聯單據看得到。",
  };
}
