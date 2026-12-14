import { Router, type IRouter } from "express";
import { asc, eq, inArray } from "drizzle-orm";
import { db, bankPayerAccountsTable, serviceFeesTable, serviceFeePaymentsTable, paymentRequestsTable, suppliersTable, teachersTable, employeesTable, salarySlipsTable, activitiesTable } from "@workspace/erp-db";
import { requireAuth, requireRole } from "../middleware/require-auth";
import { isRealDate } from "../lib/cash-accounts";
import { bankBatchFile, buildBankBatch, employeeBankFields, payerProblem, toHalfWidth, type BankBatchItem, type BankBatchOptions, type BankBatchProblem } from "../lib/bank-batch";

/**
 * 網銀整批付款檔：把勾選的服務費、付款申請、薪資單整理成國泰世華整批付款的上傳檔。
 * 這裡只產生檔案，不會把單據改成已付款——錢真的匯出去之後，再回各自的頁面按付款。
 */
const router: IRouter = Router();

// ───────── 員工的薪資匯款帳戶（人資或財務才看得到、改得到；一般員工清單不會帶這些欄位） ─────────
const EMPLOYEE_BANK_ROLES = ["owner", "admin", "hr_admin", "finance_admin", "accountant"] as const;
const employeeBankView = (e: { bankName: string | null; bankCode: string | null; bankAccountNumber: string | null; bankAccountName: string | null }) =>
  ({ bankName: e.bankName || "", bankCode: e.bankCode || "", bankAccountNumber: e.bankAccountNumber || "", bankAccountName: e.bankAccountName || "" });

router.get("/employee-bank/:id", requireAuth, requireRole(...EMPLOYEE_BANK_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "員工編號格式不正確" }); return; }
  const [row] = await db.select({ bankName: employeesTable.bankName, bankCode: employeesTable.bankCode, bankAccountNumber: employeesTable.bankAccountNumber, bankAccountName: employeesTable.bankAccountName })
    .from(employeesTable).where(eq(employeesTable.id, id));
  if (!row) { res.status(404).json({ error: "找不到這位員工" }); return; }
  res.json(employeeBankView(row));
});

router.put("/employee-bank/:id", requireAuth, requireRole(...EMPLOYEE_BANK_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "員工編號格式不正確" }); return; }
  const fields = employeeBankFields(req.body);
  if (typeof fields === "string") { res.status(400).json({ error: fields }); return; }
  const [row] = await db.update(employeesTable).set(fields).where(eq(employeesTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "找不到這位員工" }); return; }
  await db.insert(activitiesTable).values({ type: "update", title: "修改員工薪資匯款帳戶", description: `${row.employeeId} ${row.lastName}${row.firstName}（${req.session?.user?.username || "系統"}）`, module: "HR" });
  res.json(employeeBankView(row));
});

router.use("/bank-batch", requireAuth, requireRole("owner", "admin", "hr_admin", "finance_admin", "accountant"));

type Kind = "service-fees" | "payment-requests" | "salary-slips";
const KIND_LABEL: Record<Kind, string> = { "service-fees": "服務費", "payment-requests": "付款申請", "salary-slips": "薪資單" };
/** 人資只處理人的錢（薪資、服務費）；付給廠商的付款申請、公司付款帳戶的設定只有財務可以 */
function forbidden(req: any, kind?: Kind): boolean {
  const role = req.session?.user?.role;
  return role === "hr_admin" && kind !== "salary-slips" && kind !== "service-fees";
}
const digits = (v: unknown) => toHalfWidth(String(v ?? "")).replace(/[\s-]/g, "");
const maskAccount = (v: string) => (v.length <= 5 ? v : "*".repeat(v.length - 5) + v.slice(-5));

function readRequest(body: any): { kind: Kind; ids: number[]; opts: BankBatchOptions } | string {
  const kind = body?.kind;
  if (kind !== "service-fees" && kind !== "payment-requests" && kind !== "salary-slips") return "不知道要匯出哪一種單";
  const ids: number[] = Array.isArray(body?.ids) ? Array.from(new Set<number>(body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))) : [];
  if (ids.length === 0) return "請先勾選要付款的單";
  if (ids.length > 2000) return "一次最多 2000 筆";
  return { kind, ids, opts: { feeMode: body?.feeMode === "13" ? "13" : "15", notify: body?.notify === true, merge: body?.merge === true } };
}

