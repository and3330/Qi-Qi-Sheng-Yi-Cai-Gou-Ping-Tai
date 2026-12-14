import { z } from "zod/v4";
import { db, currentTenantId, customersTable, suppliersTable, accountsTable, invoicesTable, invoiceSettlementsTable, itemsTable, salesOrdersTable, purchaseOrdersTable } from "@workspace/erp-db";
import { eq, inArray, sql } from "drizzle-orm";
import { cashLineAccount } from "../lib/cash-accounts";
import { orderOutstanding, orderPaymentSummaries } from "../lib/order-payments";

export const id = z.number().int().positive();
export const date = z.iso.date();
export const money = z.number().positive().max(999999999).refine(v => Math.abs(v * 100 - Math.round(v * 100)) < 0.00001, "At most two decimal places");
const text = z.string().max(500);
// 每一行沖一張發票，或直接沖一張訂單（收款單沖銷貨單、付款單沖採購單）。
// 老闆 2026-11-18：Ecount 搬來、沒有發票的歷史銷貨單也要能由 AI 建收款草稿
// fee：這一行的手續費（老闆 2026-11-26）。收款是對方匯款時被銀行扣掉的（amount 是沖掉的應收，實際入帳 = amount − fee）；
// 付款是另外付給銀行的。規則跟人工開收付款單一樣
const line = z.object({ invoiceId: id.optional(), salesOrderId: id.optional(), purchaseOrderId: id.optional(), amount: money, fee: money.optional() }).strict()
  .refine(row => [row.invoiceId, row.salesOrderId, row.purchaseOrderId].filter(v => v !== undefined).length === 1, "Each line needs exactly one of invoiceId, salesOrderId or purchaseOrderId");
const voucher = z.object({
  voucherType: z.enum(["收款單", "付款單"]), voucherDate: date,
  customerId: id.optional(), supplierId: id.optional(), accountId: id,
  /** 手續費記到哪個費用科目；不填就用科目表裡名稱有「手續費」的費用科目 */
  feeAccountId: id.optional(),
  description: text.default(""), items: z.array(line).min(1).max(100),
}).strict();
const item = z.object({ itemId: id, itemName: z.string().min(1).max(200).optional(), quantity: z.number().positive().max(100000), rate: z.number().nonnegative().max(9999999) }).strict();
const quotation = z.object({ customerId: id, quotationDate: date, validUntil: date.optional(), notes: text.optional(), items: z.array(item).min(1).max(100) }).strict();
// 銷貨發票不能單獨開（老闆 2026-12-06）：一定要指定是哪一張銷貨訂單，確認時走「從銷貨訂單開發票」。
// items 不填＝開這張訂單還沒開的全部金額；要分批開才填（金額含稅）。
const invoiceLine = z.object({ itemName: z.string().trim().min(1).max(200), quantity: z.number().positive().max(100000), rate: z.number().nonnegative().max(9999999) }).strict();
const invoice = z.object({ salesOrderId: id, items: z.array(invoiceLine).min(1).max(100).optional() }).strict();
export const SALES_INVOICE_NEEDS_ORDER = "A sales invoice cannot be created on its own; it is always issued from a sales order (銷貨訂單). Ask the user which sales order this invoice is for, look it up with search_documents (type sales_orders), then call create_document_draft with doc_type sales_invoice and payload { salesOrderId } (add items only for a partial invoice). If there is no sales order yet, create one first with create_sales_order.";

