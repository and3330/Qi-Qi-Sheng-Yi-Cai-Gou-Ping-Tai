import { Router, type IRouter } from "express";
import { normalizeVendorInvoiceNumber, vendorInvoiceProblem } from "../lib/vendor-invoice";
import { eq, and, sql, inArray } from "drizzle-orm";
import { db, bankReconciliationEntriesTable, salesOrdersTable, purchaseOrdersTable, vouchersTable, projectsTable, departmentsTable, customersTable, suppliersTable, employeesTable, teachersTable, activitiesTable, auditLogsTable, journalEntriesTable, invoicesTable, invoiceSettlementsTable } from "@workspace/erp-db";
import {
  ListVouchersQueryParams, CreateVoucherBody,
  GetVoucherParams, UpdateVoucherParams, UpdateVoucherBody,
  DeleteVoucherParams,
} from "@workspace/erp-api-zod";

import { recomputeInvoices } from "../lib/invoice-sync";
import { resolveJournalLinesStrict, assertPeriodOpen } from "../lib/auto-journal";
import { friendlyCaughtError, friendlyValidationError } from "../lib/friendly-errors";
import { requireAuth, requireRole } from "../middleware/require-auth";
import { orderInvoices, orderOutstanding, orderPaymentSummaries, round2 as roundMoney } from "../lib/order-payments";
import { todayTaipei } from "../lib/inventory-journal";
import { cashLineAccount, isRealDate, leafAccount, listCashAccounts, parseActualCash, settlementJournalLines, splitInputTax, type SettlementPart } from "../lib/cash-accounts";
import { REVENUE_ORDER_STATUSES } from "../lib/auto-journal";
import { syncSalesOrderDepositTransfer } from "../lib/order-deposits";
import { nextDocNumber } from "../lib/doc-number";
import { registerChangeHandler, registerPayloadCheck, submitChangeRequest } from "../lib/change-requests";
import { entrySummary, partyLineText, voidLineText, voucherHistoryRows } from "../lib/voucher-entry-text";
import { linkVoucherToBankEntries } from "../lib/bank-entry-link";
import { linkSubstituteRecords, unlinkSubstituteVoucher } from "../lib/substitute-link";

export const VOUCHER_VOIDED = "已作廢";
export const VOUCHER_POSTED = "已過帳";

const router: IRouter = Router();
// Matches UI FINANCE_ROLES; requireRole preserves super_admin/admin-key semantics.
router.use("/vouchers", requireAuth, requireRole("owner", "admin", "finance_admin", "accountant"));

import { isLegacyVoucher, legacyVoucherJournalId, LEGACY_VOUCHER_READONLY_MESSAGE, LEGACY_SOURCE } from "../lib/legacy";

const typeToDb: Record<string, string> = { "收款單": "Receipt", "付款單": "Payment", "請款單": "Journal" };
const dbToType: Record<string, string> = { "Receipt": "收款單", "Payment": "付款單", "Journal": "請款單" };

