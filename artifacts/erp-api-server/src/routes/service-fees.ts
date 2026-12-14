import { Router, type IRouter } from "express";
import { and, desc, eq, gte, lte, ne, sql } from "drizzle-orm";
import { db, serviceFeesTable, serviceFeePaymentsTable, suppliersTable, teachersTable, employeesTable, salesOrdersTable, projectsTable, journalEntriesTable, salarySlipsTable, activitiesTable } from "@workspace/erp-db";
import { requireAuth, requireRole } from "../middleware/require-auth";
import { nextDocNumber } from "../lib/doc-number";
import { postAutoJournal, todayTaipei } from "../lib/inventory-journal";
import { bankFeeLines, cashLineAccount, isRealDate, parseBankFee } from "../lib/cash-accounts";
import { assertPeriodOpen } from "../lib/auto-journal";
import { registerChangeHandler, submitChangeRequest } from "../lib/change-requests";
import { accountingFieldsChanged, feeEditOf, type FeeEdit } from "../lib/service-fee-edit";
import { installmentJournalLines } from "../lib/service-fee-installments";
import { ensureInstallments, installmentsByFee } from "../lib/service-fee-payments";
import { INCOME_TYPES, withholdingFigures, serviceFeeProblem, suggestWithholding, summarizeAnnualFees, type FeeRow } from "../lib/service-fees";

const router: IRouter = Router();
// 服務費牽涉個人所得與薪資，只開放給人資、財務與管理員
router.use("/service-fees", requireAuth, requireRole("owner", "admin", "hr_admin", "finance_admin", "accountant"));

const numeric = (row: typeof serviceFeesTable.$inferSelect) => ({
  ...row,
  hours: row.hours == null ? null : Number(row.hours),
  rate: row.rate == null ? null : Number(row.rate),
  amount: Number(row.amount),
  withholdingTax: Number(row.withholdingTax),
  nhiSupplement: Number(row.nhiSupplement),
  netAmount: Number(row.netAmount),
});

const toFeeRow = (row: typeof serviceFeesTable.$inferSelect): FeeRow => ({
  payeeType: row.payeeType, teacherId: row.teacherId, employeeId: row.employeeId, supplierId: row.supplierId, payeeName: row.payeeName,
  incomeType: row.incomeType, amount: Number(row.amount), withholdingTax: Number(row.withholdingTax),
  nhiSupplement: Number(row.nhiSupplement), netAmount: Number(row.netAmount), status: row.status,
});

// 所得類別與試算用的門檻
router.get("/service-fees/rules", (_req, res): void => {
  res.json({ incomeTypes: INCOME_TYPES, defaults: withholdingFigures() });
});

// 試算代扣稅款與補充保費（畫面輸入金額時即時顯示）
router.get("/service-fees/suggest", (req, res): void => {
  const amount = Number(req.query.amount);
  const incomeType = String(req.query.incomeType || "50");
  const payeeType = req.query.payeeType === "employee" ? "employee" : req.query.payeeType === "supplier" ? "supplier" : "teacher";
  if (!Number.isFinite(amount) || amount <= 0 || !INCOME_TYPES[incomeType]) { res.status(400).json({ error: "金額或所得類別不正確" }); return; }
  res.json(suggestWithholding({ incomeType, amount, payeeType, date: typeof req.query.date === "string" ? req.query.date : null }));
});

/**
 * 年度所得彙總：這一年實際付給每個人、每種所得類別的總額與代扣金額。
 * 員工另外列出同年度已發放的薪資，方便把授課費與薪資合併申報。
 */