/** 這張銷貨訂單現在能不能開發票；不能的話回傳原因（給助理看的，中文） */
export async function salesInvoiceDraftProblem(input: unknown): Promise<string | null> {
  const p = invoice.safeParse(input);
  if (!p.success) return "發票要指定銷貨訂單：payload 只放 salesOrderId（要分批開再加 items）";
  const [order] = await db.select().from(salesOrdersTable).where(eq(salesOrdersTable.id, p.data.salesOrderId));
  if (!order) return "找不到這張銷貨訂單，請用 search_documents（type sales_orders）確認 id";
  if (order.status === "Draft") return `銷貨訂單 ${order.orderNumber} 還是草稿，要先在 ERP 確認才能開發票`;
  if (order.status === "Cancelled") return `銷貨訂單 ${order.orderNumber} 已取消，不能開發票`;
  const [billed] = await db.select({ amount: sql<string>`coalesce(sum(${invoicesTable.totalAmount}),0)` }).from(invoicesTable)
    .where(sql`${invoicesTable.salesOrderId} = ${order.id} AND ${invoicesTable.invoiceType} = 'Sales' AND ${invoicesTable.status} <> 'Cancelled'`);
  const remaining = Math.round((Number(order.totalAmount) - Number(billed.amount)) * 100) / 100;
  if (remaining <= 0) return `銷貨訂單 ${order.orderNumber} 已經全額開過發票`;
  if (p.data.items) {
    const total = Math.round(p.data.items.reduce((n, row) => n + row.quantity * row.rate, 0) * 100) / 100;
    if (!(total > 0)) return "這次要開的金額必須大於 0";
    if (total > remaining) return `這次要開 ${total}，超過銷貨訂單 ${order.orderNumber} 還能開的金額 ${remaining}`;
  }
  return null;
}
const request = z.object({ partyType: z.enum(["Customer", "Supplier"]), customerId: id.optional(), supplierId: id.optional(), requestDate: date, dueDate: date.optional(), amount: money, remarks: text.optional() }).strict();
export const docTypeSchema = z.enum(["receipt", "payment", "quotation", "payment_request", "sales_invoice"]);
export type DraftType = z.infer<typeof docTypeSchema>;
export const draftPayloadSchemas = { receipt: voucher, payment: voucher, quotation, sales_invoice: invoice, payment_request: request };
export function draftTarget(type: DraftType, body?: Record<string, unknown>) {
  // 發票草稿確認時走「從銷貨訂單開發票」，不是單獨開
  if (type === "sales_invoice") return `/sales-orders/${Number(body?.salesOrderId)}/invoices`;
  return { receipt: "/vouchers", payment: "/vouchers", quotation: "/quotations", payment_request: "/payment-requests", sales_invoice: "/invoices" }[type];
}
async function exists(table: typeof customersTable | typeof suppliersTable, value: number | undefined) {
  if (!value || !(await db.select({ id: table.id }).from(table).where(eq(table.id, value)).limit(1))[0]) throw new Error("Party not found in tenant");
}
/** Approval calls this again under its human tenant context. Stored payload is canonical input,
 * not the result of this function; result is the existing POST body. Never writes business data. */