router.get("/vouchers", async (req, res): Promise<void> => {
  const query = ListVouchersQueryParams.safeParse(req.query);
  const conditions: any[] = [];

  if (query.success) {
    if (query.data.voucherType) {
      const mapped = typeToDb[query.data.voucherType] || query.data.voucherType;
      conditions.push(eq(vouchersTable.voucherType, mapped));
    }
    if (query.data.projectId) conditions.push(eq(vouchersTable.projectId, query.data.projectId));
    if (query.data.departmentId) conditions.push(eq(vouchersTable.departmentId, query.data.departmentId));
    if (query.data.status) conditions.push(eq(vouchersTable.status, query.data.status));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const vouchers = await db
    .select({
      id: vouchersTable.id,
      voucherNumber: vouchersTable.voucherNumber,
      templateId: vouchersTable.templateId,
      extraFields: vouchersTable.extraFields,
      voucherType: vouchersTable.voucherType,
      voucherDate: vouchersTable.voucherDate,
      description: vouchersTable.description,
      totalAmount: vouchersTable.totalAmount,
      status: vouchersTable.status,
      projectId: vouchersTable.projectId,
      departmentId: vouchersTable.departmentId,
      customerId: vouchersTable.customerId,
      supplierId: vouchersTable.supplierId,
      employeeId: vouchersTable.employeeId,
      teacherId: vouchersTable.teacherId,
      items: vouchersTable.items,
      journalEntryId: vouchersTable.journalEntryId,
      createdAt: vouchersTable.createdAt,
      projectName: sql<string | null>`(SELECT name FROM projects WHERE id = "vouchers"."project_id")`,
      departmentName: sql<string | null>`(SELECT name FROM departments WHERE id = "vouchers"."department_id")`,
      customerName: sql<string | null>`(SELECT name FROM customers WHERE id = "vouchers"."customer_id")`,
      supplierName: sql<string | null>`(SELECT name FROM suppliers WHERE id = "vouchers"."supplier_id")`,
      employeeName: sql<string | null>`(SELECT first_name || last_name FROM employees WHERE id = "vouchers"."employee_id")`,
      teacherName: sql<string | null>`(SELECT name FROM teachers WHERE id = "vouchers"."teacher_id")`,
    })
    .from(vouchersTable)
    .where(where)
    .orderBy(sql`"vouchers"."voucher_date" DESC, "vouchers"."id" DESC`);

  // 收付款帳戶：從自動分錄裡找出現金／銀行那一行
  const cashIds = new Set((await listCashAccounts(db)).map(a => a.id));
  // 歷史收款單自己沒有分錄，收款帳戶要從它對應的那張舊分錄找
  const entryIdOf = (v: { journalEntryId: number | null; items: unknown }): number | null => v.journalEntryId ?? legacyVoucherJournalId(v.items);
  const jeIds = vouchers.map(entryIdOf).filter((id): id is number => typeof id === "number");
  const entries = jeIds.length > 0
    ? await db.select({ id: journalEntriesTable.id, lines: journalEntriesTable.lines }).from(journalEntriesTable).where(inArray(journalEntriesTable.id, jeIds))
    : [];
  const cashNameByEntry = new Map<number, string>();
  for (const entry of entries) {
    const line = (Array.isArray(entry.lines) ? (entry.lines as any[]) : []).find(l => cashIds.has(Number(l?.accountId)));
    if (line) cashNameByEntry.set(entry.id, String(line.accountName || ""));
  }
  const mapped = vouchers.map(v => ({
    ...v, voucherType: dbToType[v.voucherType] || v.voucherType,
    cashAccountName: entryIdOf(v) ? cashNameByEntry.get(entryIdOf(v)!) ?? null : null,
    legacy: isLegacyVoucher(v.items),
    // 歷史收款單的客戶在主檔找不到時，顯示單據上原本的名稱
    customerName: v.customerName ?? (isLegacyVoucher(v.items) ? String((v.items as any[])[0]?.legacyPartyName || "") || null : null),
  }));
  res.json(mapped);
});

/** 收款單各行對到的銷貨單（含發票所屬的銷貨單）共同的專案、部門；對到不同的就不帶 */
async function linkedOrderAttribution(executor: any, items: Array<{ invoiceId?: number; salesOrderId?: number }>): Promise<{ projectId: number | null; departmentId: number | null }> {
  const orderIds = new Set<number>(items.map(it => it.salesOrderId).filter((n): n is number => typeof n === "number" && n > 0));
  const invoiceIds = Array.from(new Set(items.map(it => it.invoiceId).filter((n): n is number => typeof n === "number" && n > 0)));
  const projects = new Set<number | null>();
  if (invoiceIds.length > 0) {
    const invoices = await executor.select({ salesOrderId: invoicesTable.salesOrderId, projectId: invoicesTable.projectId }).from(invoicesTable).where(inArray(invoicesTable.id, invoiceIds));
    for (const inv of invoices) {
      if (inv.salesOrderId) orderIds.add(inv.salesOrderId);
      else projects.add(inv.projectId ?? null);
    }
  }
  const departments = new Set<number | null>();
  if (orderIds.size > 0) {
    const orders = await executor.select({ projectId: salesOrdersTable.projectId, departmentId: salesOrdersTable.departmentId }).from(salesOrdersTable).where(inArray(salesOrdersTable.id, Array.from(orderIds)));
    for (const o of orders) { projects.add(o.projectId ?? null); departments.add(o.departmentId ?? null); }
  }
  const only = (set: Set<number | null>) => (set.size === 1 ? Array.from(set)[0] : null);
  return { projectId: only(projects), departmentId: only(departments) };
}

/** 存檔前不碰資料庫的檢查（格式、金額、手續費）：有問題在開交易之前就擋下來 */
export function prepareVoucher(body: any, existing?: typeof vouchersTable.$inferSelect) {
  const req = { body };
  const parsed = CreateVoucherBody.safeParse(body);
  if (!parsed.success) throw Object.assign(new Error(friendlyValidationError(parsed.error)), { status: 400 });
  {
    const uiType = parsed.data.voucherType;
    const dbType = typeToDb[uiType] || uiType;
    if (!typeToDb[uiType]) throw new Error("傳票類型無效");
    if (existing && existing.voucherType !== dbType) throw new Error("修改時不能換單據種類");
    if (!isRealDate(parsed.data.voucherDate)) throw new Error("請填寫正確的傳票日期");
    const voucherItems = parsed.data.items as Array<{ amount: number; accountId?: number; fee?: number; invoiceId?: number; salesOrderId?: number; purchaseOrderId?: number; costOrderId?: number }>;
    const isCashSlip = uiType === "收款單" || uiType === "付款單";
    // 收付款單一張只對一個對象：客戶、供應商、員工、老師選一個
    if (isCashSlip && [parsed.data.customerId, parsed.data.supplierId, parsed.data.employeeId, parsed.data.teacherId].filter(v => Number(v) > 0).length > 1) {
      throw new Error("一張收付款單只能選一個對象（客戶、供應商、員工或老師其中一個）");
    }
    // 明細可直接指定銷貨單（收款）或採購單（付款）：還沒開發票就先收、先付訂金
    const rawItems: any[] = Array.isArray(req.body?.items) ? req.body.items : [];
    voucherItems.forEach((item, index) => {
      // costOrderId：這一行的成本算到哪張銷貨單（老闆 2026-12-02：付款單綁回銷貨單，服務成本不走進貨流程）
      for (const key of ["salesOrderId", "purchaseOrderId", "costOrderId"] as const) {
        const raw = rawItems[index]?.[key];
        if (raw === undefined || raw === null || raw === "") continue;
        const orderId = Number(raw);
        if (!Number.isInteger(orderId) || orderId <= 0) throw new Error("傳票明細的訂單編號格式不正確");
        item[key] = orderId;
      }
      if (item.invoiceId !== undefined && (item.salesOrderId !== undefined || item.purchaseOrderId !== undefined)) {
        throw new Error("同一筆明細只能指定發票或訂單其中一種");
      }
      if (item.salesOrderId !== undefined && uiType !== "收款單") throw new Error("只有收款單可以核對銷貨單");
      if (item.purchaseOrderId !== undefined && uiType !== "付款單") throw new Error("只有付款單可以核對採購單");
      if (item.costOrderId !== undefined) {
        if (uiType !== "付款單") throw new Error("只有付款單可以把成本算到銷貨單");
        if (item.invoiceId !== undefined || item.purchaseOrderId !== undefined) throw new Error(`第 ${index + 1} 行已經沖發票或核對採購單，成本跟著那張單走，不能再算到銷貨單`);
        if (item.accountId === undefined) throw new Error(`第 ${index + 1} 行的成本要算到銷貨單，請選這一行的科目（例如勞務成本、外包費）`);
      }
    });
    for (const item of voucherItems) {
      if (!Number.isFinite(item.amount) || item.amount <= 0) {
        throw new Error("傳票明細金額必須為正數；折扣、手續費或沖回請使用獨立更正流程");
      }
      if (item.invoiceId !== undefined && (!Number.isInteger(item.invoiceId) || item.invoiceId <= 0)) {
        throw new Error("傳票明細的發票編號格式不正確");
      }
    }
    // 每一行的手續費（收款單、付款單）：收款是對方匯款時被扣掉的，付款是我們另外付給銀行的
    voucherItems.forEach((item, index) => {
      const raw = rawItems[index]?.fee;
      if (raw === undefined || raw === null || raw === "" || Number(raw) === 0) return;
      const fee = Math.round(Number(raw) * 100) / 100;
      if (!Number.isFinite(fee) || fee < 0) throw new Error(`第 ${index + 1} 行手續費不可為負數`);
      if (!isCashSlip) throw new Error("只有收款單、付款單可以填手續費");
      if (uiType === "收款單" && fee >= item.amount) throw new Error(`第 ${index + 1} 行手續費不能大於或等於金額`);
      item.fee = fee;
    });
    // 付款單每一行可以填廠商開來的發票號碼與進項稅額（老闆 2026-12-04：活動訂單付給廠商的錢要能算進項稅額）。
    // 金額是含稅的實付金額；稅額拆到「進項稅額」，其餘才是成本或費用。沖發票、核對採購單的行，稅已經在那張單上，不能再填
    voucherItems.forEach((item, index) => {
      const invoiceNo = normalizeVendorInvoiceNumber(rawItems[index]?.vendorInvoiceNumber);
      const rawTax = rawItems[index]?.taxAmount;
      const tax = rawTax === undefined || rawTax === null || rawTax === "" ? 0 : Math.round(Number(rawTax) * 100) / 100;
      if (!invoiceNo && tax === 0) return;
      const n = index + 1;
      if (uiType !== "付款單") throw new Error("只有付款單可以填廠商發票號碼與進項稅額");
      if (item.invoiceId !== undefined || item.purchaseOrderId !== undefined) throw new Error(`第 ${n} 行已經沖發票或核對採購單，稅額在那張單上，這裡不用再填`);
      if (!Number.isFinite(tax) || tax < 0) throw new Error(`第 ${n} 行的進項稅額不能是負數`);
      if (tax >= item.amount) throw new Error(`第 ${n} 行的進項稅額不能大於或等於金額（金額是含稅的實付金額）`);
      if (tax > 0 && item.accountId === undefined) throw new Error(`第 ${n} 行有進項稅額，請選這一行的科目（成本或費用記到哪裡）`);
      // 進項稅額要有憑證號碼、格式要對、不能超過 5%，否則申報扣抵的數字會錯
      const invoiceProblem = vendorInvoiceProblem({ amount: item.amount, taxAmount: tax, invoiceNumber: invoiceNo });
      if (invoiceProblem) throw new Error(`第 ${n} 行：${invoiceProblem}`);
      if (invoiceNo) (item as any).vendorInvoiceNumber = invoiceNo;
      if (tax > 0) (item as any).taxAmount = tax;
    });
    const feeTotal = Math.round(voucherItems.reduce((sum, item) => sum + (item.fee || 0), 0) * 100) / 100;
    return { req, parsed, uiType, dbType, voucherItems, isCashSlip, rawItems, feeTotal };
  }
}

/**
 * 建立一張收款單／付款單／請款單並入帳（沖發票、核對訂單、開分錄）。
 * existing 有值時是「修改申請核准後重做」：沿用原單號、更新原本那一列（原分錄要先沖回）。
 */
export async function postVoucher(tx: any, body: any, existing?: typeof vouchersTable.$inferSelect, prepared = prepareVoucher(body, existing)) {
  const { req, parsed, uiType, dbType, voucherItems, isCashSlip, rawItems, feeTotal } = prepared;
  {
    {
      await assertPeriodOpen(tx, parsed.data.voucherDate, existing ? "修改傳票" : "建立傳票");
      // 錢進出哪個帳戶（收款單、付款單），請款單記到哪個費用科目
      const cashAccount = await cashLineAccount(tx, req.body?.cashAccountId);
      const expenseAccount = uiType === "請款單" && req.body?.expenseAccountId
        ? await leafAccount(tx, req.body.expenseAccountId, "費用科目", ["Expense", "Asset"])
        : null;
      // 手續費記到哪個費用科目（有填手續費才需要）
      // 沒指定時自動帶科目表裡名稱有「手續費」的費用科目（編號最小的那一個）；科目表裡沒有才要求指定
      let feeAccountId: unknown = req.body?.feeAccountId;
      if (feeTotal > 0 && (feeAccountId === undefined || feeAccountId === null || feeAccountId === "")) {
        const found: any = await tx.execute(sql`SELECT id FROM accounts WHERE account_type = 'Expense' AND is_group = false AND account_name LIKE ${"%手續費%"} ORDER BY account_number LIMIT 1`);
        feeAccountId = (found.rows ?? found)[0]?.id;
        if (!feeAccountId) throw new Error("科目表裡找不到名稱有「手續費」的費用科目，請指定手續費科目");
      }
      const feeAccount = feeTotal > 0
        ? await leafAccount(tx, feeAccountId, "手續費科目", ["Expense"]).then(a => ({ accountId: a.accountId, accountNumber: a.accountNumber, accountName: a.accountName }))
        : null;
      // 每一行自己選的科目：只有沒沖發票、沒核對訂單的行才用得到（沖帳的行一定是應收／應付）
      const lineAccounts = new Map<number, { accountId?: number; accountNumber?: string; accountName: string }>();
      for (const [index, item] of voucherItems.entries()) {
        if (item.accountId === undefined) continue;
        const linked = item.invoiceId !== undefined || item.salesOrderId !== undefined || item.purchaseOrderId !== undefined;
        if (!isCashSlip || linked) { delete item.accountId; continue; }
        const account = await leafAccount(tx, item.accountId, `第 ${index + 1} 行的科目`);
        if (cashAccount.accountId !== undefined && account.accountId === cashAccount.accountId) {
          throw new Error(`第 ${index + 1} 行的科目不能跟${uiType === "收款單" ? "收款" : "付款"}帳戶相同`);
        }
        lineAccounts.set(index, { accountId: account.accountId, accountNumber: account.accountNumber, accountName: account.accountName });
      }
      const typePrefix: Record<string, string> = { "請款單": "RQ", "收款單": "RC", "付款單": "PY" };
      const prefix = typePrefix[uiType] || "VO";
      // 連號：前綴-年月-流水號。原本用「目前筆數 + 1」，刪過一張或兩人同時開單就會撞號
      const voucherNumber = existing ? existing.voucherNumber : await nextDocNumber(tx, "vouchers", "voucher_number", prefix,
        () => `${prefix}-${String(Date.now()).slice(-8)}`, parsed.data.voucherDate);

      // 銷貨單還沒成立（草稿）就先收的錢是預收訂金：帳上還沒有應收可沖，先記預收款項
      const draftOrderIds = new Set<number>();
      if (uiType === "收款單") {
        const ids = Array.from(new Set(voucherItems.map(it => it.salesOrderId).filter((id): id is number => id !== undefined)));
        if (ids.length > 0) {
          const rows = await tx.select({ id: salesOrdersTable.id, status: salesOrdersTable.status }).from(salesOrdersTable).where(inArray(salesOrdersTable.id, ids));
          for (const row of rows) if (!REVENUE_ORDER_STATUSES.includes(row.status) && row.status !== "Cancelled") draftOrderIds.add(row.id);
        }
        for (const item of voucherItems) {
          if (item.salesOrderId !== undefined && draftOrderIds.has(item.salesOrderId)) (item as any).asDeposit = true;
        }
      }
      // 成本要算進去的銷貨單必須存在（取消的單不能再掛成本）
      const costOrderIds = Array.from(new Set(voucherItems.map(it => it.costOrderId).filter((id): id is number => id !== undefined)));
      if (costOrderIds.length > 0) {
        const rows = await tx.select({ id: salesOrdersTable.id, status: salesOrdersTable.status, orderNumber: salesOrdersTable.orderNumber }).from(salesOrdersTable).where(inArray(salesOrdersTable.id, costOrderIds));
        if (rows.length !== costOrderIds.length) throw new Error("找不到要算成本的銷貨單，請重新選一次");
        const cancelled = rows.find((r: any) => r.status === "Cancelled");
        if (cancelled) throw new Error(`銷貨單 ${cancelled.orderNumber} 已經取消，不能再把成本算進去`);
      }
      // 外幣發票：記下發票入帳時的匯率，等一下算兌換損益
      const invoiceRates = new Map<number, number>();

      const itemsSum = voucherItems.reduce((sum, item) => sum + item.amount, 0);
      const declaredTotal = parsed.data.totalAmount != null && parsed.data.totalAmount !== "" ? Number(parsed.data.totalAmount) : null;
      if (declaredTotal != null && (!Number.isFinite(declaredTotal) || declaredTotal < 0)) {
        throw new Error("傳票總金額格式不正確");
      }
      // 有明細時，總金額必須等於明細合計，避免沖銷金額與傳票金額不一致
      if (declaredTotal != null && itemsSum > 0 && Math.abs(declaredTotal - itemsSum) > 0.01) {
        throw new Error(`傳票總金額 ${declaredTotal} 與明細合計 ${itemsSum} 不一致`);
      }
      const totalAmount = String(itemsSum > 0 ? itemsSum : (declaredTotal ?? 0));

      // 收付款單模板：記下用了哪個模板，和模板自訂欄位填的值（只收簡單的文字、數字）
      const templateId = Number.isInteger(Number(req.body?.templateId)) && Number(req.body.templateId) > 0 ? Number(req.body.templateId) : null;
      const rawExtra = req.body?.extraFields && typeof req.body.extraFields === "object" && !Array.isArray(req.body.extraFields) ? req.body.extraFields as Record<string, unknown> : null;
      const extraFields = rawExtra ? Object.fromEntries(Object.entries(rawExtra).slice(0, 30)
        .filter(([k, v]) => k.length <= 40 && (typeof v === "string" || typeof v === "number") && String(v).trim() !== "")
        .map(([k, v]) => [k, typeof v === "string" ? v.trim().slice(0, 300) : v])) : null;
      // 新增收款單沒填專案或部門：對到的銷貨單（或發票所屬的銷貨單）都是同一個專案／部門，就自動帶入（老闆 2026-12-06）
      if (!existing && uiType === "收款單" && (!parsed.data.projectId || !parsed.data.departmentId)) {
        const filled = await linkedOrderAttribution(tx, voucherItems);
        if (!parsed.data.projectId && filled.projectId) parsed.data.projectId = filled.projectId;
        if (!parsed.data.departmentId && filled.departmentId) parsed.data.departmentId = filled.departmentId;
      }
      const voucherValues = {
        ...parsed.data,
        voucherType: dbType,
        voucherNumber,
        totalAmount,
        templateId,
        extraFields: extraFields && Object.keys(extraFields).length > 0 ? extraFields : null,
      };
      // 修改：清掉的欄位要真的清成空白，原分錄的連結先拿掉，等一下接上新分錄
      const [voucher] = existing
        ? await tx.update(vouchersTable).set({
          ...voucherValues,
          description: parsed.data.description ?? null,
          projectId: parsed.data.projectId ?? null,
          departmentId: parsed.data.departmentId ?? null,
          customerId: parsed.data.customerId ?? null,
          supplierId: parsed.data.supplierId ?? null,
          employeeId: parsed.data.employeeId ?? null,
          teacherId: parsed.data.teacherId ?? null,
          journalEntryId: null,
        }).where(eq(vouchersTable.id, existing.id)).returning()
        : await tx.insert(vouchersTable).values(voucherValues).returning();

      // 收款單沖銷銷貨發票 / 付款單沖銷採購發票：items 帶 invoiceId 的明細寫入 invoice_settlements，並重算對應發票
      if (uiType === "收款單" || uiType === "付款單") {
        const isReceipt = uiType === "收款單";
        const settledItems = voucherItems.filter(it => it.invoiceId !== undefined);
        if (settledItems.length > 0) {
          if (isReceipt && !parsed.data.customerId) throw new Error("收款單沖銷發票時必須指定客戶");
          if (!isReceipt && !parsed.data.supplierId) throw new Error("付款單沖銷發票時必須指定供應商");
          const targetIds = Array.from(new Set(settledItems.map((it: any) => Number(it.invoiceId))));
          // 鎖定發票列以避免併發超額沖銷
          const targetInvoices = await tx.select().from(invoicesTable)
            .where(inArray(invoicesTable.id, targetIds))
            .for("update");
          const invMap = new Map<number, any>(targetInvoices.map((i: any) => [i.id, i]));
          for (const inv of targetInvoices as any[]) {
            if (inv.currency && inv.currency !== "TWD") invoiceRates.set(inv.id, Number(inv.exchangeRate) || 1);
          }
          // 已存在的沖銷總額（不含本次新增）
          const existingSums = await tx
            .select({ invoiceId: invoiceSettlementsTable.invoiceId, total: sql<string>`COALESCE(SUM(${invoiceSettlementsTable.amount}), 0)` })
            .from(invoiceSettlementsTable)
            .where(inArray(invoiceSettlementsTable.invoiceId, targetIds))
            .groupBy(invoiceSettlementsTable.invoiceId);
          const existingMap = new Map<number, number>(existingSums.map((s: any) => [s.invoiceId, Number(s.total)]));
          // 加總本次每張發票要新增的金額
          const newPerInvoice = new Map<number, number>();
          for (const it of settledItems) {
            const id = Number(it.invoiceId);
            newPerInvoice.set(id, (newPerInvoice.get(id) || 0) + Number(it.amount));
          }
          for (const [id, addAmount] of newPerInvoice) {
            const inv = invMap.get(id);
            if (!inv) throw new Error(`發票 ${id} 不存在`);
            if (isReceipt) {
              if (inv.invoiceType !== "Sales" && inv.invoiceType !== "Sales Invoice") throw new Error(`發票 ${inv.invoiceNumber} 不是銷貨發票，無法以收款單沖銷`);
              if (inv.ecpayVoidedAt) throw new Error(`發票 ${inv.invoiceNumber} 的電子發票已作廢，無法沖銷`);
              if (Number(inv.customerId) !== Number(parsed.data.customerId)) {
                throw new Error(`發票 ${inv.invoiceNumber} 的客戶與收款單客戶不一致`);
              }
            } else {
              if (inv.invoiceType !== "Purchase" && inv.invoiceType !== "Purchase Invoice") throw new Error(`發票 ${inv.invoiceNumber} 不是採購發票，無法以付款單沖銷`);
              if (Number(inv.supplierId) !== Number(parsed.data.supplierId)) {
                throw new Error(`發票 ${inv.invoiceNumber} 的供應商與付款單供應商不一致`);
              }
            }
            if (inv.status === "Cancelled") throw new Error(`發票 ${inv.invoiceNumber} 已取消，無法沖銷`);
            if (inv.status === "WrittenOff") throw new Error(`發票 ${inv.invoiceNumber} 已轉呆帳，如需收款請先取消呆帳`);
            const total = Number(inv.totalAmount);
            const already = existingMap.get(id) || 0;
            // 未結餘額同時要扣掉先前直接對訂單收付、已自動算進這張發票的金額
            const remaining = Math.min(Math.round((total - already) * 100) / 100, Number(inv.outstandingAmount));
            if (addAmount > remaining + 0.001) {
              throw new Error(`發票 ${inv.invoiceNumber} 沖銷金額 ${addAmount} 超過${isReceipt ? "未收" : "未付"}餘額 ${remaining}`);
            }
          }
          await tx.insert(invoiceSettlementsTable).values(settledItems.map((it: any) => ({
            voucherId: voucher.id,
            invoiceId: Number(it.invoiceId),
            amount: String(Number(it.amount)),
          })));
          await recomputeInvoices(tx, targetIds);
        }

        // 直接核對訂單的明細：檢查對象、訂單狀態與可收付餘額，再重算該訂單底下的發票
        const kind = isReceipt ? "sales" as const : "purchase" as const;
        const orderIds = Array.from(new Set(voucherItems
          .map(it => (isReceipt ? it.salesOrderId : it.purchaseOrderId))
          .filter((id): id is number => id !== undefined)));
        if (orderIds.length > 0) {
          const label = isReceipt ? "銷貨單" : "採購單";
          if (isReceipt && !parsed.data.customerId) throw new Error("收款單核對銷貨單時必須指定客戶");
          if (!isReceipt && !parsed.data.supplierId) throw new Error("付款單核對採購單時必須指定供應商");
          const orders: any[] = isReceipt
            ? await tx.select().from(salesOrdersTable).where(inArray(salesOrdersTable.id, orderIds)).for("update")
            : await tx.select().from(purchaseOrdersTable).where(inArray(purchaseOrdersTable.id, orderIds)).for("update");
          const orderMap = new Map<number, any>(orders.map(o => [o.id, o]));
          // 這張傳票已寫入，所以合計已包含本次金額
          const summaries = await orderPaymentSummaries(tx, kind, orderIds);
          for (const orderId of orderIds) {
            const order = orderMap.get(orderId);
            if (!order) throw new Error(`${label} ${orderId} 不存在`);
            if (order.status === "Cancelled") throw new Error(`${label} ${order.orderNumber} 已取消，無法${isReceipt ? "收款" : "付款"}`);
            if (isReceipt && Number(order.customerId) !== Number(parsed.data.customerId)) throw new Error(`銷貨單 ${order.orderNumber} 的客戶與收款單客戶不一致`);
            if (!isReceipt && Number(order.supplierId) !== Number(parsed.data.supplierId)) throw new Error(`採購單 ${order.orderNumber} 的供應商與付款單供應商不一致`);
            const rate = !isReceipt && order.currency && order.currency !== "TWD" ? (Number(order.exchangeRate) || 1) : 1;
            const total = roundMoney(Number(order.totalAmount) * rate);
            const summary = summaries.get(orderId);
            const thisTime = roundMoney(voucherItems
              .filter(it => (isReceipt ? it.salesOrderId : it.purchaseOrderId) === orderId)
              .reduce((sum, it) => sum + it.amount, 0));
            if ((summary?.paid || 0) > total + 0.001) {
              const before = orderOutstanding(total, summary ? { ...summary, paid: roundMoney(summary.paid - thisTime) } : undefined);
              throw new Error(`${label} ${order.orderNumber} 本次金額 ${thisTime} 超過${isReceipt ? "未收" : "未付"}餘額 ${before}`);
            }
          }
          const related = await orderInvoices(tx, kind, orderIds);
          if (related.length > 0) await recomputeInvoices(tx, related.map(i => i.id));
        }
      }

      await tx.insert(activitiesTable).values({
        type: existing ? "update" : "create",
        title: `${existing ? "修改" : "新"}${parsed.data.voucherType}`,
        description: `${voucherNumber} - ${parsed.data.description || parsed.data.voucherType}`,
        module: "Accounting",
      });

      // 分錄沿用單據編號（老闆 2026-11-26：一個號碼走到底）；修改重做的那筆接 -2、-3
      const jeNum = await voucherEntryNumber(tx, voucherNumber, parsed.data.voucherDate);
      const amt = Number(totalAmount) || 0;
      let lines: any[] = [];
      let entryText = `自動分錄 - ${parsed.data.voucherType} ${voucherNumber}`;

      if (uiType === "收款單" || uiType === "付款單") {
        const parts: SettlementPart[] = voucherItems.map((item, index) => {
          const paymentRate = Number(rawItems[index]?.exchangeRate);
          const invoiceRate = item.invoiceId !== undefined ? invoiceRates.get(item.invoiceId) : undefined;
          if (rawItems[index]?.exchangeRate !== undefined && rawItems[index]?.exchangeRate !== "" && !(paymentRate > 0)) {
            throw new Error("收付當天的匯率必須大於 0");
          }
          return {
            amount: item.amount,
            invoiceRate,
            // 只有外幣發票才有匯率差；本幣明細填了匯率也不採用
            paymentRate: invoiceRate !== undefined && paymentRate > 0 ? paymentRate : undefined,
            deposit: (item as any).asDeposit === true,
            account: lineAccounts.get(index),
          };
        });
        // 實際進出的台幣（外幣貨款換匯去付，和入帳時的台幣金額不同）：差額記兌換損益
        const settledBooked = parts.filter(p => !p.deposit).reduce((sum, p) => sum + p.amount * (p.invoiceRate && p.invoiceRate > 0 ? p.invoiceRate : 1), 0);
        const hasLinked = voucherItems.some(it => it.invoiceId !== undefined || it.salesOrderId !== undefined || it.purchaseOrderId !== undefined);
        const actualCash = parseActualCash(req.body?.actualCashAmount, hasLinked && !parts.some(p => p.deposit) ? settledBooked : 0);
        const kind = uiType === "收款單" ? "receipt" as const : "payment" as const;
        // 每一行的「摘要」直接成為會計交易處理那一行的摘要，前面放對象名稱（客戶、供應商、員工或老師）
        const d = parsed.data;
        const [partyRow] = d.customerId
          ? await tx.select({ name: customersTable.name }).from(customersTable).where(eq(customersTable.id, Number(d.customerId)))
          : d.supplierId
            ? await tx.select({ name: suppliersTable.name }).from(suppliersTable).where(eq(suppliersTable.id, Number(d.supplierId)))
            : d.employeeId
              ? await tx.select({ name: sql<string>`${employeesTable.firstName} || ${employeesTable.lastName}` }).from(employeesTable).where(eq(employeesTable.id, Number(d.employeeId)))
              : d.teacherId
                ? await tx.select({ name: teachersTable.name }).from(teachersTable).where(eq(teachersTable.id, Number(d.teacherId)))
                : [];
        const party = partyRow?.name ?? "";
        const verb = kind === "receipt" ? "收款" : "付款";
        const summaries = voucherItems.map((_, index) => rawItems[index]?.description);
        entryText = entrySummary(summaries, parsed.data.description, `${uiType} ${voucherNumber}`);
        if (itemsSum > 0 && !hasLinked && actualCash === undefined) {
          // 一般收付（沒沖發票、沒核對訂單）：一行摘要拆成一組借貸，各自帶自己的摘要
          lines = voucherItems.flatMap((item, index) => splitInputTax(
            settlementJournalLines({ kind, voucherNumber, cash: cashAccount, parts: [{ amount: item.amount, account: lineAccounts.get(index) }], fee: item.fee, feeAccount })
              .map(l => ({ ...l, description: partyLineText(party, summaries[index], verb) })),
            lineAccounts.get(index)?.accountId, (item as any).taxAmount, (item as any).vendorInvoiceNumber));
        } else {
          const text = partyLineText(party, entryText, verb);
          lines = (itemsSum > 0
            ? settlementJournalLines({ kind, voucherNumber, cash: cashAccount, parts, actualCash, fee: feeTotal, feeAccount })
            : settlementJournalLines({ kind, voucherNumber, cash: cashAccount, parts: [{ amount: amt }] }))
            .map(l => ({ ...l, description: text }));
          // 同一張單有沖帳的行、也有自己選科目的行：自己選科目的那幾行照樣把進項稅額拆出來
          voucherItems.forEach((item, index) => {
            lines = splitInputTax(lines, lineAccounts.get(index)?.accountId, (item as any).taxAmount, (item as any).vendorInvoiceNumber);
          });
        }
      } else if (uiType === "請款單") {
        lines = [
          { ...(expenseAccount ? { accountId: expenseAccount.accountId, accountNumber: expenseAccount.accountNumber, accountName: expenseAccount.accountName } : { accountName: "費用" }), debit: amt, credit: 0, description: `${voucherNumber} 請款` },
          { accountName: "應付帳款", debit: 0, credit: amt, description: `${voucherNumber} 請款應付` },
        ];
      }

      if (lines.length > 0 && amt > 0) {
        const resolvedLines = await resolveJournalLinesStrict(tx, lines);
        // 外幣收付時，分錄金額是換算後的新台幣，可能和傳票金額不同
        const entryTotal = Math.round(lines.reduce((sum, l) => sum + (Number(l.debit) || 0), 0) * 100) / 100;
        const [je] = await tx.insert(journalEntriesTable).values({
          entryNumber: jeNum,
          entryDate: parsed.data.voucherDate,
          description: entryText,
          totalDebit: String(entryTotal),
          totalCredit: String(entryTotal),
          status: "Posted",
          lines: resolvedLines,
          projectId: parsed.data.projectId || null,
          departmentId: parsed.data.departmentId || null,
        }).returning();
        // 記錄關聯，刪除傳票時同步刪除自動分錄。
        // 傳票一建立就入帳了，狀態要跟著改成「已過帳」（原本永遠停在「草稿」，看起來像還沒入帳）
        const [posted] = await tx.update(vouchersTable).set({ journalEntryId: je.id, status: VOUCHER_POSTED }).where(eq(vouchersTable.id, voucher.id)).returning();
        // 修改後分錄換了一張：已經對到這張單的銀行明細跟著指到新分錄
        if (existing) await tx.update(bankReconciliationEntriesTable).set({ matchedJournalEntryId: je.id }).where(eq(bankReconciliationEntriesTable.matchedVoucherId, voucher.id));
        return posted;
      }

      return voucher;
    }
  }
}

/** 收付款單分錄的編號：先用單據編號；已經被用過（修改重做）就接 -2、-3；都不行才退回 JE 流水號 */
async function voucherEntryNumber(tx: any, voucherNumber: string, date: string): Promise<string> {
  for (let n = 1; n <= 50; n++) {
    const candidate = n === 1 ? voucherNumber : `${voucherNumber}-${n}`;
    const [hit] = await tx.select({ id: journalEntriesTable.id }).from(journalEntriesTable).where(eq(journalEntriesTable.entryNumber, candidate));
    if (!hit) return candidate;
  }
  return nextDocNumber(tx, "journal_entries", "entry_number", "JE", () => `JE-${Date.now().toString().slice(-8)}`, date);
}

router.post("/vouchers", async (req, res): Promise<void> => {
  try {
    const prepared = prepareVoucher(req.body);
    // 從銀行明細開的單：存檔的同時把那筆明細對到這張單，對不起來就整張不存
    // 可以一次帶好幾筆（勾選多筆開成同一張單）
    const rawBankIds: unknown[] = Array.isArray(req.body?.bankEntryIds) ? req.body.bankEntryIds : req.body?.bankEntryId != null ? [req.body.bankEntryId] : [];
    const bankEntryIds = rawBankIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
    if (bankEntryIds.length !== rawBankIds.length) throw new Error("銀行明細編號不正確，請回銀行對帳頁重新開單");
    if (bankEntryIds.length > 0 && !prepared.isCashSlip) throw new Error("只有收款單、付款單可以從銀行明細開");
    const result = await db.transaction(async (tx) => {
      const voucher = await postVoucher(tx, req.body, undefined, prepared);
      if (bankEntryIds.length > 0) await linkVoucherToBankEntries(tx, bankEntryIds, voucher);
      // 這張單是哪幾筆代課的錢（原老師轉入、或轉給代課老師）
      await linkSubstituteRecords(tx, req.body?.substituteRecordIds, voucher);
      return voucher;
    });
    res.status(201).json(result);
  } catch (err: any) {
    console.error("Voucher creation failed:", err);
    res.status(400).json({ error: friendlyCaughtError(err, "傳票建立失敗，請確認資料後再試") });
  }
});

/**
 * 把舊系統（Ecount）的收款單併進收款單。歷史單狀態是已過帳、只能查看：
 * 不產生分錄（帳已經由舊系統的傳票搬進來）、不沖任何發票或訂單（已收金額記在歷史銷貨單上）。
 * 單號重複的會跳過，所以可以重跑。
 */
router.post("/vouchers/legacy-import", requireRole("owner", "admin"), async (req, res): Promise<void> => {
  const documents: any[] = Array.isArray(req.body?.documents) ? req.body.documents : [];
  if (documents.length === 0 || documents.length > 500) { res.status(400).json({ error: "一次請送 1 到 500 張" }); return; }
  const positive = (value: unknown): number | null => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
  const values = [];
  for (const [index, d] of documents.entries()) {
    const number = typeof d?.number === "string" ? d.number.trim().slice(0, 60) : "";
    const date = String(d?.date ?? "");
    const total = Math.round(Number(d?.totalAmount) * 100) / 100;
    if (!number || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(total)) { res.status(400).json({ error: `第 ${index + 1} 張的單號、日期或金額不正確` }); return; }
    const description = String(d.description ?? "").trim().slice(0, 500) || null;
    values.push({
      voucherNumber: number, voucherType: "Receipt", voucherDate: date, description, totalAmount: String(total), status: VOUCHER_POSTED,
      projectId: positive(d.projectId), departmentId: positive(d.departmentId), customerId: positive(d.customerId),
      createdAt: new Date(`${date}T00:00:00+08:00`),
      items: [{
        description: description ?? "", amount: total, legacy: true, legacySource: LEGACY_SOURCE,
        legacyDocNumber: String(d.legacyDocNumber ?? "").slice(0, 80), legacyPartyName: String(d.legacyPartyName ?? "").slice(0, 200),
        ...(positive(d.legacyJournalEntryId) ? { legacyJournalEntryId: positive(d.legacyJournalEntryId) } : {}),
      }],
    });
  }
  try {
    const inserted = await db.insert(vouchersTable).values(values as any).onConflictDoNothing().returning({ id: vouchersTable.id });
    res.status(201).json({ inserted: inserted.length, skipped: values.length - inserted.length });
  } catch (err: any) {
    res.status(400).json({ error: /[\u3400-\u9fff]/.test(err?.message || "") ? err.message : "寫入失敗，請確認客戶與專案都存在" });
  }
});

router.get("/vouchers/:id", async (req, res): Promise<void> => {
  const params = GetVoucherParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: friendlyValidationError(params.error) }); return; }

  const [voucher] = await db
    .select({
      id: vouchersTable.id,
      voucherNumber: vouchersTable.voucherNumber,
      templateId: vouchersTable.templateId,
      extraFields: vouchersTable.extraFields,
      voucherType: vouchersTable.voucherType,
      voucherDate: vouchersTable.voucherDate,
      description: vouchersTable.description,
      totalAmount: vouchersTable.totalAmount,
      status: vouchersTable.status,
      projectId: vouchersTable.projectId,
      departmentId: vouchersTable.departmentId,
      customerId: vouchersTable.customerId,
      supplierId: vouchersTable.supplierId,
      employeeId: vouchersTable.employeeId,
      teacherId: vouchersTable.teacherId,
      items: vouchersTable.items,
      createdAt: vouchersTable.createdAt,
      projectName: sql<string | null>`(SELECT name FROM projects WHERE id = "vouchers"."project_id")`,
      departmentName: sql<string | null>`(SELECT name FROM departments WHERE id = "vouchers"."department_id")`,
      customerName: sql<string | null>`(SELECT name FROM customers WHERE id = "vouchers"."customer_id")`,
      supplierName: sql<string | null>`(SELECT name FROM suppliers WHERE id = "vouchers"."supplier_id")`,
      employeeName: sql<string | null>`(SELECT first_name || last_name FROM employees WHERE id = "vouchers"."employee_id")`,
      teacherName: sql<string | null>`(SELECT name FROM teachers WHERE id = "vouchers"."teacher_id")`,
    })
    .from(vouchersTable)
    .where(eq(vouchersTable.id, params.data.id));

  if (!voucher) { res.status(404).json({ error: "找不到傳票" }); return; }
  res.json({ ...voucher, voucherType: dbToType[voucher.voucherType] || voucher.voucherType });
});