router.get("/service-fees/annual-summary", async (req, res): Promise<void> => {
  const year = Number(req.query.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) { res.status(400).json({ error: "年度格式不正確" }); return; }
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const [paidRows, unpaidRows, teachers, employees, suppliers, slips] = await Promise.all([
    db.select().from(serviceFeesTable).where(and(eq(serviceFeesTable.status, "Paid"), gte(serviceFeesTable.paidDate, from), lte(serviceFeesTable.paidDate, to))),
    db.select().from(serviceFeesTable).where(and(eq(serviceFeesTable.status, "Confirmed"), lte(serviceFeesTable.serviceDate, to))),
    db.select({ id: teachersTable.id, teacherId: teachersTable.teacherId, idNumber: teachersTable.idNumber, address: teachersTable.registeredAddress }).from(teachersTable),
    db.select({ id: employeesTable.id, employeeId: employeesTable.employeeId }).from(employeesTable),
    db.select({ id: suppliersTable.id, supplierCode: suppliersTable.supplierCode, taxId: suppliersTable.taxId, address: suppliersTable.address }).from(suppliersTable),
    db.select({
      employeeId: salarySlipsTable.employeeId,
      gross: sql<string>`COALESCE(SUM(${salarySlipsTable.grossSalary}), 0)`,
      count: sql<number>`count(*)::int`,
    }).from(salarySlipsTable).where(and(eq(salarySlipsTable.year, year), sql`lower(${salarySlipsTable.status}) = 'paid'`)).groupBy(salarySlipsTable.employeeId),
  ]);
  const teacherById = new Map(teachers.map(t => [t.id, t]));
  const employeeById = new Map(employees.map(e => [e.id, e]));
  const supplierById = new Map(suppliers.map(s => [s.id, s]));
  const salaryByEmployee = new Map(slips.map(s => [s.employeeId, { gross: Number(s.gross), count: s.count }]));
  const rows = summarizeAnnualFees(paidRows.map(toFeeRow), unpaidRows.map(toFeeRow)).map(item => {
    const teacher = item.payeeType === "teacher" && item.payeeId ? teacherById.get(item.payeeId) : undefined;
    const employee = item.payeeType === "employee" && item.payeeId ? employeeById.get(item.payeeId) : undefined;
    const supplier = item.payeeType === "supplier" && item.payeeId ? supplierById.get(item.payeeId) : undefined;
    const salary = employee ? salaryByEmployee.get(employee.id) : undefined;
    return {
      ...item,
      incomeTypeLabel: INCOME_TYPES[item.incomeType]?.label || item.incomeType,
      payeeCode: teacher?.teacherId || employee?.employeeId || supplier?.supplierCode || "",
      // 供應商的統一編號那一格：個人是身分證字號，公司是統編
      idNumber: teacher?.idNumber || supplier?.taxId || "",
      address: teacher?.address || supplier?.address || "",
      // 員工：同年度已發放的薪資，與授課費合計就是這個人全年從公司拿到的薪資所得
      salaryGross: item.incomeType === "50" && salary ? salary.gross : 0,
      salarySlipCount: item.incomeType === "50" && salary ? salary.count : 0,
    };
  });
  const sum = (key: "gross" | "withholdingTax" | "nhiSupplement" | "net" | "unpaid") => Math.round(rows.reduce((s, r) => s + r[key], 0) * 100) / 100;
  res.json({
    year, rows,
    totals: { gross: sum("gross"), withholdingTax: sum("withholdingTax"), nhiSupplement: sum("nhiSupplement"), net: sum("net"), unpaid: sum("unpaid") },
    missingIdNumber: rows.filter(r => (r.payeeType === "teacher" || r.payeeType === "supplier") && r.gross > 0 && !r.idNumber).map(r => r.payeeName),
  });
});

