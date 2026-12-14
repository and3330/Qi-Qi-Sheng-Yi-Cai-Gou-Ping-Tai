import { Router, type IRouter } from "express";
import { eq, sql } from "drizzle-orm";
import { db, substituteRecordsTable, salesOrdersTable, teachersTable, activitiesTable } from "@workspace/erp-db";
import { requireAuth } from "../middleware/require-auth";
import { parseSubstituteInput, substituteStage, SUBSTITUTE_STAGE_LABEL, type SubstituteStage } from "../lib/substitute-stage";
import { loadIntegration, tenantIctaConfig } from "../lib/tenant-integrations";
import { ictaReplyProblem } from "../lib/icta-case";
import { substituteToIcta, substituteIctaResult, type SubstituteIctaSync } from "../lib/substitute-icta";
import { logger } from "../lib/logger";

/**
 * 代課代收代付（老闆 2026-12-07）。業務在銷貨單上登記「A 老師請 B 老師代課、代課費多少」；
 * 財務開收款單、付款單時連上這一筆。這裡提供登記、修改、刪除，以及給主管和財務看的清單。
 * 登入的人都可以看和登記；已經連到收付款單的紀錄不能改也不能刪（要先作廢那張單）。
 */
const router: IRouter = Router();
router.use("/substitute-records", requireAuth);

const positive = (value: unknown) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);

async function listRecords(filter: { salesOrderId?: number | null; teacherId?: number | null; id?: number | null }) {
  const result: any = await db.execute(sql`
    SELECT r.id, r.sales_order_id, r.original_teacher_id, r.substitute_teacher_id, r.class_date, r.amount, r.company_fee, r.note,
      r.receipt_voucher_id, r.payment_voucher_id, r.created_by, r.created_at, r.icta_sync,
      so.order_number, so.label AS order_label, (SELECT name FROM customers c WHERE c.id = so.customer_id) AS customer_name,
      ta.name AS original_teacher_name, tb.name AS substitute_teacher_name,
      rv.voucher_number AS receipt_number, rv.voucher_date AS receipt_date,
      pv.voucher_number AS payment_number, pv.voucher_date AS payment_date
    FROM substitute_records r
    LEFT JOIN sales_orders so ON so.id = r.sales_order_id
    LEFT JOIN teachers ta ON ta.id = r.original_teacher_id
    LEFT JOIN teachers tb ON tb.id = r.substitute_teacher_id
    LEFT JOIN vouchers rv ON rv.id = r.receipt_voucher_id
    LEFT JOIN vouchers pv ON pv.id = r.payment_voucher_id
    WHERE (${filter.salesOrderId ?? null}::int IS NULL OR r.sales_order_id = ${filter.salesOrderId ?? null}::int)
      AND (${filter.teacherId ?? null}::int IS NULL OR r.original_teacher_id = ${filter.teacherId ?? null}::int OR r.substitute_teacher_id = ${filter.teacherId ?? null}::int)
      AND (${filter.id ?? null}::int IS NULL OR r.id = ${filter.id ?? null}::int)
    ORDER BY r.class_date DESC, r.id DESC
    LIMIT 2000`);
  return (result.rows ?? result).map((r: any) => {
    const stage = substituteStage({ receiptVoucherId: r.receipt_voucher_id, paymentVoucherId: r.payment_voucher_id });
    return {
      id: Number(r.id), salesOrderId: Number(r.sales_order_id), orderNumber: r.order_number as string | null, orderLabel: r.order_label as string | null, customerName: r.customer_name as string | null,
      originalTeacherId: Number(r.original_teacher_id), originalTeacherName: String(r.original_teacher_name ?? ""),
      substituteTeacherId: Number(r.substitute_teacher_id), substituteTeacherName: String(r.substitute_teacher_name ?? ""),
      classDate: String(r.class_date), amount: Number(r.amount), companyFee: Number(r.company_fee), payoutAmount: Math.round((Number(r.amount) - Number(r.company_fee)) * 100) / 100, note: r.note as string | null,
      receiptVoucherId: r.receipt_voucher_id ? Number(r.receipt_voucher_id) : null, receiptNumber: r.receipt_number as string | null, receiptDate: r.receipt_date ? String(r.receipt_date).slice(0, 10) : null,
      paymentVoucherId: r.payment_voucher_id ? Number(r.payment_voucher_id) : null, paymentNumber: r.payment_number as string | null, paymentDate: r.payment_date ? String(r.payment_date).slice(0, 10) : null,
      ictaSync: (r.icta_sync ?? null) as SubstituteIctaSync | null,
      stage, stageLabel: SUBSTITUTE_STAGE_LABEL[stage], createdBy: r.created_by as string | null, createdAt: r.created_at,
    };
  });
}