/**
 * 單據的「H」：跟 Ecount「查詢憑證紀錄」一樣，列出這張單每一次新增、修改、作廢、刪除的
 * 操作人員與日期時間。資料來自系統自動寫的稽核紀錄（每次異動都會記）。
 */
router.get("/vouchers/:id/history", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "單據編號格式不正確" }); return; }
  const [voucher] = await db.select({ voucherNumber: vouchersTable.voucherNumber, createdAt: vouchersTable.createdAt, items: vouchersTable.items })
    .from(vouchersTable).where(eq(vouchersTable.id, id));
  if (!voucher) { res.status(404).json({ error: "找不到單據" }); return; }
  const logs = await db.select().from(auditLogsTable)
    .where(and(eq(auditLogsTable.documentType, "vouchers"), eq(auditLogsTable.documentId, id)))
    .orderBy(auditLogsTable.createdAt, auditLogsTable.id);
  res.json({ voucherNumber: voucher.voucherNumber, rows: voucherHistoryRows({ createdAt: voucher.createdAt, legacy: isLegacyVoucher(voucher.items) }, logs) });
});


router.patch("/vouchers/:id", async (req, res): Promise<void> => {
  const params = UpdateVoucherParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: friendlyValidationError(params.error) }); return; }
  const parsed = UpdateVoucherBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: friendlyValidationError(parsed.error) }); return; }
  try {
    // A voucher is posted atomically with settlements and an auto-JE at creation.
    // Mutating amount/status in place cannot preserve those ledgers. Until a
    // dedicated reversal workflow exists, support metadata correction only.
    if (parsed.data.totalAmount !== undefined || parsed.data.status !== undefined) {
      res.status(400).json({ error: "已建立傳票不可直接修改總金額或狀態；請刪除後重建，讓沖帳與分錄同步回沖" });
      return;
    }
    const voucher = await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(vouchersTable)
        .where(eq(vouchersTable.id, params.data.id)).for("update");
      if (!existing) return null;
      // 已入帳、已作廢或 Ecount 搬來的單，改備註也要送審（老闆 2026-11-16）
      if (existing.journalEntryId || existing.status === VOUCHER_VOIDED || isLegacyVoucher(existing.items)) {
        throw Object.assign(new Error("這張單已經入帳，修改要送修改申請，審核通過才會改"), { status: 400 });
      }
      // 這裡只會改「說明」，不動金額與分錄，歷史收款單也可以改（而且不受關帳日限制）
      if (!isLegacyVoucher(existing.items)) await assertPeriodOpen(tx, existing.voucherDate, "修改傳票");
      const [updated] = await tx.update(vouchersTable)
        .set({ description: parsed.data.description })
        .where(eq(vouchersTable.id, params.data.id))
        .returning();
      return updated || null;
    });
    if (!voucher) { res.status(404).json({ error: "找不到傳票" }); return; }
    res.json(voucher);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "傳票更新失敗" });
  }
});