router.get("/service-fees", async (req, res): Promise<void> => {
  const conditions = [];
  if (isRealDate(req.query.from)) conditions.push(gte(serviceFeesTable.serviceDate, req.query.from));
  if (isRealDate(req.query.to)) conditions.push(lte(serviceFeesTable.serviceDate, req.query.to));
  if (req.query.salesOrderId) conditions.push(eq(serviceFeesTable.salesOrderId, Number(req.query.salesOrderId)));
  if (req.query.projectId) conditions.push(eq(serviceFeesTable.projectId, Number(req.query.projectId)));
  if (req.query.status) conditions.push(eq(serviceFeesTable.status, String(req.query.status)));
  const rows = await db.select({
    fee: serviceFeesTable,
    projectName: projectsTable.name,
    orderNumber: salesOrdersTable.orderNumber,
  }).from(serviceFeesTable)
    .leftJoin(projectsTable, eq(projectsTable.id, serviceFeesTable.projectId))
    .leftJoin(salesOrdersTable, eq(salesOrdersTable.id, serviceFeesTable.salesOrderId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(serviceFeesTable.serviceDate), desc(serviceFeesTable.id))
    .limit(1000);
  const installments = await installmentsByFee(db, rows.map(r => r.fee.id));
  res.json(rows.map(r => ({ ...numeric(r.fee), projectName: r.projectName, orderNumber: r.orderNumber, incomeTypeLabel: INCOME_TYPES[r.fee.incomeType]?.label || r.fee.incomeType, installments: installments.get(r.fee.id) ?? [] })));
});

/**
 * 登錄一筆服務費：立刻認列成本（借 勞務成本／貸 應付費用），歸到專案與部門。
 * 付款是另一個動作，付款時才扣稅款與補充保費。
 */
router.post("/service-fees", async (req, res): Promise<void> => {
  const body = req.body || {};
  const payeeType = body.payeeType === "employee" ? "employee" : body.payeeType === "teacher" ? "teacher" : body.payeeType === "supplier" ? "supplier" : null;
  if (!payeeType) { res.status(400).json({ error: "請選擇對象是外聘講師、供應商還是員工" }); return; }
  const payeeId = Number(payeeType === "teacher" ? body.teacherId : payeeType === "supplier" ? body.supplierId : body.employeeId);
  if (!Number.isInteger(payeeId) || payeeId <= 0) { res.status(400).json({ error: payeeType === "teacher" ? "請選擇講師" : payeeType === "supplier" ? "請選擇供應商" : "請選擇員工" }); return; }
  const projectId = Number(body.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0) { res.status(400).json({ error: "請選擇專案：每一筆支出都必須歸屬到專案" }); return; }
  if (!isRealDate(body.serviceDate)) { res.status(400).json({ error: "請填寫服務日期" }); return; }
  const incomeType = String(body.incomeType || "50");
  if (!INCOME_TYPES[incomeType]) { res.status(400).json({ error: "所得類別無效" }); return; }

  const hours = body.hours === undefined || body.hours === null || body.hours === "" ? null : Number(body.hours);
  const rate = body.rate === undefined || body.rate === null || body.rate === "" ? null : Number(body.rate);
  const amount = Math.round((Number(body.amount) || (hours && rate ? hours * rate : 0)) * 100) / 100;
  const suggestion = suggestWithholding({ incomeType, amount: amount > 0 ? amount : 0, payeeType, date: body.serviceDate });
  // 代扣金額可以手動覆寫（非居住者、同日多筆合併等情況算法不同）
  const withholdingTax = body.withholdingTax === undefined || body.withholdingTax === "" ? suggestion.withholdingTax : Math.round(Number(body.withholdingTax));
  const nhiSupplement = body.nhiSupplement === undefined || body.nhiSupplement === "" ? suggestion.nhiSupplement : Math.round(Number(body.nhiSupplement));
  const problem = serviceFeeProblem({ amount, withholdingTax, nhiSupplement, hours, rate });
  if (problem) { res.status(400).json({ error: problem }); return; }

  try {
    const created = await db.transaction(async (tx) => {
      let payeeName = "";
      let departmentId: number | null = body.departmentId ? Number(body.departmentId) : null;
      if (payeeType === "supplier") {
        const [supplier] = await tx.select().from(suppliersTable).where(eq(suppliersTable.id, payeeId));
        if (!supplier) throw new Error("找不到這家供應商");
        payeeName = supplier.name;
      } else if (payeeType === "teacher") {
        const [teacher] = await tx.select().from(teachersTable).where(eq(teachersTable.id, payeeId));
        if (!teacher) throw new Error("找不到這位講師");
        payeeName = teacher.name;
      } else {
        const [employee] = await tx.select().from(employeesTable).where(eq(employeesTable.id, payeeId));
        if (!employee) throw new Error("找不到這位員工");
        payeeName = `${employee.firstName}${employee.lastName}`;
        departmentId = departmentId ?? employee.departmentId ?? null;
      }
      const [project] = await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.id, projectId));
      if (!project) throw new Error("找不到這個專案");
      let salesOrderId: number | null = null;
      if (body.salesOrderId) {
        const [order] = await tx.select({ id: salesOrdersTable.id, status: salesOrdersTable.status, departmentId: salesOrdersTable.departmentId })
          .from(salesOrdersTable).where(eq(salesOrdersTable.id, Number(body.salesOrderId)));
        if (!order) throw new Error("找不到這張銷貨單");
        if (order.status === "Cancelled") throw new Error("這張銷貨單已取消，不能再登錄成本");
        salesOrderId = order.id;
        departmentId = departmentId ?? order.departmentId ?? null;
      }

      const feeNumber = await nextDocNumber(tx, "service_fees", "fee_number", "SF", () => `SF-${String(Date.now()).slice(-8)}`, body.serviceDate);
      const [fee] = await tx.insert(serviceFeesTable).values({
        feeNumber, payeeType, payeeName,
        teacherId: payeeType === "teacher" ? payeeId : null,
        supplierId: payeeType === "supplier" ? payeeId : null,
        employeeId: payeeType === "employee" ? payeeId : null,
        salesOrderId, projectId, departmentId,
        serviceDate: body.serviceDate,
        description: typeof body.description === "string" ? body.description.trim().slice(0, 500) || null : null,
        hours: hours == null ? null : String(hours), rate: rate == null ? null : String(rate),
        amount: String(amount), incomeType,
        withholdingTax: String(withholdingTax), nhiSupplement: String(nhiSupplement),
        netAmount: String(Math.round((amount - withholdingTax - nhiSupplement) * 100) / 100),
        createdBy: req.session?.user?.username || "api",
      }).returning();

      const je = await postAutoJournal(tx, {
        key: `SF${fee.id}`,
        entryDate: body.serviceDate,
        description: `自動分錄 - 服務費 ${feeNumber} ${payeeName}`,
        action: "登錄服務費",
        projectId, departmentId,
        lines: [
          { accountName: "勞務成本", debit: amount, credit: 0, description: `${feeNumber} ${payeeName} 服務費` },
          { accountName: "應付費用", debit: 0, credit: amount, description: `${feeNumber} 應付 ${payeeName}` },
        ],
      });
      const [updated] = await tx.update(serviceFeesTable).set({ journalEntryId: je?.id ?? null }).where(eq(serviceFeesTable.id, fee.id)).returning();
      // 實付超過單筆轉帳上限的，這時就排好分幾次匯、各是哪一天
      await ensureInstallments(tx, updated);
      await tx.insert(activitiesTable).values({ type: "create", title: "登錄服務費", description: `${feeNumber} ${payeeName} ${amount}`, module: "HR" });
      return updated;
    });
    res.status(201).json(numeric(created));
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "登錄失敗" });
  }
});