/** 服務費：只拿還沒付的部分（分次匯款的算還沒匯的那幾筆） */
async function serviceFeeItems(ids: number[]): Promise<{ items: BankBatchItem[]; skipped: BankBatchProblem[] }> {
  const fees = await db.select().from(serviceFeesTable).where(inArray(serviceFeesTable.id, ids)).orderBy(asc(serviceFeesTable.id));
  const parts = fees.length ? await db.select().from(serviceFeePaymentsTable).where(inArray(serviceFeePaymentsTable.serviceFeeId, fees.map(f => f.id))) : [];
  const teacherIds = fees.filter(f => f.payeeType === "teacher" && f.teacherId).map(f => f.teacherId!);
  const supplierIds = fees.filter(f => f.payeeType === "supplier" && f.supplierId).map(f => f.supplierId!);
  const teachers = teacherIds.length ? await db.select().from(teachersTable).where(inArray(teachersTable.id, teacherIds)) : [];
  const suppliers = supplierIds.length ? await db.select().from(suppliersTable).where(inArray(suppliersTable.id, supplierIds)) : [];
  const employeeIds = fees.filter(f => f.payeeType === "employee" && f.employeeId).map(f => f.employeeId!);
  const employees = employeeIds.length ? await db.select().from(employeesTable).where(inArray(employeesTable.id, employeeIds)) : [];
  const teacherOf = new Map(teachers.map(t => [t.id, t]));
  const supplierOf = new Map(suppliers.map(s => [s.id, s]));
  const employeeOf = new Map(employees.map(e => [e.id, e]));
  const items: BankBatchItem[] = [];
  const skipped: BankBatchProblem[] = [];
  for (const fee of fees) {
    const own = parts.filter(p => p.serviceFeeId === fee.id && p.status !== "Cancelled");
    const unpaid = own.length > 0 ? own.filter(p => p.status === "Planned").reduce((sum, p) => sum + Number(p.amount), 0) : Number(fee.netAmount);
    const skip = (reason: string) => skipped.push({ ref: fee.feeNumber, payeeName: fee.payeeName, amount: unpaid, reasons: [reason] });
    if (fee.status !== "Confirmed") { skip(fee.status === "Paid" ? "已經付款了" : "已經作廢"); continue; }
    const base = { ref: fee.feeNumber, amount: unpaid, memo: fee.feeNumber };
    if (fee.payeeType === "teacher") {
      const t = fee.teacherId ? teacherOf.get(fee.teacherId) : undefined;
      if (!t) { skip("找不到這位講師的資料"); continue; }
      items.push({ ...base, payeeName: t.bankAccountName || t.name, bankCode: t.bankCode, accountNumber: t.bankAccountNumber, taxId: t.idNumber, email: t.email });
    } else if (fee.payeeType === "supplier") {
      const s = fee.supplierId ? supplierOf.get(fee.supplierId) : undefined;
      if (!s) { skip("找不到這家供應商的資料"); continue; }
      items.push({ ...base, payeeName: s.name, bankCode: s.bankCode, accountNumber: s.bankAccountNumber, taxId: s.taxId, email: s.email });
    } else {
      const e = fee.employeeId ? employeeOf.get(fee.employeeId) : undefined;
      if (!e) { skip("找不到這位員工的資料"); continue; }
      items.push({ ...base, payeeName: e.bankAccountName || `${e.lastName}${e.firstName}`, bankCode: e.bankCode, accountNumber: e.bankAccountNumber, email: e.email });
    }
  }
  return { items, skipped };
}