/**
 * 已確認的收付款單直接改歸屬專案、部門，可以一次改很多張（老闆 2026-12-04）。
 * 只改歸屬，不動金額、日期、科目，所以不用送審；分錄跟著改，部門／專案報表才會對。
 * 沒帶的欄位不動；帶 null 是清空。關帳月份的單不能改。每張單的 H 都會留一筆。
 */
router.post("/vouchers/batch-attribution", async (req, res): Promise<void> => {
  const ids: number[] = Array.from(new Set<number>((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0)));
  if (ids.length === 0) { res.status(400).json({ error: "請先選要修改的單據" }); return; }
  if (ids.length > 500) { res.status(400).json({ error: "一次最多改 500 張" }); return; }
  const refOf = (value: unknown): number | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : NaN;
  };
  const projectId = refOf(req.body?.projectId), departmentId = refOf(req.body?.departmentId);
  if (Number.isNaN(projectId) || Number.isNaN(departmentId)) { res.status(400).json({ error: "選擇的專案或部門不正確" }); return; }
  if (projectId === undefined && departmentId === undefined) { res.status(400).json({ error: "請選要改成哪個專案或部門" }); return; }
  try {
    const updated = await db.transaction(async (tx) => {
      if (projectId) {
        const [p] = await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.id, projectId));
        if (!p) throw new Error("找不到這個專案");
      }
      if (departmentId) {
        const [d] = await tx.select({ id: departmentsTable.id }).from(departmentsTable).where(eq(departmentsTable.id, departmentId));
        if (!d) throw new Error("找不到這個部門");
      }
      const rows = await tx.select().from(vouchersTable).where(inArray(vouchersTable.id, ids)).orderBy(vouchersTable.id).for("update");
      if (rows.length !== ids.length) throw new Error("選到的單據有些已經不存在，請重新整理後再試");
      const user = req.session?.user;
      let count = 0;
      for (const v of rows) {
        const next = {
          projectId: projectId === undefined ? v.projectId ?? null : projectId,
          departmentId: departmentId === undefined ? v.departmentId ?? null : departmentId,
        };
        if (next.projectId === (v.projectId ?? null) && next.departmentId === (v.departmentId ?? null)) continue;
        const entryId = v.journalEntryId ?? legacyVoucherJournalId(v.items);
        if (entryId) {
          const [e] = await tx.select({ entryDate: journalEntriesTable.entryDate }).from(journalEntriesTable).where(eq(journalEntriesTable.id, entryId));
          if (e) {
            try { await assertPeriodOpen(tx, e.entryDate, "修改單據的專案、部門"); }
            catch (err: any) { throw new Error(`${v.voucherNumber}：${err?.message || "這個月份已關帳"}`); }
            await tx.update(journalEntriesTable).set(next).where(eq(journalEntriesTable.id, entryId));
          }
        }
        await tx.update(vouchersTable).set(next).where(eq(vouchersTable.id, v.id));
        await tx.insert(auditLogsTable).values({
          action: "update", module: "Accounting", documentType: "vouchers", documentId: v.id, documentNumber: v.voucherNumber,
          userName: user?.username || "API",
          oldValues: { projectId: v.projectId ?? null, departmentId: v.departmentId ?? null }, newValues: { ...next, attribution: true },
          description: `修改 ${v.voucherNumber} 的專案、部門`,
        });
        count++;
      }
      return count;
    });
    res.json({ success: true, updated, unchanged: ids.length - updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "修改失敗" });
  }
});