const PAY_ROLES = ["owner", "admin", "finance_admin", "accountant"] as const;

/** 付這筆服務費的下一筆匯款（沒有分次的就是整筆） */
async function payNext(tx: any, id: number, paidDate: string, cashAccountId: unknown, username: string, rawBankFee?: unknown) {
  // 銀行另外扣的手續費（公司負擔）；批量付款時是「每一筆」各多少
  const bankFee = parseBankFee(rawBankFee);
  const [fee] = await tx.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, id)).for("update");
  if (!fee) throw Object.assign(new Error("找不到這筆服務費"), { status: 404 });
  if (fee.status !== "Confirmed") throw new Error(fee.status === "Paid" ? "這筆已經付款" : "這筆已經作廢");
  const parts = await ensureInstallments(tx, fee);
  const next = parts.find(p => p.status === "Planned");
  if (!next) throw new Error("這筆服務費沒有待匯的款項");
  const cash = await cashLineAccount(tx, cashAccountId);
  const part = { seq: next.seq, amount: Number(next.amount), withholdingTax: Number(next.withholdingTax), nhiSupplement: Number(next.nhiSupplement) };
  const je = await postAutoJournal(tx, {
    key: next.seq === 1 ? `SFP${fee.id}` : `SFP${fee.id}-${next.seq}`,
    entryDate: paidDate,
    description: `自動分錄 - 支付服務費 ${fee.feeNumber} ${fee.payeeName}${parts.length > 1 ? `（第 ${next.seq}/${parts.length} 筆）` : ""}`,
    action: "支付服務費",
    projectId: fee.projectId, departmentId: fee.departmentId,
    lines: [...installmentJournalLines(fee, part, parts.length, cash), ...bankFeeLines(cash, bankFee, fee.feeNumber)],
  });
  await tx.update(serviceFeePaymentsTable).set({ status: "Paid", paidDate, journalEntryId: je?.id ?? null, paidBy: username })
    .where(eq(serviceFeePaymentsTable.id, next.id));
  const allPaid = parts.every(p => p.id === next.id || p.status === "Paid");
  const [row] = await tx.update(serviceFeesTable).set({
    ...(allPaid ? { status: "Paid", paidDate } : {}),
    ...(next.seq === 1 ? { paymentJournalEntryId: je?.id ?? null } : {}),
  }).where(eq(serviceFeesTable.id, id)).returning();
  return { row, entryNumber: je?.entryNumber ?? null, amount: part.amount };
}