router.get("/substitute-records", async (req, res): Promise<void> => {
  const records = await listRecords({ salesOrderId: positive(req.query.salesOrderId), teacherId: positive(req.query.teacherId) });
  const stage = String(req.query.stage ?? "");
  const shown = stage ? records.filter((r: any) => r.stage === stage) : records;
  const summary = (["waiting", "received", "paid_first", "done"] as SubstituteStage[]).map((key) => {
    const rows = records.filter((r: any) => r.stage === key);
    return { stage: key, label: SUBSTITUTE_STAGE_LABEL[key], count: rows.length, amount: Math.round(rows.reduce((sum: number, r: any) => sum + r.amount, 0) * 100) / 100 };
  });
  res.json({ records: shown, summary });
});

/**
 * 把一筆代課送到 ICTA PRO，結果記在這筆紀錄上。只有設定了 ICTA PRO 連線的公司才送（沒設定就什麼都不做）。
 * 送不出去不影響登記本身：原因記下來，畫面上可以按重送。
 */
async function syncToIcta(id: number): Promise<void> {
  const stored = await loadIntegration("icta_pro").catch(() => null);
  if (!stored?.secretCipher) return;
  const [record] = await db.select().from(substituteRecordsTable).where(eq(substituteRecordsTable.id, id));
  if (!record) return;
  const [order] = await db.select({ orderNumber: salesOrdersTable.orderNumber, caseTime: salesOrdersTable.caseTime, extraFields: salesOrdersTable.extraFields })
    .from(salesOrdersTable).where(eq(salesOrdersTable.id, record.salesOrderId));
  const teacher = async (teacherId: number) => (await db.select({ name: teachersTable.name, teacherId: teachersTable.teacherId }).from(teachersTable).where(eq(teachersTable.id, teacherId)))[0] ?? null;
  const built = substituteToIcta(record, order ?? null, await teacher(record.originalTeacherId), await teacher(record.substituteTeacherId));
  const now = new Date().toISOString();
  let result: SubstituteIctaSync;
  if (!built.ok) result = { status: "skipped", message: built.reason, at: now };
  else {
    try {
      const { baseUrl, apiKey } = await tenantIctaConfig();
      const response = await fetch(`${baseUrl}/api/partner/erp/substitutes`, {
        method: "POST", signal: AbortSignal.timeout(15_000),
        headers: { "X-API-Key": apiKey, "Content-Type": "application/json" }, body: JSON.stringify(built.payload),
      });
      const data: any = await response.json().catch(() => null);
      if (ictaReplyProblem(response.headers.get("content-type"), data, false)) result = { status: "failed", message: "講師平台還沒更新到能接收代課登記的版本，請先請講師平台發布更新後再按重送", at: now };
      else if (!response.ok) result = { status: "failed", message: `講師平台回覆：${String(data?.error || `代碼 ${response.status}`).slice(0, 200)}`, at: now };
      else result = substituteIctaResult(data, now);
    } catch (err: any) {
      logger.warn({ reason: err?.name }, "icta substitute request failed");
      result = { status: "failed", message: err?.message?.includes("講師平台") ? err.message : "連不上講師平台（ICTA PRO），請稍後按重送", at: now };
    }
  }
  await db.update(substituteRecordsTable).set({ ictaSync: result }).where(eq(substituteRecordsTable.id, id));
}