/** 明細裡預收訂金指到的銷貨單 */
function depositOrderIdsOf(rawItems: unknown): number[] {
  const items: any[] = Array.isArray(rawItems) ? rawItems : [];
  return Array.from(new Set(items.filter(it => it?.asDeposit === true).map(it => Number(it?.salesOrderId)).filter(n => Number.isInteger(n) && n > 0)));
}

/**
 * 把一張收付款單的入帳退回去：原分錄每一行借貸對調開一筆沖銷分錄（原分錄標成已沖銷），
 * 取消它對發票的沖帳，重算受影響的發票。作廢、修改重做都用這一段。
 * 沖銷分錄編號 JE-V{單據id}-…；修改時中間帶 E{原分錄id}，刪除單據時才找得到舊的那幾筆。
 */
async function reverseVoucherPosting(tx: any, existing: typeof vouchersTable.$inferSelect, opts: { date: string; mode: "void" | "edit"; reason?: string }): Promise<number[]> {
  const id = existing.id;
  // 受影響的發票：直接沖這張傳票的，加上明細指到的訂單底下的
  const settlements = await tx.select({ invoiceId: invoiceSettlementsTable.invoiceId })
    .from(invoiceSettlementsTable).where(eq(invoiceSettlementsTable.voucherId, id));
  const affected = settlements.map((s: any) => Number(s.invoiceId));
  const items: any[] = Array.isArray(existing.items) ? (existing.items as any[]) : [];
  for (const kind of ["sales", "purchase"] as const) {
    const key = kind === "sales" ? "salesOrderId" : "purchaseOrderId";
    const orderIds = Array.from(new Set(items.map(it => Number(it?.[key])).filter(n => Number.isInteger(n) && n > 0)));
    if (orderIds.length > 0) affected.push(...(await orderInvoices(tx, kind, orderIds)).map(i => i.id));
  }

  // 沖銷分錄：原分錄每一行借貸對調
  if (existing.journalEntryId) {
    const [original] = await tx.select().from(journalEntriesTable).where(eq(journalEntriesTable.id, existing.journalEntryId));
    if (original) {
      const edit = opts.mode === "edit";
      // 摘要沿用原本的「對象｜摘要」，前面加「作廢」或「修改沖回」；單號在分錄編號（-V），不再寫進摘要
      const lineText = (text: unknown) => edit ? `修改沖回 ${typeof text === "string" ? text.trim() : ""}`.trim().slice(0, 200) : voidLineText(text);
      const lines = (Array.isArray(original.lines) ? (original.lines as any[]) : []).map(line => ({ ...line, debit: Number(line.credit) || 0, credit: Number(line.debit) || 0, description: lineText(line.description) }));
      await tx.insert(journalEntriesTable).values({
        entryNumber: `JE-V${id}-${edit ? `E${original.id}-` : ""}${String(Date.now()).slice(-6)}`,
        entryDate: opts.date,
        description: `${edit ? "修改沖回" : "作廢"} ${original.description || ""}${opts.reason ? `（${opts.reason}）` : ""}`.trim().slice(0, 300),
        totalDebit: original.totalCredit,
        totalCredit: original.totalDebit,
        status: "Posted",
        lines,
        projectId: original.projectId,
        departmentId: original.departmentId,
      });
      await tx.update(journalEntriesTable).set({ status: "Reversed" }).where(eq(journalEntriesTable.id, original.id));
    }
  }

  await tx.delete(invoiceSettlementsTable).where(eq(invoiceSettlementsTable.voucherId, id));
  // 發票要等單據狀態（作廢）或明細（修改）改好之後再由呼叫的地方重算，直接對訂單收付的金額才會算對
  return affected;
}