const cleanIds = (raw: unknown): number[] => Array.from(new Set((Array.isArray(raw) ? raw : []).map(Number).filter(n => Number.isInteger(n) && n > 0))).slice(0, 200);

/** 批量付款：勾選的每一筆各付「下一筆」，各開一張傳票；一筆失敗不影響其他筆 */
router.post("/service-fees/batch-pay", requireRole(...PAY_ROLES), async (req, res): Promise<void> => {
  const ids = cleanIds(req.body?.ids);
  if (ids.length === 0) { res.status(400).json({ error: "請先勾選要付款的服務費" }); return; }
  const paidDate = req.body?.paidDate || todayTaipei();
  if (!isRealDate(paidDate)) { res.status(400).json({ error: "付款日期格式不正確" }); return; }
  const username = req.session?.user?.username || "api";
  const results: Array<{ id: number; ok: boolean; feeNumber?: string; amount?: number; entryNumber?: string | null; error?: string }> = [];
  for (const id of ids) {
    try {
      const done = await db.transaction(tx => payNext(tx, id, paidDate, req.body?.cashAccountId, username, req.body?.bankFee));
      results.push({ id, ok: true, feeNumber: done.row.feeNumber, amount: done.amount, entryNumber: done.entryNumber });
    } catch (err: any) { results.push({ id, ok: false, error: err?.message || "付款失敗" }); }
  }
  const paid = results.filter(r => r.ok);
  res.json({ paid: paid.length, failed: results.length - paid.length, total: Math.round(paid.reduce((s, r) => s + (r.amount || 0), 0) * 100) / 100, results });
});

/**
 * 付款：一次付「下一筆」預定的匯款。借 應付費用／貸 銀行（這次匯的錢）；
 * 代扣稅款與補充保費照整筆服務費算，全部在第一筆匯款時認列。全部匯完才算已付款。
 */
router.post("/service-fees/:id/pay", requireRole(...PAY_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "格式不正確" }); return; }
  const paidDate = req.body?.paidDate || todayTaipei();
  if (!isRealDate(paidDate)) { res.status(400).json({ error: "付款日期格式不正確" }); return; }
  try {
    const { row } = await db.transaction(tx => payNext(tx, id, paidDate, req.body?.cashAccountId, req.session?.user?.username || "api", req.body?.bankFee));
    const installments = await installmentsByFee(db, [id]);
    res.json({ ...numeric(row), installments: installments.get(id) ?? [] });
  } catch (err: any) {
    res.status(Number(err?.status) || 400).json({ error: err?.message || "付款失敗" });
  }
});

/** 已經匯過款的服務費，金額與歸屬不能再改、也不能刪（要先作廢） */
async function hasPaidInstallment(tx: any, feeId: number): Promise<boolean> {
  const rows = await tx.select({ id: serviceFeePaymentsTable.id }).from(serviceFeePaymentsTable)
    .where(and(eq(serviceFeePaymentsTable.serviceFeeId, feeId), eq(serviceFeePaymentsTable.status, "Paid")));
  return rows.length > 0;
}