/** 付款申請：只拿已核准、付給供應商的 */
async function paymentRequestItems(ids: number[]): Promise<{ items: BankBatchItem[]; skipped: BankBatchProblem[] }> {
  const requests = await db.select().from(paymentRequestsTable).where(inArray(paymentRequestsTable.id, ids)).orderBy(asc(paymentRequestsTable.id));
  const supplierIds = requests.filter(r => r.supplierId).map(r => r.supplierId!);
  const suppliers = supplierIds.length ? await db.select().from(suppliersTable).where(inArray(suppliersTable.id, supplierIds)) : [];
  const supplierOf = new Map(suppliers.map(s => [s.id, s]));
  const items: BankBatchItem[] = [];
  const skipped: BankBatchProblem[] = [];
  const STATUS_REASON: Record<string, string> = { Draft: "還沒送審", Pending: "還沒核准", Rejected: "已被駁回", Paid: "已經付款了", Cancelled: "已取消", Voided: "已作廢" };
  for (const r of requests) {
    const s = r.supplierId ? supplierOf.get(r.supplierId) : undefined;
    const skip = (reason: string) => skipped.push({ ref: r.requestNumber, payeeName: s?.name || "", amount: Number(r.amount), reasons: [reason] });
    if (r.partyType !== "Supplier") { skip("這張是向客戶收款，不用匯款"); continue; }
    if (r.status !== "Approved") { skip(STATUS_REASON[r.status] || "狀態不是已核准"); continue; }
    if (!s) { skip("找不到這家供應商的資料"); continue; }
    items.push({ ref: r.requestNumber, amount: Number(r.amount), memo: r.requestNumber, payeeName: s.name, bankCode: s.bankCode, accountNumber: s.bankAccountNumber, taxId: s.taxId, email: s.email });
  }
  return { items, skipped };
}

/** 薪資單：只拿已確認、還沒發放的，金額是實發薪資 */
async function salarySlipItems(ids: number[]): Promise<{ items: BankBatchItem[]; skipped: BankBatchProblem[] }> {
  const slips = await db.select().from(salarySlipsTable).where(inArray(salarySlipsTable.id, ids)).orderBy(asc(salarySlipsTable.id));
  const employees = slips.length ? await db.select().from(employeesTable).where(inArray(employeesTable.id, slips.map(s => s.employeeId))) : [];
  const employeeOf = new Map(employees.map(e => [e.id, e]));
  const items: BankBatchItem[] = [];
  const skipped: BankBatchProblem[] = [];
  for (const slip of slips) {
    const e = employeeOf.get(slip.employeeId);
    const name = e ? `${e.lastName}${e.firstName}` : "";
    const ref = `${slip.year}/${String(slip.month).padStart(2, "0")} ${e?.employeeId || `#${slip.id}`}`;
    const skip = (reason: string) => skipped.push({ ref, payeeName: name, amount: slip.netSalary, reasons: [reason] });
    if (slip.status === "draft") { skip("薪資單還沒確認"); continue; }
    if (slip.status !== "confirmed") { skip("已經發放了"); continue; }
    if (!e) { skip("找不到這位員工的資料"); continue; }
    items.push({ ref, amount: slip.netSalary, memo: `${slip.year}年${slip.month}月薪資`, payeeName: e.bankAccountName || name, bankCode: e.bankCode, accountNumber: e.bankAccountNumber, email: e.email });
  }
  return { items, skipped };
}

async function collect(kind: Kind, ids: number[], opts: BankBatchOptions) {
  const { items, skipped } = kind === "service-fees" ? await serviceFeeItems(ids) : kind === "salary-slips" ? await salarySlipItems(ids) : await paymentRequestItems(ids);
  const built = buildBankBatch(items, opts);
  return { rows: built.rows, total: built.total, problems: [...skipped, ...built.problems] };
}

// ───────── 公司付款帳戶 ─────────
const payerView = (p: typeof bankPayerAccountsTable.$inferSelect) => ({ id: p.id, label: p.label, bankCode: p.bankCode, accountNumberMasked: maskAccount(p.accountNumber), taxId: p.taxId, accountName: p.accountName });

router.get("/bank-batch/payers", async (_req, res): Promise<void> => {
  const rows = await db.select().from(bankPayerAccountsTable).orderBy(asc(bankPayerAccountsTable.id));
  res.json(rows.map(payerView));
});