/**
 * 作廢傳票：傳票與原分錄都留著，另外開一張借貸相反的沖銷分錄，
 * 並取消它對發票、訂單的沖帳。帳上看得到「曾經收／付過、後來作廢」的完整過程。
 */
router.post("/vouchers/:id/void", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "傳票編號格式不正確" }); return; }
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 200) : "";
  try {
    const voided = await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(vouchersTable).where(eq(vouchersTable.id, id)).for("update");
      if (!existing) throw Object.assign(new Error("找不到傳票"), { status: 404 });
      if (isLegacyVoucher(existing.items)) throw Object.assign(new Error(LEGACY_VOUCHER_READONLY_MESSAGE), { status: 400 });
      if (existing.status === VOUCHER_VOIDED) throw new Error("這張傳票已經作廢");
      const voidDate = todayTaipei();
      await assertPeriodOpen(tx, voidDate, "作廢傳票");
      const affected = await reverseVoucherPosting(tx, existing, { date: voidDate, mode: "void", reason });
      const [updated] = await tx.update(vouchersTable).set({ status: VOUCHER_VOIDED }).where(eq(vouchersTable.id, id)).returning();
      await unlinkSubstituteVoucher(tx, id);
      // 作廢後，原本對到這張單的銀行明細要回到「未對帳」，才能重新開單或配對
      await tx.update(bankReconciliationEntriesTable).set({ matchedVoucherId: null, matchedJournalEntryId: null, matchStatus: "Unmatched" })
        .where(and(eq(bankReconciliationEntriesTable.matchedVoucherId, id), eq(bankReconciliationEntriesTable.matchStatus, "Matched")));
      if (affected.length > 0) await recomputeInvoices(tx, affected);
      // 作廢的是預收訂金時，已經轉去沖應收的部分要跟著調回來
      for (const orderId of depositOrderIdsOf(existing.items)) await syncSalesOrderDepositTransfer(tx, orderId);
      await tx.insert(activitiesTable).values({
        type: "update", title: "傳票作廢",
        description: `${existing.voucherNumber}${reason ? " - " + reason : ""}`, module: "Accounting",
      });
      return updated;
    });
    res.json(voided);
  } catch (err: any) {
    res.status(Number(err?.status) || 400).json({ error: err?.status ? err.message : friendlyCaughtError(err, "傳票作廢失敗，請稍後再試") });
  }
});

/** 這張收款單、付款單的分錄：入帳那一筆、作廢或修改沖回的（JE-V{id}-），以及修改前被沖掉的舊分錄（沖回編號裡的 E{id}） */
async function voucherEntries(executor: any, v: { id: number; journalEntryId: number | null; items: unknown }) {
  const mainId = v.journalEntryId ?? legacyVoucherJournalId(v.items);
  const rows: any[] = await executor.select().from(journalEntriesTable)
    .where(sql`${journalEntriesTable.id} = ${mainId ?? 0} OR ${journalEntriesTable.entryNumber} LIKE ${`JE-V${v.id}-%`}`);
  const have = new Set(rows.map(r => r.id));
  const replaced = Array.from(new Set(rows.map(r => Number(/^JE-V\d+-E(\d+)-/.exec(String(r.entryNumber))?.[1])).filter(n => Number.isInteger(n) && n > 0 && !have.has(n))));
  if (replaced.length > 0) rows.push(...await executor.select().from(journalEntriesTable).where(inArray(journalEntriesTable.id, replaced)));
  return rows;
}

// 申請刪除已入帳、已作廢或 Ecount 搬來的收款單／付款單：核准後單據、分錄、沖帳一起刪（老闆 2026-11-16）
router.post("/vouchers/:id/delete-request", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "單據編號格式不正確" }); return; }
  try {
    const [v] = await db.select().from(vouchersTable).where(eq(vouchersTable.id, id));
    if (!v) throw Object.assign(new Error("找不到單據"), { status: 404 });
    await assertPeriodOpen(db, v.voucherDate, "刪除單據");
    const entries = await voucherEntries(db, v);
    for (const e of entries) await assertPeriodOpen(db, e.entryDate, "刪除單據的分錄");
    const user = req.session?.user;
    const { changeRequest, autoApplied } = await db.transaction(tx => submitChangeRequest(tx, {
      kind: "delete", targetType: "voucher", targetId: v.id, targetNumber: v.voucherNumber,
      title: `刪除 ${v.voucherNumber}（${Number(v.totalAmount).toLocaleString()} 元${entries.length > 0 ? `，連同分錄 ${entries.map((e: any) => e.entryNumber).join("、")}` : ""}）`,
      original: { voucherNumber: v.voucherNumber, voucherDate: v.voucherDate, totalAmount: v.totalAmount, description: v.description, status: v.status, entries: entries.map((e: any) => e.entryNumber) },
      reason: String(req.body?.reason ?? ""),
    }, { username: user?.username || "API", role: user?.role ?? null }));
    res.status(autoApplied ? 200 : 202).json(autoApplied ? { applied: true, requestNumber: changeRequest.requestNumber, message: autoApplied } : { pending: true, requestNumber: changeRequest.requestNumber });
  } catch (err: any) { res.status(Number(err?.status) || 400).json({ error: err?.message || "送出刪除申請失敗" }); }
});