/** 套用修改：會動到帳的欄位有變，就刪掉原本的認列分錄重開一張，匯款排程也重排 */
async function applyFeeEdit(tx: any, fee: typeof serviceFeesTable.$inferSelect, next: FeeEdit): Promise<string> {
  const current = numeric(fee);
  const touchesBooks = accountingFieldsChanged(current, next);
  if (!touchesBooks) {
    await tx.update(serviceFeesTable).set({ description: next.description, salesOrderId: next.salesOrderId, hours: next.hours == null ? null : String(next.hours), rate: next.rate == null ? null : String(next.rate) }).where(eq(serviceFeesTable.id, fee.id));
    return `已修改 ${fee.feeNumber}`;
  }
  if (fee.status !== "Confirmed") throw new Error(fee.status === "Paid" ? "已付款的服務費不能改金額、日期、專案；請先作廢再重新登錄" : "已作廢的服務費不能修改");
  if (await hasPaidInstallment(tx, fee.id)) throw new Error("這筆已經開始匯款，不能改金額、日期、專案；請先作廢再重新登錄");
  const problem = serviceFeeProblem({ amount: next.amount, withholdingTax: next.withholdingTax, nhiSupplement: next.nhiSupplement, hours: next.hours, rate: next.rate });
  if (problem) throw new Error(problem);
  if (!INCOME_TYPES[next.incomeType]) throw new Error("所得類別無效");
  const [project] = await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.id, next.projectId));
  if (!project) throw new Error("找不到這個專案");
  await assertPeriodOpen(tx, fee.serviceDate, "修改服務費");
  if (fee.journalEntryId) await tx.delete(journalEntriesTable).where(eq(journalEntriesTable.id, fee.journalEntryId));
  const je = await postAutoJournal(tx, {
    key: `SF${fee.id}`, entryDate: next.serviceDate,
    description: `自動分錄 - 服務費 ${fee.feeNumber} ${fee.payeeName}`, action: "修改服務費",
    projectId: next.projectId, departmentId: next.departmentId,
    lines: [
      { accountName: "勞務成本", debit: next.amount, credit: 0, description: `${fee.feeNumber} ${fee.payeeName} 服務費` },
      { accountName: "應付費用", debit: 0, credit: next.amount, description: `${fee.feeNumber} 應付 ${fee.payeeName}` },
    ],
  });
  const [updated] = await tx.update(serviceFeesTable).set({
    description: next.description, salesOrderId: next.salesOrderId, projectId: next.projectId, departmentId: next.departmentId,
    serviceDate: next.serviceDate, hours: next.hours == null ? null : String(next.hours), rate: next.rate == null ? null : String(next.rate),
    amount: String(next.amount), incomeType: next.incomeType,
    withholdingTax: String(next.withholdingTax), nhiSupplement: String(next.nhiSupplement),
    netAmount: String(Math.round((next.amount - next.withholdingTax - next.nhiSupplement) * 100) / 100),
    journalEntryId: je?.id ?? null,
  }).where(eq(serviceFeesTable.id, fee.id)).returning();
  await tx.delete(serviceFeePaymentsTable).where(eq(serviceFeePaymentsTable.serviceFeeId, fee.id));
  await ensureInstallments(tx, updated);
  return `已修改 ${fee.feeNumber}：認列分錄已重開${je ? ` ${je.entryNumber}` : ""}`;
}

registerChangeHandler("service_fee", "edit", async (tx, cr) => {
  const [fee] = await tx.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, cr.targetId ?? 0)).for("update");
  if (!fee) throw Object.assign(new Error("這筆服務費已經不在了"), { status: 400 });
  return applyFeeEdit(tx, fee, feeEditOf(cr.payload, numeric(fee)));
});