async function assertTargets(value: { salesOrderId: number; originalTeacherId: number; substituteTeacherId: number }) {
  const [order] = await db.select({ id: salesOrdersTable.id, status: salesOrdersTable.status }).from(salesOrdersTable).where(eq(salesOrdersTable.id, value.salesOrderId));
  if (!order) throw new Error("找不到這張銷貨單");
  for (const id of [value.originalTeacherId, value.substituteTeacherId]) {
    const [teacher] = await db.select({ id: teachersTable.id }).from(teachersTable).where(eq(teachersTable.id, id));
    if (!teacher) throw new Error("找不到老師，請重新選一次");
  }
}

router.post("/substitute-records", async (req, res): Promise<void> => {
  const parsed = parseSubstituteInput(req.body);
  if ("error" in parsed) { res.status(400).json({ error: parsed.error }); return; }
  try {
    await assertTargets(parsed.value);
    const username = String((req as any).session?.user?.username || "API");
    const [row] = await db.insert(substituteRecordsTable).values({ ...parsed.value, amount: String(parsed.value.amount), companyFee: String(parsed.value.companyFee), createdBy: username }).returning();
    await db.insert(activitiesTable).values({ type: "create", title: "登記代課", description: `${username} 登記代課 ${parsed.value.classDate}・${parsed.value.amount}`, module: "Sales" });
    await syncToIcta(row.id).catch((err) => logger.warn({ reason: err?.name }, "icta substitute sync failed"));
    res.status(201).json((await listRecords({ id: row.id }))[0]);
  } catch (err: any) { res.status(400).json({ error: err?.message || "登記失敗" }); }
});

/** 重送到 ICTA PRO（第一次沒送成功、或後來才把銷貨單送件時用）。對方認得同一筆，不會重複通知 */
router.post("/substitute-records/:id/icta-sync", async (req, res): Promise<void> => {
  const id = positive(req.params.id);
  if (!id) { res.status(400).json({ error: "編號不正確" }); return; }
  const [existing] = await db.select({ id: substituteRecordsTable.id }).from(substituteRecordsTable).where(eq(substituteRecordsTable.id, id));
  if (!existing) { res.status(404).json({ error: "找不到這筆代課紀錄" }); return; }
  const stored = await loadIntegration("icta_pro").catch(() => null);
  if (!stored?.secretCipher) { res.status(400).json({ error: "這家公司沒有設定講師平台（ICTA PRO）的連線" }); return; }
  await syncToIcta(id);
  res.json((await listRecords({ id }))[0]);
});

router.patch("/substitute-records/:id", async (req, res): Promise<void> => {
  const id = positive(req.params.id);
  if (!id) { res.status(400).json({ error: "編號不正確" }); return; }
  const [existing] = await db.select().from(substituteRecordsTable).where(eq(substituteRecordsTable.id, id));
  if (!existing) { res.status(404).json({ error: "找不到這筆代課紀錄" }); return; }
  if (existing.receiptVoucherId || existing.paymentVoucherId) { res.status(400).json({ error: "這筆代課已經連到收款單或付款單，不能再改。要改請先作廢那張單" }); return; }
  const parsed = parseSubstituteInput({ ...req.body, salesOrderId: existing.salesOrderId });
  if ("error" in parsed) { res.status(400).json({ error: parsed.error }); return; }
  try {
    await assertTargets(parsed.value);
    await db.update(substituteRecordsTable).set({ ...parsed.value, amount: String(parsed.value.amount), companyFee: String(parsed.value.companyFee) }).where(eq(substituteRecordsTable.id, id));
    res.json((await listRecords({ id }))[0]);
  } catch (err: any) { res.status(400).json({ error: err?.message || "修改失敗" }); }
});

router.delete("/substitute-records/:id", async (req, res): Promise<void> => {
  const id = positive(req.params.id);
  if (!id) { res.status(400).json({ error: "編號不正確" }); return; }
  const [existing] = await db.select().from(substituteRecordsTable).where(eq(substituteRecordsTable.id, id));
  if (!existing) { res.status(404).json({ error: "找不到這筆代課紀錄" }); return; }
  if (existing.receiptVoucherId || existing.paymentVoucherId) { res.status(400).json({ error: "這筆代課已經連到收款單或付款單，不能刪。要刪請先作廢那張單" }); return; }
  await db.delete(substituteRecordsTable).where(eq(substituteRecordsTable.id, id));
  res.status(204).send();
});

export default router;