/** Ecount 搬來的歷史單只能送審修改備註、專案、部門（它沒有自己的分錄可以重做） */
const voucherEditOf = (raw: any) => ({
  description: String(raw?.description ?? "").trim().slice(0, 500),
  projectId: raw?.projectId == null || raw.projectId === "" ? null : Number(raw.projectId) || null,
  departmentId: raw?.departmentId == null || raw.departmentId === "" ? null : Number(raw.departmentId) || null,
});

const idOrNull = (value: unknown): number | null => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
const moneyOrNull = (value: unknown): number | null => (value == null || value === "" || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100) / 100);

/** 一行明細只留重做分錄用得到的欄位，送審的內容和比對差異都用這個形狀 */
function editLineOf(raw: any) {
  const line: Record<string, unknown> = { description: String(raw?.description ?? "").trim().slice(0, 300), amount: moneyOrNull(raw?.amount) ?? 0 };
  const fee = moneyOrNull(raw?.fee);
  if (fee) line.fee = fee;
  for (const key of ["accountId", "invoiceId", "salesOrderId", "purchaseOrderId", "costOrderId"] as const) {
    const id = idOrNull(raw?.[key]);
    if (id) line[key] = id;
  }
  const rate = Number(raw?.exchangeRate);
  if (rate > 0) line.exchangeRate = rate;
  const tax = moneyOrNull(raw?.taxAmount);
  if (tax) line.taxAmount = tax;
  const invoiceNo = String(raw?.vendorInvoiceNumber ?? "").trim().toUpperCase().slice(0, 30);
  if (invoiceNo) line.vendorInvoiceNumber = invoiceNo;
  return line;
}

/**
 * 已入帳的收款單、付款單「整張修改」送審的內容（老闆 2026-11-26：每一格都可以改，要審核）。
 * 欄位跟新增時一樣；明細放在 lines，審批中心才會一行一行列出改了什麼。
 */
function fullVoucherEditOf(raw: any, voucherId: number) {
  const extra = raw?.extraFields && typeof raw.extraFields === "object" && !Array.isArray(raw.extraFields) ? raw.extraFields as Record<string, unknown> : null;
  return {
    full: true as const,
    voucherId,
    voucherDate: String(raw?.voucherDate ?? "").slice(0, 10),
    description: String(raw?.description ?? "").trim().slice(0, 500),
    customerId: idOrNull(raw?.customerId),
    supplierId: idOrNull(raw?.supplierId),
    employeeId: idOrNull(raw?.employeeId),
    teacherId: idOrNull(raw?.teacherId),
    cashAccountId: idOrNull(raw?.cashAccountId),
    projectId: idOrNull(raw?.projectId),
    departmentId: idOrNull(raw?.departmentId),
    feeAccountId: idOrNull(raw?.feeAccountId),
    actualCashAmount: moneyOrNull(raw?.actualCashAmount),
    templateId: idOrNull(raw?.templateId),
    extraFields: extra && Object.keys(extra).length > 0 ? extra : null,
    lines: (Array.isArray(raw?.items) ? raw.items : Array.isArray(raw?.lines) ? raw.lines : []).slice(0, 200).map(editLineOf),
  };
}
type FullVoucherEdit = ReturnType<typeof fullVoucherEditOf>;

/** 這張單現在用的收付款帳戶、手續費科目：從它的分錄找 */
async function voucherAccounts(executor: any, v: typeof vouchersTable.$inferSelect): Promise<{ cashAccountId: number | null; feeAccountId: number | null }> {
  if (!v.journalEntryId) return { cashAccountId: null, feeAccountId: null };
  const [entry] = await executor.select({ lines: journalEntriesTable.lines }).from(journalEntriesTable).where(eq(journalEntriesTable.id, v.journalEntryId));
  const lines: any[] = Array.isArray(entry?.lines) ? entry.lines : [];
  const cashIds = new Set((await listCashAccounts(executor)).map(a => a.id));
  const cash = lines.find(l => cashIds.has(Number(l?.accountId)));
  const hasFee = (Array.isArray(v.items) ? (v.items as any[]) : []).some(it => Number(it?.fee) > 0);
  const fee = hasFee ? lines.find(l => /手續費/.test(String(l?.accountName ?? "")) && !cashIds.has(Number(l?.accountId))) : null;
  return { cashAccountId: idOrNull(cash?.accountId), feeAccountId: idOrNull(fee?.accountId) };
}

/** 這張單現在的內容，用跟送審內容一樣的形狀（審批中心比對「改了什麼」用） */
async function voucherSnapshot(executor: any, v: typeof vouchersTable.$inferSelect): Promise<FullVoucherEdit> {
  const accounts = await voucherAccounts(executor, v);
  return fullVoucherEditOf({ ...v, ...accounts, items: v.items }, v.id);
}

/** 送審內容 → 新增傳票時的欄位 */
function voucherBodyOf(edit: FullVoucherEdit, v: typeof vouchersTable.$inferSelect) {
  const body: Record<string, unknown> = { voucherType: dbToType[v.voucherType] || v.voucherType, voucherDate: edit.voucherDate, items: edit.lines };
  for (const key of ["description", "customerId", "supplierId", "employeeId", "teacherId", "cashAccountId", "projectId", "departmentId", "feeAccountId", "actualCashAmount", "templateId", "extraFields"] as const) {
    const value = edit[key];
    if (value !== null && value !== "") body[key] = value;
  }
  return body;
}

/**
 * 整張修改：原分錄開一筆借貸相反的沖回分錄（記在原分錄的日期），取消原本的沖帳，
 * 再照新內容重新入帳。單號不變，新分錄編號是「單號-2」。整段在同一個交易裡，失敗就全部不算。
 */
async function applyFullVoucherEdit(tx: any, v: typeof vouchersTable.$inferSelect, edit: FullVoucherEdit) {
  if (isLegacyVoucher(v.items)) throw Object.assign(new Error("Ecount 搬來的歷史單只能改備註、專案、部門"), { status: 400 });
  if (v.status === VOUCHER_VOIDED) throw Object.assign(new Error("已作廢的單不能修改"), { status: 400 });
  if (v.voucherType !== "Receipt" && v.voucherType !== "Payment") throw Object.assign(new Error("只有收款單、付款單可以整張修改"), { status: 400 });
  await assertPeriodOpen(tx, v.voucherDate, "修改單據");
  let reverseDate = v.voucherDate;
  if (v.journalEntryId) {
    const [original] = await tx.select({ entryDate: journalEntriesTable.entryDate }).from(journalEntriesTable).where(eq(journalEntriesTable.id, v.journalEntryId));
    if (original) { await assertPeriodOpen(tx, original.entryDate, "沖回原分錄"); reverseDate = original.entryDate; }
  }
  const oldDeposits = depositOrderIdsOf(v.items);
  const affected = await reverseVoucherPosting(tx, v, { date: reverseDate, mode: "edit" });
  // 先把舊明細拿掉再重算發票：直接對訂單收付的舊金額才不會還算在裡面
  await tx.update(vouchersTable).set({ items: [], journalEntryId: null }).where(eq(vouchersTable.id, v.id));
  if (affected.length > 0) await recomputeInvoices(tx, affected);
  const updated = await postVoucher(tx, voucherBodyOf(edit, v), v);
  if (affected.length > 0) await recomputeInvoices(tx, affected);
  for (const orderId of new Set([...oldDeposits, ...depositOrderIdsOf(updated.items)])) await syncSalesOrderDepositTransfer(tx, orderId);
  return updated;
}

/** 送審前先照新內容試做一次（不存），金額超過未收、科目不對這類問題當場就說，不用等審核才失敗 */
const DRY_RUN = new Error("dry-run");
async function tryFullVoucherEdit(edit: FullVoucherEdit) {
  try {
    await db.transaction(async (tx) => {
      const [v] = await tx.select().from(vouchersTable).where(eq(vouchersTable.id, edit.voucherId)).for("update");
      if (!v) throw Object.assign(new Error("找不到單據"), { status: 404 });
      await applyFullVoucherEdit(tx, v, edit);
      throw DRY_RUN;
    });
  } catch (err) { if (err !== DRY_RUN) throw err; }
}

/** 修改視窗要帶出的資料：收付款帳戶、手續費科目，和這張單沖的發票、訂單（已經被這張收掉的金額要算回可收） */
router.get("/vouchers/:id/edit-source", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "單據編號格式不正確" }); return; }
  try {
    const [v] = await db.select().from(vouchersTable).where(eq(vouchersTable.id, id));
    if (!v) { res.status(404).json({ error: "找不到單據" }); return; }
    const accounts = await voucherAccounts(db, v);
    const items: any[] = Array.isArray(v.items) ? (v.items as any[]) : [];
    const counted = v.status !== VOUCHER_VOIDED;
    const sumBy = (key: string, docId: number) => counted ? roundMoney(items.filter(it => Number(it?.[key]) === docId).reduce((sum, it) => sum + (Number(it?.amount) || 0), 0)) : 0;
    const invoiceIds = Array.from(new Set(items.map(it => Number(it?.invoiceId)).filter(n => Number.isInteger(n) && n > 0)));
    const invoices = invoiceIds.length > 0
      ? (await db.select().from(invoicesTable).where(inArray(invoicesTable.id, invoiceIds))).map((inv: any) => ({
        id: inv.id, invoiceNumber: inv.invoiceNumber, currency: inv.currency, exchangeRate: inv.exchangeRate, totalAmount: inv.totalAmount,
        outstandingAmount: roundMoney(Number(inv.outstandingAmount) + sumBy("invoiceId", inv.id)),
      }))
      : [];
    const isReceipt = v.voucherType === "Receipt";
    const orderKey = isReceipt ? "salesOrderId" : "purchaseOrderId";
    const orderIds = Array.from(new Set(items.map(it => Number(it?.[orderKey])).filter(n => Number.isInteger(n) && n > 0)));
    let orders: any[] = [];
    if (orderIds.length > 0) {
      const rows: any[] = isReceipt
        ? await db.select().from(salesOrdersTable).where(inArray(salesOrdersTable.id, orderIds))
        : await db.select().from(purchaseOrdersTable).where(inArray(purchaseOrdersTable.id, orderIds));
      const summaries = await orderPaymentSummaries(db, isReceipt ? "sales" : "purchase", orderIds);
      orders = rows.map(o => {
        const rate = !isReceipt && o.currency && o.currency !== "TWD" ? (Number(o.exchangeRate) || 1) : 1;
        const open = orderOutstanding(roundMoney(Number(o.totalAmount) * rate), summaries.get(o.id));
        return { id: o.id, orderNumber: o.orderNumber, status: o.status, outstandingAmount: roundMoney(open + sumBy(orderKey, o.id)) };
      });
    }
    // 成本算到哪張銷貨單（付款單）：畫面要顯示單號
    const costIds = Array.from(new Set(items.map(it => Number(it?.costOrderId)).filter(n => Number.isInteger(n) && n > 0)));
    const costOrders = costIds.length > 0
      ? await db.select({ id: salesOrdersTable.id, orderNumber: salesOrdersTable.orderNumber, label: salesOrdersTable.label, projectId: salesOrdersTable.projectId }).from(salesOrdersTable).where(inArray(salesOrdersTable.id, costIds))
      : [];
    res.json({ ...accounts, invoices, orders, costOrders });
  } catch (err: any) { res.status(400).json({ error: friendlyCaughtError(err, "讀取單據內容失敗") }); }
});

