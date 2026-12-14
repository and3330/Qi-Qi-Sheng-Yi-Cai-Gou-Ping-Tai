import { z } from "zod/v4";
import crypto from "crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, currentTenantId, customersTable, salesOrdersTable } from "@workspace/erp-db";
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
  ship_sales_order: z.object({
    sales_order_id: id, warehouse_id: id.optional(), delivery_date: date.optional(),
    /** 七期網站：第一次呼叫不帶，只回傳預覽和確認碼，不會出貨。使用者說 OK 後帶同一組內容和確認碼再呼叫一次才出貨 */
    confirm_code: z.string().trim().max(200).optional(),
  }).strict(),
};

// 七期網站：AI 不能自己確認寫入動作。出貨會直接扣庫存，所以比照寄報價單的做法分兩步：
// 先給預覽和確認碼，使用者說 OK 才真的出貨。確認碼綁住公司、銷貨單、倉庫、出貨日和當下還沒出的品項數量，
// 任何一項變了（例如有人先在畫面上出了一部分）就要重新確認。
const SHIP_CONFIRM_TTL_MS = 30 * 60 * 1000;
type ShipLine = { itemId: number | null; itemName: string; quantity: number };
type ShipTarget = { salesOrderId: number; warehouseId: number | null; deliveryDate: string; lines: ShipLine[] };
function shipConfirmSignature(tenantId: number, t: ShipTarget, expiresAt: number): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required");
  const lines = t.lines.map(l => [l.itemId ?? 0, l.itemName, Number(l.quantity)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return crypto.createHmac("sha256", secret).update(JSON.stringify(["ship_sales_order", tenantId, t.salesOrderId, t.warehouseId ?? 0, t.deliveryDate, lines, expiresAt])).digest("hex").slice(0, 32);
}
export function shipConfirmCode(tenantId: number, t: ShipTarget, expiresAt: number): string {
  return `${expiresAt}.${shipConfirmSignature(tenantId, t, expiresAt)}`;
}
export function shipConfirmValid(tenantId: number, t: ShipTarget, code: string, now = Date.now()): boolean {
  const [exp, signature] = code.split(".");
  const expiresAt = Number(exp);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < now || !signature) return false;
  const expected = shipConfirmSignature(tenantId, t, expiresAt);
  return signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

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

/**
 * 把一張銷貨單還沒出的貨全部出掉：建出貨單（掛在銷貨單底下）→ 提交 → 扣庫存。庫存不夠就整張不成立。
 * 七期網站：分兩步，第一次只回預覽，帶確認碼的第二次才出貨。
 */
export async function shipSalesOrder(args: unknown) {
  const p = shippingToolSchemas.ship_sales_order.parse(args);
  const tenantId = currentTenantId();
  if (!tenantId) throw new Error("Tenant context required");
  const remaining = await callErp("GET", `/delivery-notes/order-remaining/${p.sales_order_id}`);
  if (!remaining.ok) return failed(remaining, "查不到這張銷貨單還沒出的貨");
  const lines: ShipLine[] = (Array.isArray(remaining.json?.lines) ? remaining.json.lines : [])
    .map((l: any) => ({ itemId: l.itemId ?? null, itemName: String(l.itemName ?? ""), quantity: Number(l.quantity) }));
  if (lines.length === 0) return { ok: false, error: "這張銷貨單沒有還沒出的貨（已經出完，或都是不能出貨的文字行）。" };
  const target: ShipTarget = { salesOrderId: p.sales_order_id, warehouseId: p.warehouse_id ?? null, deliveryDate: p.delivery_date ?? todayTaipei(), lines };
  if (!p.confirm_code) {
    const [order] = await db.select({ orderNumber: salesOrdersTable.orderNumber, customerName: customersTable.name })
      .from(salesOrdersTable).innerJoin(customersTable, eq(salesOrdersTable.customerId, customersTable.id))
      .where(eq(salesOrdersTable.id, p.sales_order_id)).limit(1);
    return {
      ok: true, pending: true, shipped: false,
      preview: { salesOrderId: p.sales_order_id, orderNumber: order?.orderNumber ?? null, customerName: order?.customerName ?? null, warehouseId: target.warehouseId, deliveryDate: target.deliveryDate, items: lines.map(l => ({ itemName: l.itemName, quantity: l.quantity })) },
      confirm_code: shipConfirmCode(tenantId, target, Date.now() + SHIP_CONFIRM_TTL_MS),
      next: "還沒有出貨，庫存沒有變動。請把銷貨單號、客戶、出貨日和每個品項的數量念給使用者確認；使用者說 OK 之後，用完全相同的內容加上 confirm_code 再呼叫一次 ship_sales_order 才會出貨並扣庫存。確認碼 30 分鐘內有效。",
    };
  }
  if (!shipConfirmValid(tenantId, target, p.confirm_code)) return { ok: false, error: "確認碼不對或已過期（倉庫、出貨日改過，或這張單還沒出的品項數量變了，也要重新確認）。請不帶 confirm_code 再呼叫一次，取得新的預覽給使用者確認" };
  const created = await callErp("POST", `/delivery-notes/from-order/${p.sales_order_id}`, p.warehouse_id ? { warehouseId: p.warehouse_id } : {});
  if (!created.ok) return failed(created, "建立出貨單失敗");
  const note = created.json;
  const undo = async () => { await callErp("DELETE", `/delivery-notes/${note.id}`).catch(() => null); };
  const dated = await callErp("PATCH", `/delivery-notes/${note.id}`, { deliveryDate: target.deliveryDate });
  if (!dated.ok) { await undo(); return failed(dated, "設定出貨日期失敗"); }
  const submitted = await callErp("PATCH", `/delivery-notes/${note.id}`, { status: "Submitted" });
  if (!submitted.ok) {
    // 最常見是庫存不足：草稿出貨單收掉，免得佔住訂單的可出貨數量
    await undo();
    return { ...failed(submitted, "出貨失敗"), note: "沒有出貨，庫存和訂單都沒有變動。" };
  }
  return {
    ok: true, deliveryNoteId: note.id, deliveryNoteNumber: note.noteNumber, salesOrderId: p.sales_order_id, customerName: note.customerName,
    deliveryDate: target.deliveryDate, status: "Submitted",
    items: (note.items || []).map((i: any) => ({ itemName: i.itemName, quantity: i.quantity })),
    note: "已出貨並扣庫存；出貨單掛在這張銷貨單底下，在銷貨單的關聯單據看得到。",
  };
}