router.post("/bank-batch/payers", async (req, res): Promise<void> => {
  if (forbidden(req)) { res.status(403).json({ error: "公司付款帳戶請由財務設定" }); return; }
  const body = req.body || {};
  const payer = { bankCode: digits(body.bankCode), accountNumber: digits(body.accountNumber), taxId: toHalfWidth(String(body.taxId ?? "")).toUpperCase(), accountName: toHalfWidth(String(body.accountName ?? "")) };
  const problem = payerProblem(payer);
  if (problem) { res.status(400).json({ error: problem }); return; }
  const label = String(body.label ?? "").trim().slice(0, 40) || `${payer.accountName}（尾號 ${payer.accountNumber.slice(-5)}）`;
  const [row] = await db.insert(bankPayerAccountsTable).values({ ...payer, label }).returning();
  await db.insert(activitiesTable).values({ type: "create", title: "新增網銀付款帳戶", description: `${label}（尾號 ${payer.accountNumber.slice(-5)}）`, module: "Accounting" });
  res.status(201).json(payerView(row));
});

router.delete("/bank-batch/payers/:id", async (req, res): Promise<void> => {
  if (forbidden(req)) { res.status(403).json({ error: "公司付款帳戶請由財務設定" }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "編號格式不正確" }); return; }
  const [row] = await db.delete(bankPayerAccountsTable).where(eq(bankPayerAccountsTable.id, id)).returning();
  if (row) await db.insert(activitiesTable).values({ type: "delete", title: "刪除網銀付款帳戶", description: row.label, module: "Accounting" });
  res.status(204).end();
});

// ───────── 預覽與下載 ─────────
/** 先看：哪些會進檔案、哪些資料不齊。帳號只顯示末 5 碼 */
router.post("/bank-batch/preview", async (req, res): Promise<void> => {
  const parsed = readRequest(req.body);
  if (typeof parsed === "string") { res.status(400).json({ error: parsed }); return; }
  if (forbidden(req, parsed.kind)) { res.status(403).json({ error: "付款申請的網銀檔請由財務匯出" }); return; }
  const { rows, problems, total } = await collect(parsed.kind, parsed.ids, parsed.opts);
  res.json({
    rows: rows.map(r => ({ refs: r.refs, bankCode: r.bankCode, accountNumberMasked: maskAccount(r.accountNumber), name: r.name, amount: r.amount, notify: r.notify === "1", memo: r.memo })),
    problems, total,
  });
});

/** 下載上傳檔（Big5 文字檔）。不改任何單據的狀態 */
router.post("/bank-batch/file", async (req, res): Promise<void> => {
  const parsed = readRequest(req.body);
  if (typeof parsed === "string") { res.status(400).json({ error: parsed }); return; }
  if (forbidden(req, parsed.kind)) { res.status(403).json({ error: "付款申請的網銀檔請由財務匯出" }); return; }
  const payDate = String(req.body?.payDate ?? "");
  if (!isRealDate(payDate)) { res.status(400).json({ error: "請選預定交易日期" }); return; }
  const payerId = Number(req.body?.payerId);
  const [payer] = Number.isInteger(payerId) && payerId > 0 ? await db.select().from(bankPayerAccountsTable).where(eq(bankPayerAccountsTable.id, payerId)) : [];
  if (!payer) { res.status(400).json({ error: "請先選公司的付款帳戶" }); return; }
  const { rows, total } = await collect(parsed.kind, parsed.ids, parsed.opts);
  let file: Buffer;
  try { file = bankBatchFile(payer, rows, payDate.replace(/-/g, "")); }
  catch (err: any) { res.status(400).json({ error: err?.message || "沒辦法產生檔案" }); return; }
  await db.insert(activitiesTable).values({
    type: "export", title: "下載網銀整批付款檔", module: "Accounting",
    description: `${KIND_LABEL[parsed.kind]} ${rows.length} 筆匯款，合計 ${total}，預定 ${payDate}，付款帳戶 ${payer.label}（${req.session?.user?.username || "系統"}）`,
  });
  res.setHeader("Content-Type", "text/plain; charset=big5");
  res.setHeader("Content-Disposition", `attachment; filename="cathay-batch-${payDate.replace(/-/g, "")}.txt"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(file);
});

export default router;