router.post("/vouchers/:id/edit-request", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "單據編號格式不正確" }); return; }
  try {
    const [v] = await db.select().from(vouchersTable).where(eq(vouchersTable.id, id));
    if (!v) throw Object.assign(new Error("找不到單據"), { status: 404 });
    let next: Record<string, unknown>, before: Record<string, unknown>;
    if (req.body?.full === true) {
      next = fullVoucherEditOf(req.body, v.id);
      before = await voucherSnapshot(db, v);
      if (JSON.stringify(next) === JSON.stringify(before)) throw new Error("內容沒有變更");
      await tryFullVoucherEdit(next as FullVoucherEdit);
    } else {
      next = voucherEditOf(req.body);
      before = { description: v.description || "", projectId: v.projectId ?? null, departmentId: v.departmentId ?? null };
      if (JSON.stringify(next) === JSON.stringify(before)) throw new Error("內容沒有變更");
    }
    const user = req.session?.user;
    const { changeRequest, autoApplied } = await db.transaction(tx => submitChangeRequest(tx, {
      kind: "edit", targetType: "voucher", targetId: v.id, targetNumber: v.voucherNumber,
      title: `修改 ${v.voucherNumber}`, payload: next, original: before, reason: String(req.body?.reason ?? ""),
    }, { username: user?.username || "API", role: user?.role ?? null }));
    res.status(autoApplied ? 200 : 202).json(autoApplied ? { applied: true, requestNumber: changeRequest.requestNumber, message: autoApplied } : { pending: true, requestNumber: changeRequest.requestNumber });
  } catch (err: any) { res.status(Number(err?.status) || 400).json({ error: err?.message || "送出修改申請失敗" }); }
});

// 審核人直接改申請內容時，也先試做一次
registerPayloadCheck("voucher", "edit", async (payload) => {
  if ((payload as any)?.full !== true) return null;
  try { await tryFullVoucherEdit(fullVoucherEditOf(payload, Number((payload as any).voucherId))); return null; }
  catch (err: any) { return err?.message || "修改內容無法入帳"; }
});

registerChangeHandler("voucher", "edit", async (tx, cr) => {
  const [v] = await tx.select().from(vouchersTable).where(eq(vouchersTable.id, cr.targetId ?? 0)).for("update");
  if (!v) throw Object.assign(new Error("單據已經不在了"), { status: 400 });
  if ((cr.payload as any)?.full === true) {
    const updated = await applyFullVoucherEdit(tx, v, fullVoucherEditOf(cr.payload, v.id));
    const [entry] = updated.journalEntryId ? await tx.select({ entryNumber: journalEntriesTable.entryNumber }).from(journalEntriesTable).where(eq(journalEntriesTable.id, updated.journalEntryId)) : [];
    return `已修改 ${v.voucherNumber}：原分錄已沖回${entry ? `，新分錄 ${entry.entryNumber}` : ""}`;
  }
  const next = voucherEditOf(cr.payload);
  // 專案、部門會影響部門／專案損益，分錄要跟著改；Ecount 搬來的分錄也一起
  const entryId = v.journalEntryId ?? legacyVoucherJournalId(v.items);
  if (entryId && (next.projectId !== v.projectId || next.departmentId !== v.departmentId)) {
    const [e] = await tx.select({ entryDate: journalEntriesTable.entryDate }).from(journalEntriesTable).where(eq(journalEntriesTable.id, entryId));
    if (e) await assertPeriodOpen(tx, e.entryDate, "修改單據的專案、部門");
    await tx.update(journalEntriesTable).set({ projectId: next.projectId, departmentId: next.departmentId }).where(eq(journalEntriesTable.id, entryId));
  }
  await tx.update(vouchersTable).set(next).where(eq(vouchersTable.id, v.id));
  return `已修改 ${v.voucherNumber}`;
});

registerChangeHandler("voucher", "delete", async (tx, cr) => {
  const [existing] = await tx.select().from(vouchersTable).where(eq(vouchersTable.id, cr.targetId ?? 0)).for("update");
  if (!existing) return "單據已經不在了";
  await assertPeriodOpen(tx, existing.voucherDate, "刪除單據");
  const entries = await voucherEntries(tx, existing);
  for (const e of entries) await assertPeriodOpen(tx, e.entryDate, "刪除單據的分錄");
  const settlements = await tx.select({ invoiceId: invoiceSettlementsTable.invoiceId }).from(invoiceSettlementsTable).where(eq(invoiceSettlementsTable.voucherId, existing.id));
  const affected = settlements.map((s: any) => Number(s.invoiceId));
  const items: any[] = Array.isArray(existing.items) ? (existing.items as any[]) : [];
  for (const kind of ["sales", "purchase"] as const) {
    const key = kind === "sales" ? "salesOrderId" : "purchaseOrderId";
    const orderIds = Array.from(new Set(items.map(it => Number(it?.[key])).filter(n => Number.isInteger(n) && n > 0)));
    if (orderIds.length > 0) affected.push(...(await orderInvoices(tx, kind, orderIds)).map(i => i.id));
  }
  await tx.delete(vouchersTable).where(eq(vouchersTable.id, existing.id));
  for (const e of entries) await tx.delete(journalEntriesTable).where(eq(journalEntriesTable.id, e.id));
  if (affected.length > 0) await recomputeInvoices(tx, affected);
  const depositOrderIds = Array.from(new Set(items.filter(it => it?.asDeposit === true).map(it => Number(it?.salesOrderId)).filter(n => Number.isInteger(n) && n > 0)));
  for (const orderId of depositOrderIds) await syncSalesOrderDepositTransfer(tx, orderId);
  return `已刪除 ${existing.voucherNumber}${entries.length > 0 ? `，分錄 ${entries.map((e: any) => e.entryNumber).join("、")}` : ""}`;
});

router.delete("/vouchers/:id", async (req, res): Promise<void> => {
  const params = DeleteVoucherParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: friendlyValidationError(params.error) }); return; }
  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(vouchersTable).where(eq(vouchersTable.id, params.data.id));
      if (!existing) throw new Error("Voucher not found");
      if (isLegacyVoucher(existing.items)) throw Object.assign(new Error(LEGACY_VOUCHER_READONLY_MESSAGE), { status: 400 });
      // 已入帳（有分錄）或已作廢的傳票是交易紀錄，只能作廢、不能刪除
      if (existing.journalEntryId || existing.status === VOUCHER_VOIDED) {
        throw Object.assign(new Error("已入帳的傳票不能刪除，請改用「作廢」，系統會自動開沖銷分錄並保留紀錄"), { status: 400 });
      }
      await assertPeriodOpen(tx, existing.voucherDate, "刪除傳票");
      const settlements = await tx.select({ invoiceId: invoiceSettlementsTable.invoiceId })
        .from(invoiceSettlementsTable)
        .where(eq(invoiceSettlementsTable.voucherId, params.data.id));
      const affected = settlements.map((s: any) => Number(s.invoiceId));
      const existingItems: any[] = Array.isArray(existing.items) ? (existing.items as any[]) : [];
      for (const kind of ["sales", "purchase"] as const) {
        const key = kind === "sales" ? "salesOrderId" : "purchaseOrderId";
        const orderIds = Array.from(new Set(existingItems.map(it => Number(it?.[key])).filter(id => Number.isInteger(id) && id > 0)));
        if (orderIds.length > 0) affected.push(...(await orderInvoices(tx, kind, orderIds)).map(i => i.id));
      }
      const [voucher] = await tx.delete(vouchersTable).where(eq(vouchersTable.id, params.data.id)).returning();
      if (!voucher) throw new Error("Voucher not found");
      // 同步刪除建立傳票時自動產生的分錄，避免總帳殘留
      if (voucher.journalEntryId) {
        await tx.delete(journalEntriesTable).where(eq(journalEntriesTable.id, voucher.journalEntryId));
      }
      // settlements 因 onDelete cascade 已被刪除，重算受影響發票
      if (affected.length > 0) await recomputeInvoices(tx, affected);
    });
    res.sendStatus(204);
  } catch (err: any) {
    if (err.message === "Voucher not found") res.status(404).json({ error: "找不到傳票" });
    else if (err?.status === 400) res.status(400).json({ error: err.message });
    else res.status(500).json({ error: friendlyCaughtError(err, "傳票刪除失敗，請稍後再試") });
  }
});

export default router;