export async function validateDraft(type: DraftType, input: unknown): Promise<Record<string, unknown>> {
  if (!currentTenantId()) throw new Error("Tenant context required");
  const parsed = draftPayloadSchemas[type].parse(input);
  if (type === "receipt" || type === "payment") {
    const p = voucher.parse(parsed);
    if (p.voucherType !== (type === "receipt" ? "收款單" : "付款單")) throw new Error("Voucher type mismatch");
    if (type === "receipt" ? p.supplierId !== undefined : p.customerId !== undefined) throw new Error("Unexpected party");
    await exists(type === "receipt" ? customersTable : suppliersTable, type === "receipt" ? p.customerId : p.supplierId);
    const [account] = await db.select().from(accountsTable).where(eq(accountsTable.id, p.accountId));
    // Accounts currently have no active flag. Only an existing non-group asset account is usable.
    if (!account || account.isGroup || account.accountType !== "Asset") throw new Error("Usable asset account required");
    // 收付款帳戶：跟人工開收款單一樣，可選任何現金或銀行存款明細科目（例如國泰板橋），核准時以 cashAccountId 帶進傳票
    const cash = await cashLineAccount(db, p.accountId).catch(() => { throw new Error("Account must be a cash or bank account"); });
    // 手續費：收款單的手續費要小於那一行的金額；有指定科目就必須是費用明細科目
    const feeCents = p.items.reduce((sum, row) => sum + Math.round((row.fee ?? 0) * 100), 0);
    if (type === "receipt" && p.items.some(row => row.fee !== undefined && row.fee >= row.amount)) throw new Error("Fee must be less than the line amount");
    if (p.feeAccountId !== undefined) {
      if (feeCents === 0) throw new Error("feeAccountId is only for drafts with a fee");
      const [feeAccount] = await db.select().from(accountsTable).where(eq(accountsTable.id, p.feeAccountId));
      if (!feeAccount || feeAccount.isGroup || feeAccount.accountType !== "Expense") throw new Error("Fee account must be an expense account");
    }
    const totals = new Map<number, number>();
    const orderTotals = new Map<number, number>();
    const orderKey = type === "receipt" ? "salesOrderId" : "purchaseOrderId";
    for (const row of p.items) {
      if ((type === "receipt" ? row.purchaseOrderId : row.salesOrderId) !== undefined) throw new Error(type === "receipt" ? "Receipts settle sales orders, not purchase orders" : "Payments settle purchase orders, not sales orders");
      const orderId = row[orderKey];
      if (orderId !== undefined) orderTotals.set(orderId, (orderTotals.get(orderId) ?? 0) + Math.round(row.amount * 100));
      else totals.set(row.invoiceId!, (totals.get(row.invoiceId!) ?? 0) + Math.round(row.amount * 100));
    }
    if (orderTotals.size > 0) {
      const ids = Array.from(orderTotals.keys());
      const orders: any[] = type === "receipt"
        ? await db.select().from(salesOrdersTable).where(inArray(salesOrdersTable.id, ids))
        : await db.select().from(purchaseOrdersTable).where(inArray(purchaseOrdersTable.id, ids));
      const summaries = await orderPaymentSummaries(db, type === "receipt" ? "sales" : "purchase", ids);
      for (const [orderId, cents] of orderTotals) {
        const order = orders.find(o => o.id === orderId);
        if (!order) throw new Error("Order not found in tenant");
        if (order.status === "Cancelled") throw new Error("Order is cancelled");
        if (type === "receipt" ? order.customerId !== p.customerId : order.supplierId !== p.supplierId) throw new Error("Order party mismatch");
        const rate = type === "payment" && order.currency && order.currency !== "TWD" ? (Number(order.exchangeRate) || 1) : 1;
        const available = orderOutstanding(Math.round(Number(order.totalAmount) * rate * 100) / 100, summaries.get(orderId));
        if (cents > Math.round(available * 100)) throw new Error(`Amount exceeds order outstanding balance (${available})`);
      }
    }
    for (const [invoiceId, cents] of totals) {
      const [inv] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, invoiceId));
      if (!inv || inv.ecpayVoidedAt || ["Draft", "Cancelled", "Voided", "VoidPending", "VoidReconcileRequired", "WrittenOff", "Paid"].includes(inv.status)) throw new Error("Invoice not collectible");
      if (type === "receipt" ? (!["Sales", "Sales Invoice"].includes(inv.invoiceType) || inv.customerId !== p.customerId) : (!["Purchase", "Purchase Invoice"].includes(inv.invoiceType) || inv.supplierId !== p.supplierId)) throw new Error("Invoice party or type mismatch");
      const [settled] = await db.select({ amount: sql<string>`coalesce(sum(${invoiceSettlementsTable.amount}),0)` }).from(invoiceSettlementsTable).where(eq(invoiceSettlementsTable.invoiceId, invoiceId));
      const available = Math.min(Number(inv.outstandingAmount), Number(inv.totalAmount) - Number(settled.amount) - Number(inv.writeOffAmount));
      if (cents > Math.round(available * 100)) throw new Error("Amount exceeds outstanding balance");
    }
    return { voucherType: p.voucherType, voucherDate: p.voucherDate, cashAccountId: cash.accountId, customerId: p.customerId, supplierId: p.supplierId, description: p.description, ...(p.feeAccountId !== undefined ? { feeAccountId: p.feeAccountId } : {}), items: p.items.map(row => ({ ...row, description: p.description, accountId: p.accountId })), totalAmount: ([...totals.values(), ...orderTotals.values()].reduce((a,b) => a+b,0)/100).toFixed(2) };
  }
  if (type === "payment_request") {
    const p = request.parse(parsed);
    if (p.partyType === "Customer" ? p.supplierId !== undefined : p.customerId !== undefined) throw new Error("Unexpected party");
    await exists(p.partyType === "Customer" ? customersTable : suppliersTable, p.partyType === "Customer" ? p.customerId : p.supplierId);
    return { ...p, amount: String(p.amount), status: "Draft" };
  }
  if (type === "sales_invoice") {
    const p = invoice.parse(parsed);
    const problem = await salesInvoiceDraftProblem(p);
    if (problem) throw new Error(problem);
    return { salesOrderId: p.salesOrderId, ...(p.items ? { items: p.items.map(row => ({ ...row, amount: Math.round(row.quantity * row.rate * 100) / 100 })) } : {}) };
  }
  const p = quotation.parse(parsed);
  await exists(customersTable, p.customerId);
  const catalog = new Map<number, { itemName: string; itemCode: string }>();
  for (const item of p.items) {
    const [found] = await db.select({ id: itemsTable.id, itemName: itemsTable.itemName, itemCode: itemsTable.itemCode }).from(itemsTable).where(eq(itemsTable.id,item.itemId)).limit(1);
    if (!found) throw new Error("Item not found in tenant");
    catalog.set(item.itemId,found);
  }
  const items = p.items.map(row => ({ ...row, amount: Math.round(row.quantity * row.rate * 100)/100 }));
  const total = items.reduce((n,row) => n+row.amount,0);
  if (!Number.isFinite(total) || total > 999999999999.99) throw new Error("Document total exceeds supported range");
  return { ...p, items: items.map(row => ({ name: catalog.get(row.itemId)!.itemName, code: catalog.get(row.itemId)!.itemCode, qty: row.quantity, unitPrice: row.rate, amount: row.amount })), totalAmount: String(total), grandTotal: String(total), taxAmount: "0", status: "Draft" };
}