registerChangeHandler("service_fee", "delete", async (tx, cr) => {
  const [fee] = await tx.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, cr.targetId ?? 0)).for("update");
  if (!fee) return "這筆服務費已經不在了";
  if (fee.status === "Paid" || await hasPaidInstallment(tx, fee.id)) throw new Error("這筆已經匯過款，不能直接刪除；請先作廢（會開沖銷傳票）");
  // 已作廢的：原分錄和沖銷分錄互相抵銷，留在帳上；還沒付的：認列分錄一起刪
  if (fee.status === "Confirmed" && fee.journalEntryId) {
    await assertPeriodOpen(tx, fee.serviceDate, "刪除服務費");
    await tx.delete(journalEntriesTable).where(eq(journalEntriesTable.id, fee.journalEntryId));
  }
  await tx.delete(serviceFeePaymentsTable).where(eq(serviceFeePaymentsTable.serviceFeeId, fee.id));
  await tx.delete(serviceFeesTable).where(eq(serviceFeesTable.id, fee.id));
  await tx.insert(activitiesTable).values({ type: "delete", title: "刪除服務費", description: `${fee.feeNumber} ${fee.payeeName} ${fee.amount}`, module: "HR" });
  return `已刪除 ${fee.feeNumber}`;
});

/**
 * 修改：備註、銷貨單、時數、單價直接改；金額、日期、專案、部門、所得類別、代扣會動到帳，
 * 走異動申請（財務或超級管理員核准；沒有其他審核人時直接執行）。
 */
router.patch("/service-fees/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "格式不正確" }); return; }
  try {
    const [fee] = await db.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, id));
    if (!fee) throw Object.assign(new Error("找不到這筆服務費"), { status: 404 });
    const current = numeric(fee);
    const next = feeEditOf(req.body, current);
    if (!accountingFieldsChanged(current, next)) {
      const message = await db.transaction(tx => applyFeeEdit(tx, fee, next));
      res.json({ applied: true, message });
      return;
    }
    if (fee.status !== "Confirmed" || await hasPaidInstallment(db, id)) throw new Error("已經匯過款或已作廢的服務費，不能改金額、日期、專案；請先作廢再重新登錄");
    const user = req.session?.user;
    const { changeRequest, autoApplied } = await db.transaction(tx => submitChangeRequest(tx, {
      kind: "edit", targetType: "service_fee", targetId: fee.id, targetNumber: fee.feeNumber,
      title: `修改服務費 ${fee.feeNumber} ${fee.payeeName}（${current.amount.toLocaleString()} → ${next.amount.toLocaleString()} 元）`,
      payload: next as unknown as Record<string, unknown>,
      original: feeEditOf({}, current) as unknown as Record<string, unknown>,
      reason: String(req.body?.reason ?? ""),
    }, { username: user?.username || "API", role: user?.role ?? null }));
    res.status(autoApplied ? 200 : 202).json(autoApplied ? { applied: true, requestNumber: changeRequest.requestNumber, message: autoApplied } : { pending: true, requestNumber: changeRequest.requestNumber });
  } catch (err: any) { res.status(Number(err?.status) || 400).json({ error: err?.message || "修改失敗" }); }
});

/** 送出刪除申請（單筆或多筆）：審核通過才刪，連同認列分錄 */
async function requestDelete(id: number, reason: string, user: { username: string; role?: string | null }) {
  const [fee] = await db.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, id));
  if (!fee) throw Object.assign(new Error("找不到這筆服務費"), { status: 404 });
  if (fee.status === "Paid" || await hasPaidInstallment(db, id)) throw new Error(`${fee.feeNumber} 已經匯過款，不能直接刪除；請先作廢`);
  if (fee.status === "Confirmed") await assertPeriodOpen(db, fee.serviceDate, "刪除服務費");
  const { changeRequest, autoApplied } = await db.transaction(tx => submitChangeRequest(tx, {
    kind: "delete", targetType: "service_fee", targetId: fee.id, targetNumber: fee.feeNumber,
    title: `刪除服務費 ${fee.feeNumber} ${fee.payeeName}（${Number(fee.amount).toLocaleString()} 元）`,
    original: { feeNumber: fee.feeNumber, payeeName: fee.payeeName, serviceDate: fee.serviceDate, amount: fee.amount, description: fee.description, status: fee.status },
    reason,
  }, user));
  return { feeNumber: fee.feeNumber, requestNumber: changeRequest.requestNumber as string, applied: !!autoApplied };
}

router.post("/service-fees/batch-delete-request", async (req, res): Promise<void> => {
  const ids = cleanIds(req.body?.ids);
  if (ids.length === 0) { res.status(400).json({ error: "請先勾選要刪除的服務費" }); return; }
  const reason = String(req.body?.reason ?? "").trim();
  if (!reason) { res.status(400).json({ error: "請寫刪除原因" }); return; }
  const user = { username: req.session?.user?.username || "API", role: req.session?.user?.role ?? null };
  const results: Array<{ id: number; ok: boolean; applied?: boolean; feeNumber?: string; error?: string }> = [];
  for (const id of ids) {
    try { const r = await requestDelete(id, reason, user); results.push({ id, ok: true, applied: r.applied, feeNumber: r.feeNumber }); }
    catch (err: any) { results.push({ id, ok: false, error: err?.message || "送出失敗" }); }
  }
  res.json({ deleted: results.filter(r => r.ok && r.applied).length, pending: results.filter(r => r.ok && !r.applied).length, failed: results.filter(r => !r.ok).length, results });
});

router.post("/service-fees/:id/delete-request", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "格式不正確" }); return; }
  try {
    const r = await requestDelete(id, String(req.body?.reason ?? ""), { username: req.session?.user?.username || "API", role: req.session?.user?.role ?? null });
    res.status(r.applied ? 200 : 202).json(r.applied ? { applied: true, requestNumber: r.requestNumber } : { pending: true, requestNumber: r.requestNumber });
  } catch (err: any) { res.status(Number(err?.status) || 400).json({ error: err?.message || "送出刪除申請失敗" }); }
});

/** 作廢：已入帳的分錄各開一張沖銷分錄，紀錄保留 */
router.post("/service-fees/:id/void", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "格式不正確" }); return; }
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 200) : "";
  if (!reason) { res.status(400).json({ error: "請填寫作廢原因" }); return; }
  try {
    const voided = await db.transaction(async (tx) => {
      const [fee] = await tx.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, id)).for("update");
      if (!fee) throw Object.assign(new Error("找不到這筆服務費"), { status: 404 });
      if (fee.status === "Voided") throw new Error("這筆已經作廢");
      // 分次匯款的每一筆都有自己的傳票，全部要沖；還沒匯的取消
      const parts = await tx.select().from(serviceFeePaymentsTable).where(eq(serviceFeePaymentsTable.serviceFeeId, fee.id));
      const entryIds = [...new Set([fee.journalEntryId, fee.paymentJournalEntryId, ...parts.map(p => p.journalEntryId)].filter((n): n is number => typeof n === "number"))];
      await tx.update(serviceFeePaymentsTable).set({ status: "Cancelled" }).where(and(eq(serviceFeePaymentsTable.serviceFeeId, fee.id), eq(serviceFeePaymentsTable.status, "Planned")));
      for (const entryId of entryIds) {
        const [original] = await tx.select().from(journalEntriesTable).where(and(eq(journalEntriesTable.id, entryId), ne(journalEntriesTable.status, "Reversed")));
        if (!original) continue;
        const lines = (Array.isArray(original.lines) ? (original.lines as any[]) : []).map(line => ({ ...line, debit: Number(line.credit) || 0, credit: Number(line.debit) || 0 }));
        await postAutoJournal(tx, {
          key: `SFV${fee.id}`, entryDate: todayTaipei(),
          description: `作廢沖銷 - 服務費 ${fee.feeNumber}：${reason}`, action: "作廢服務費",
          projectId: original.projectId, departmentId: original.departmentId, lines,
        });
        await tx.update(journalEntriesTable).set({ status: "Reversed" }).where(eq(journalEntriesTable.id, original.id));
      }
      const [row] = await tx.update(serviceFeesTable).set({
        status: "Voided",
        description: [fee.description, `〔作廢 ${req.session?.user?.username || "api"}〕${reason}`].filter(Boolean).join("；"),
      }).where(eq(serviceFeesTable.id, id)).returning();
      await tx.insert(activitiesTable).values({ type: "update", title: "服務費作廢", description: `${fee.feeNumber} - ${reason}`, module: "HR" });
      return row;
    });
    res.json(numeric(voided));
  } catch (err: any) {
    res.status(Number(err?.status) || 400).json({ error: err?.message || "作廢失敗" });
  }
});

export default router;
