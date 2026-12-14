import { Router, type IRouter } from "express";
import { eq, and, sql, desc, inArray } from "drizzle-orm";
import { db, bankStatementsTable, bankReconciliationEntriesTable, vouchersTable, accountsTable, journalEntriesTable, teachersTable, customersTable, suppliersTable } from "@workspace/erp-db";
import { postAutoJournal, round2 } from "../lib/inventory-journal";
import { assertPeriodOpen } from "../lib/auto-journal";
import multer from "multer";
import { UploadRejectedError } from "../middleware/multer-error";
import { requireAuth, requireRole } from "../middleware/require-auth";
import { buildTeacherMatcher, buildPartyMatcher } from "../lib/bank-payee-match";
import { linkVoucherToBankEntries } from "../lib/bank-entry-link";
import { autoLinkSubstituteRecord } from "../lib/substitute-link";
import { friendlyCaughtError } from "../lib/friendly-errors";
import { prepareVoucher, postVoucher } from "./vouchers";
import { parseBankCsv, parseBankPdf, decodeBankText, greedyMatch, matchTransferWithFee, isBankFee, dayNum, shiftDate, MATCH_WINDOW_DAYS, type ParsedStatement } from "../lib/bank-statement-parse";

/** 銀行明細直接入帳的分錄鍵（寫在分錄編號尾碼，用來回查這筆明細的分錄） */
const journalKey = (entryId: number) => `BR${entryId}E`;
const financeOnly = requireRole("owner", "admin", "finance_admin", "accountant");

/**
 * 銀行明細直接入帳的分錄明細。對帳單的「借方」是支出、「貸方」是存入：
 * 存入 → 借 銀行／貸 對方科目；支出 → 借 對方科目／貸 銀行。
 */
export function bankEntryJournalLines(
  entry: { debit: string | number | null; credit: string | number | null; description?: string | null },
  counter: { id: number; accountNumber: string; accountName: string },
  bank: { id: number; accountNumber: string; accountName: string } | null,
  /** 這筆錢是哪位老師的（暫收、轉出）；記在對方科目那一行，老師暫收餘額就是照這個加總 */
  teacher?: { id: number; name: string } | null,
) {
  const withdrawal = round2(Number(entry.debit));
  const deposit = round2(Number(entry.credit));
  if ((withdrawal > 0) === (deposit > 0)) throw new Error("這筆明細的借方、貸方必須恰好一邊有金額");
  const amount = deposit > 0 ? deposit : withdrawal;
  const memo = entry.description || "銀行交易";
  const bankLine = bank
    ? { accountId: bank.id, accountNumber: bank.accountNumber, accountName: bank.accountName }
    : { accountName: "現金/銀行" };
  const counterLine = {
    accountId: counter.id, accountNumber: counter.accountNumber, accountName: counter.accountName,
    ...(teacher ? { teacherId: teacher.id, teacherName: teacher.name } : {}),
  };
  const counterMemo = teacher ? `${teacher.name}｜${memo}`.slice(0, 200) : memo;
  return deposit > 0
    ? [
      { ...bankLine, debit: amount, credit: 0, description: memo },
      { ...counterLine, debit: 0, credit: amount, description: counterMemo },
    ]
    : [
      { ...counterLine, debit: amount, credit: 0, description: counterMemo },
      { ...bankLine, debit: 0, credit: amount, description: memo },
    ];
}

/** 某科目在帳上的分錄（已過帳），每張分錄算出這個科目的淨額（借 − 貸） */
interface BankJournal { key: number; id: number; entryNumber: string; date: string; description: string | null; signedAmount: number; voucherId: number | null }
async function bankAccountJournals(exec: any, accountId: number, from: string, to: string): Promise<BankJournal[]> {
  const rows = await exec.execute(sql`
    SELECT je.id, je.entry_number, je.entry_date, je.description,
      SUM(CASE WHEN l->>'debit' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l->>'debit')::numeric ELSE 0 END)
        - SUM(CASE WHEN l->>'credit' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l->>'credit')::numeric ELSE 0 END) AS net,
      (SELECT v.id FROM vouchers v WHERE v.journal_entry_id = je.id LIMIT 1) AS voucher_id
    FROM journal_entries je
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(je.lines) = 'array' THEN je.lines ELSE '[]'::jsonb END) l
    WHERE je.status <> 'Draft'
      AND l->>'accountId' = ${String(accountId)}
      AND left(je.entry_date, 10) BETWEEN ${from} AND ${to}
      AND je.entry_number NOT LIKE '%-BR%E'
      AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_entries b WHERE b.matched_journal_entry_id = je.id)
    GROUP BY je.id`);
  return (rows.rows ?? rows).map((r: any): BankJournal => ({
    key: Number(r.id), id: Number(r.id), entryNumber: String(r.entry_number), date: String(r.entry_date).slice(0, 10),
    description: r.description as string | null, signedAmount: round2(Number(r.net)), voucherId: r.voucher_id ? Number(r.voucher_id) : null,
  }));
}

/** 科目在某日（含）以前的帳上餘額 */
async function bookBalance(accountId: number, asOf: string): Promise<number> {
  const rows: any = await db.execute(sql`
    SELECT COALESCE(SUM(CASE WHEN l->>'debit' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l->>'debit')::numeric ELSE 0 END)
      - SUM(CASE WHEN l->>'credit' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l->>'credit')::numeric ELSE 0 END), 0) AS bal
    FROM journal_entries je
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(je.lines) = 'array' THEN je.lines ELSE '[]'::jsonb END) l
    WHERE je.status <> 'Draft' AND l->>'accountId' = ${String(accountId)} AND left(je.entry_date, 10) <= ${asOf}`);
  return round2(Number((rows.rows ?? rows)[0]?.bal ?? 0));
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = (file.originalname.match(/\.[^.]+$/)?.[0] || "").toLowerCase();
    if ([".csv", ".txt", ".pdf"].includes(ext)) cb(null, true);
    else cb(new UploadRejectedError("僅支援 CSV 或國泰世華企業網銀的 PDF 明細"));
  },
});

async function parseUpload(file: { originalname: string; buffer: Buffer }): Promise<ParsedStatement> {
  const isPdf = /\.pdf$/i.test(file.originalname) || file.buffer.subarray(0, 5).toString("latin1") === "%PDF-";
  if (isPdf) return parseBankPdf(new Uint8Array(file.buffer));
  return parseBankCsv(decodeBankText(new Uint8Array(file.buffer)));
}

/** 讀銀行科目：必須是明細科目 */
async function loadLeafAccount(exec: any, accId: number, label: string) {
  const [acc] = await exec.select({ id: accountsTable.id, accountNumber: accountsTable.accountNumber, accountName: accountsTable.accountName, isGroup: accountsTable.isGroup, accountType: accountsTable.accountType })
    .from(accountsTable).where(eq(accountsTable.id, accId));
  if (!acc) throw new Error(`${label}不存在`);
  if (acc.isGroup) throw new Error(`${label}「${acc.accountName}」是彙總科目，請選明細科目`);
  return acc as { id: number; accountNumber: string; accountName: string; isGroup: boolean; accountType: string };
}

/** 把解析結果寫進對帳單：略過已匯入過的同一筆，補上期初／期末／期間／帳號 */
async function importParsed(statementId: number, parsed: ParsedStatement) {
  const [stmt] = await db.select().from(bankStatementsTable).where(eq(bankStatementsTable.id, statementId));
  if (!stmt) throw new Error("對帳單不存在");
  const existing = await db.select().from(bankReconciliationEntriesTable).where(eq(bankReconciliationEntriesTable.statementId, statementId));
  const keyOf = (r: { transactionDate: string; debit: any; credit: any; balance: any; description: any; counterparty: any }) =>
    [r.transactionDate, round2(Number(r.debit) || 0), round2(Number(r.credit) || 0), r.balance == null ? "" : round2(Number(r.balance)), r.description || "", r.counterparty || ""].join("|");
  const seen = new Map<string, number>();
  for (const e of existing) seen.set(keyOf(e), (seen.get(keyOf(e)) || 0) + 1);

  const toInsert: any[] = [];
  let skipped = 0;
  for (const r of parsed.rows) {
    const k = keyOf(r);
    const n = seen.get(k) || 0;
    if (n > 0) { seen.set(k, n - 1); skipped++; continue; }
    toInsert.push({
      statementId,
      transactionDate: r.transactionDate,
      description: r.description,
      debit: String(r.debit),
      credit: String(r.credit),
      balance: r.balance == null ? "0" : String(r.balance),
      reference: r.reference,
      counterparty: r.counterparty,
    });
  }
  const rows = toInsert.length ? await db.insert(bankReconciliationEntriesTable).values(toInsert).returning() : [];

  const patch: Record<string, unknown> = {};
  if (Number(stmt.openingBalance) === 0 && parsed.openingBalance != null && existing.length === 0) patch.openingBalance = String(parsed.openingBalance);
  if (parsed.closingBalance != null && (Number(stmt.closingBalance) === 0 || existing.length === 0)) patch.closingBalance = String(parsed.closingBalance);
  if (!stmt.periodStart && parsed.periodStart) patch.periodStart = parsed.periodStart;
  if (!stmt.periodEnd && parsed.periodEnd) patch.periodEnd = parsed.periodEnd;
  if (!stmt.accountNumber && parsed.accountNumber) patch.accountNumber = parsed.accountNumber;
  if (Object.keys(patch).length) await db.update(bankStatementsTable).set(patch).where(eq(bankStatementsTable.id, statementId));

  const warnings = [...parsed.errors];
  if (stmt.accountNumber && parsed.accountNumber && stmt.accountNumber.replace(/\D/g, "") !== parsed.accountNumber) {
    warnings.unshift(`注意：檔案的帳號 ${parsed.accountNumber} 和這張對帳單的帳號 ${stmt.accountNumber} 不同`);
  }
  return { imported: rows.length, skipped, errors: warnings };
}

/** 用老師的銀行帳號與戶名認銀行明細的對方是誰 */
async function loadTeacherMatcher(exec: any) {
  const teachers = await exec.select({ id: teachersTable.id, name: teachersTable.name, bankAccountName: teachersTable.bankAccountName, bankAccountNumber: teachersTable.bankAccountNumber }).from(teachersTable);
  return buildTeacherMatcher(teachers);
}

/** 暫收款科目（老師轉進來、之後要轉出去的錢記在這裡） */
async function suspenseAccount(exec: any) {
  const [acc] = await exec.select({ id: accountsTable.id, accountNumber: accountsTable.accountNumber, accountName: accountsTable.accountName })
    .from(accountsTable).where(and(eq(accountsTable.accountName, "暫收款"), eq(accountsTable.isGroup, false))).orderBy(accountsTable.accountNumber).limit(1);
  return acc ?? null;
}

const router: IRouter = Router();
router.use("/bank-reconciliation", requireAuth);
router.use("/bank-statements", requireAuth);

router.get("/bank-statements", async (_req, res): Promise<void> => {
  const rows = await db.select({
    id: bankStatementsTable.id,
    bankName: bankStatementsTable.bankName,
    accountNumber: bankStatementsTable.accountNumber,
    statementDate: bankStatementsTable.statementDate,
    openingBalance: bankStatementsTable.openingBalance,
    closingBalance: bankStatementsTable.closingBalance,
    accountId: bankStatementsTable.accountId,
    periodStart: bankStatementsTable.periodStart,
    periodEnd: bankStatementsTable.periodEnd,
    status: bankStatementsTable.status,
    createdAt: bankStatementsTable.createdAt,
    unmatchedCount: sql<number>`(SELECT count(*)::int FROM bank_reconciliation_entries b WHERE b.statement_id = "bank_statements"."id" AND b.match_status = 'Unmatched')`,
  }).from(bankStatementsTable).orderBy(desc(bankStatementsTable.statementDate));
  res.json(rows);
});

/** 建立對帳單。選了銀行科目（例如 1113 銀行存款-國泰板橋）時，銀行名稱預設用科目名稱 */
async function createStatement(body: any) {
  const accountId = Number(body?.accountId) > 0 ? Number(body.accountId) : null;
  const account = accountId ? await loadLeafAccount(db, accountId, "銀行科目") : null;
  const bankName = String(body?.bankName || "").trim() || (account ? `${account.accountNumber} ${account.accountName}` : "");
  const statementDate = body?.statementDate || body?.periodEnd || null;
  if (!bankName) throw new Error("請選擇銀行科目或填寫銀行名稱");
  if (!statementDate) throw new Error("對帳日期必填");
  const [row] = await db.insert(bankStatementsTable).values({
    bankName,
    accountNumber: body?.accountNumber || null,
    statementDate,
    openingBalance: body?.openingBalance ? String(body.openingBalance) : "0",
    closingBalance: body?.closingBalance ? String(body.closingBalance) : "0",
    accountId,
    periodStart: body?.periodStart || null,
    periodEnd: body?.periodEnd || null,
  }).returning();
  return row;
}

router.post("/bank-statements", async (req, res): Promise<void> => {
  try {
    res.status(201).json(await createStatement(req.body));
  } catch (err: any) {
    res.status(400).json({ error: err.message || "建立失敗" });
  }
});

/** 一步完成：選銀行科目＋上傳網銀明細（CSV 或國泰 PDF），自動建立對帳單並匯入 */
router.post("/bank-statements/import", upload.single("file"), async (req: any, res): Promise<void> => {
  if (!req.file) { res.status(400).json({ error: "請上傳銀行明細檔" }); return; }
  try {
    const parsed = await parseUpload(req.file);
    if (parsed.rows.length === 0) { res.status(400).json({ error: "檔案裡沒有可匯入的明細", errors: parsed.errors }); return; }
    const lastDate = parsed.rows.reduce((m, r) => (r.transactionDate > m ? r.transactionDate : m), parsed.rows[0].transactionDate);
    const stmt = await createStatement({
      accountId: req.body?.accountId,
      bankName: req.body?.bankName,
      accountNumber: parsed.accountNumber,
      statementDate: parsed.periodEnd || lastDate,
      periodStart: parsed.periodStart,
      periodEnd: parsed.periodEnd,
    });
    const result = await importParsed(stmt.id, parsed);
    res.status(201).json({ statementId: stmt.id, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message || "匯入失敗" });
  }
});

router.get("/bank-statements/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const [statement] = await db.select().from(bankStatementsTable).where(eq(bankStatementsTable.id, id));
  if (!statement) { res.status(404).json({ error: "Not found" }); return; }
  const entries = await db.select({
    id: bankReconciliationEntriesTable.id,
    statementId: bankReconciliationEntriesTable.statementId,
    transactionDate: bankReconciliationEntriesTable.transactionDate,
    description: bankReconciliationEntriesTable.description,
    debit: bankReconciliationEntriesTable.debit,
    credit: bankReconciliationEntriesTable.credit,
    balance: bankReconciliationEntriesTable.balance,
    reference: bankReconciliationEntriesTable.reference,
    counterparty: bankReconciliationEntriesTable.counterparty,
    matchedVoucherId: bankReconciliationEntriesTable.matchedVoucherId,
    matchedJournalEntryId: bankReconciliationEntriesTable.matchedJournalEntryId,
    matchStatus: bankReconciliationEntriesTable.matchStatus,
    createdAt: bankReconciliationEntriesTable.createdAt,
    voucherNumber: sql<string | null>`(SELECT voucher_number FROM vouchers WHERE id = "bank_reconciliation_entries"."matched_voucher_id")`,
    journalEntryNumber: sql<string | null>`COALESCE(
      (SELECT entry_number FROM journal_entries WHERE id = "bank_reconciliation_entries"."matched_journal_entry_id"),
      (SELECT entry_number FROM journal_entries WHERE entry_number LIKE '%-BR' || "bank_reconciliation_entries"."id" || 'E' LIMIT 1))`,
    journalDescription: sql<string | null>`(SELECT description FROM journal_entries WHERE id = "bank_reconciliation_entries"."matched_journal_entry_id")`,
  }).from(bankReconciliationEntriesTable)
    .where(eq(bankReconciliationEntriesTable.statementId, id))
    .orderBy(bankReconciliationEntriesTable.transactionDate, bankReconciliationEntriesTable.id);

  let account: { id: number; accountNumber: string; accountName: string } | null = null;
  let book: number | null = null;
  if (statement.accountId) {
    const [acc] = await db.select({ id: accountsTable.id, accountNumber: accountsTable.accountNumber, accountName: accountsTable.accountName })
      .from(accountsTable).where(eq(accountsTable.id, statement.accountId));
    account = acc ?? null;
    if (acc) book = await bookBalance(acc.id, String(statement.periodEnd || statement.statementDate));
  }
  const matchTeacher = await loadTeacherMatcher(db);
  const withTeacher = entries.map((e) => {
    const hit = matchTeacher(e.counterparty);
    return { ...e, teacher: hit?.teacher ?? null, teacherBy: hit?.by ?? null, teacherCandidates: hit && !hit.teacher ? hit.candidates : [] };
  });
  res.json({ ...statement, account, bookBalance: book, suspenseAccount: await suspenseAccount(db), entries: withTeacher });
});

router.patch("/bank-statements/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  try {
    const patch: Record<string, unknown> = {};
    if ("accountId" in (req.body || {})) {
      const accountId = Number(req.body.accountId) > 0 ? Number(req.body.accountId) : null;
      if (accountId) await loadLeafAccount(db, accountId, "銀行科目");
      patch.accountId = accountId;
    }
    for (const k of ["bankName", "accountNumber", "statementDate", "periodStart", "periodEnd"] as const) {
      if (k in (req.body || {})) patch[k] = req.body[k] || null;
    }
    for (const k of ["openingBalance", "closingBalance"] as const) {
      if (k in (req.body || {})) patch[k] = String(req.body[k] || "0");
    }
    if (patch.bankName === null) delete patch.bankName;
    if (patch.statementDate === null) delete patch.statementDate;
    const [row] = await db.update(bankStatementsTable).set(patch).where(eq(bankStatementsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "更新失敗" });
  }
});

router.delete("/bank-statements/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const [posted] = await db.select({ id: bankReconciliationEntriesTable.id }).from(bankReconciliationEntriesTable)
    .where(and(eq(bankReconciliationEntriesTable.statementId, id), eq(bankReconciliationEntriesTable.matchStatus, "Posted"))).limit(1);
  if (posted) { res.status(400).json({ error: "這張對帳單有明細已直接入帳，請先取消入帳再刪除" }); return; }
  await db.delete(bankReconciliationEntriesTable).where(eq(bankReconciliationEntriesTable.statementId, id));
  const [row] = await db.delete(bankStatementsTable).where(eq(bankStatementsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  res.sendStatus(204);
});

router.post("/bank-statements/:id/entries", async (req, res): Promise<void> => {
  const statementId = Number(req.params.id);
  const entries: any[] = req.body.entries;
  if (!Array.isArray(entries) || entries.length === 0) { res.status(400).json({ error: "entries 必須為非空陣列" }); return; }

  const rows = await db.insert(bankReconciliationEntriesTable)
    .values(entries.map(e => ({
      statementId,
      transactionDate: e.transactionDate,
      description: e.description,
      debit: e.debit || "0",
      credit: e.credit || "0",
      balance: e.balance || "0",
      reference: e.reference,
      counterparty: e.counterparty || null,
    })))
    .returning();

  res.status(201).json(rows);
});

/** 匯入網銀明細到既有對帳單：CSV（含國泰「提出／存入」、民國年、Big5）或國泰企業網銀 PDF；重複匯入同一檔不會重複 */
router.post("/bank-statements/:id/upload-csv", upload.single("file"), async (req: any, res): Promise<void> => {
  const statementId = Number(req.params.id);
  if (!req.file) { res.status(400).json({ error: "請上傳銀行明細檔" }); return; }
  try {
    const parsed = await parseUpload(req.file);
    if (parsed.rows.length === 0) { res.status(400).json({ error: "無有效資料可匯入", errors: parsed.errors }); return; }
    res.status(201).json(await importParsed(statementId, parsed));
  } catch (err: any) {
    res.status(400).json({ error: err.message || "匯入失敗" });
  }
});

/**
 * 自動對帳。
 * 對帳單有綁銀行科目：拿未配對的明細去比這個科目在帳上的分錄（存入 ↔ 借方、提出 ↔ 貸方，同金額、日期差 10 天內，取最接近的）。
 * 沒綁科目：退回比收付款單（存入 ↔ 收款單、提出 ↔ 付款單）。
 */
router.post("/bank-reconciliation/auto-match/:statementId", async (req, res): Promise<void> => {
  const statementId = Number(req.params.statementId);
  const [stmt] = await db.select().from(bankStatementsTable).where(eq(bankStatementsTable.id, statementId));
  if (!stmt) { res.status(404).json({ error: "對帳單不存在" }); return; }
  const entries = await db.select().from(bankReconciliationEntriesTable)
    .where(and(eq(bankReconciliationEntriesTable.statementId, statementId), eq(bankReconciliationEntriesTable.matchStatus, "Unmatched")));
  if (entries.length === 0) { res.json({ matched: 0, total: 0, mode: stmt.accountId ? "journal" : "voucher" }); return; }

  const bankSide = entries
    .map(e => ({ id: e.id, date: String(e.transactionDate), signedAmount: round2(Number(e.credit) - Number(e.debit)) }))
    .filter(e => e.signedAmount !== 0);
  const dates = bankSide.map(e => e.date).sort();
  const from = shiftDate(dates[0], -MATCH_WINDOW_DAYS), to = shiftDate(dates[dates.length - 1], MATCH_WINDOW_DAYS);

  let matched = 0;
  if (stmt.accountId) {
    const journals = await bankAccountJournals(db, stmt.accountId, from, to);
    const setMatch = async (entryId: number, je: { id: number; voucherId: number | null }) => {
      await db.update(bankReconciliationEntriesTable)
        .set({ matchedJournalEntryId: je.id, matchedVoucherId: je.voucherId, matchStatus: "Matched" })
        .where(and(eq(bankReconciliationEntriesTable.id, entryId), eq(bankReconciliationEntriesTable.matchStatus, "Unmatched")));
      matched++;
    };
    // 先配「轉帳＋緊接的手續費」= 帳上一張分錄（條件較嚴，先配才不會被單筆同金額搶走）
    const ordered = [...entries]
      .sort((a, b) => a.id - b.id)
      .map(e => ({ id: e.id, date: String(e.transactionDate), signedAmount: round2(Number(e.credit) - Number(e.debit)), description: e.description }));
    const pairs = matchTransferWithFee(ordered, journals);
    const usedEntry = new Set(pairs.flatMap(([a, b]) => [a, b]));
    const usedJe = new Set(pairs.map(([, , je]) => je.id));
    for (const [a, b, je] of pairs) { await setMatch(a, je); await setMatch(b, je); }
    // 再配單筆
    const result = greedyMatch(bankSide.filter(e => !usedEntry.has(e.id)), journals.filter(j => !usedJe.has(j.id)));
    for (const [entryId, je] of result) await setMatch(entryId, je);
  } else {
    const vouchers = await db.select({ id: vouchersTable.id, voucherType: vouchersTable.voucherType, voucherDate: vouchersTable.voucherDate, totalAmount: vouchersTable.totalAmount, journalEntryId: vouchersTable.journalEntryId })
      .from(vouchersTable)
      .where(and(
        sql`left(${vouchersTable.voucherDate}, 10) BETWEEN ${from} AND ${to}`,
        sql`NOT EXISTS (SELECT 1 FROM bank_reconciliation_entries b WHERE b.matched_voucher_id = ${vouchersTable.id})`,
        // 舊系統搬來的歷史收款單是好幾年前的錢，不能拿來配現在的銀行明細
        sql`NOT (${vouchersTable.items} @> '[{"legacy": true}]'::jsonb)`,
      ));
    const candidates = vouchers
      .filter(v => v.voucherType === "收款單" || v.voucherType === "付款單")
      .map(v => ({ key: v.id, id: v.id, date: String(v.voucherDate).slice(0, 10), journalEntryId: v.journalEntryId, signedAmount: round2(Number(v.totalAmount) * (v.voucherType === "收款單" ? 1 : -1)) }));
    const result = greedyMatch(bankSide, candidates);
    for (const [entryId, v] of result) {
      await db.update(bankReconciliationEntriesTable)
        .set({ matchedVoucherId: v.id, matchedJournalEntryId: v.journalEntryId ?? null, matchStatus: "Matched" })
        .where(and(eq(bankReconciliationEntriesTable.id, entryId), eq(bankReconciliationEntriesTable.matchStatus, "Unmatched")));
      matched++;
    }
  }

  res.json({ matched, total: entries.length, unmatched: entries.length - matched, mode: stmt.accountId ? "journal" : "voucher" });
});

/** 手動配對時的候選：同方向、同金額、日期前後 45 天內帳上還沒配過的分錄 */
router.get("/bank-reconciliation/entries/:id/candidates", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const [entry] = await db.select().from(bankReconciliationEntriesTable).where(eq(bankReconciliationEntriesTable.id, id));
  if (!entry) { res.status(404).json({ error: "Not found" }); return; }
  const [stmt] = await db.select().from(bankStatementsTable).where(eq(bankStatementsTable.id, entry.statementId));
  if (!stmt?.accountId) { res.json({ journals: [] }); return; }
  const signed = round2(Number(entry.credit) - Number(entry.debit));
  const date = String(entry.transactionDate);
  const all = await bankAccountJournals(db, stmt.accountId, shiftDate(date, -45), shiftDate(date, 45));
  const journals = all
    // 轉出的話，帳上可能連手續費一起記（多 10 或 15 元）
    .filter(j => [0, ...(signed < 0 ? [-10, -15, -30] : [])].some(fee => Math.abs(j.signedAmount - (signed + fee)) < 0.005))
    .sort((a, b) => Math.abs(dayNum(a.date) - dayNum(date)) - Math.abs(dayNum(b.date) - dayNum(date)))
    .slice(0, 20);
  res.json({ journals });
});

router.patch("/bank-reconciliation/entries/:id/match", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const { matchedVoucherId } = req.body;
  const matchedJournalEntryId = Number(req.body?.matchedJournalEntryId) > 0 ? Number(req.body.matchedJournalEntryId) : null;

  const [current] = await db.select().from(bankReconciliationEntriesTable).where(eq(bankReconciliationEntriesTable.id, id));
  if (!current) { res.status(404).json({ error: "Not found" }); return; }
  if (current.matchStatus === "Posted") { res.status(400).json({ error: "這筆明細已直接入帳，請先取消入帳再配對傳票" }); return; }
  let voucherId: number | null = matchedVoucherId ? Number(matchedVoucherId) : null;
  let journalId: number | null = matchedJournalEntryId;
  if (voucherId) {
    const [voucher] = await db.select({ id: vouchersTable.id, journalEntryId: vouchersTable.journalEntryId }).from(vouchersTable).where(eq(vouchersTable.id, voucherId));
    if (!voucher) { res.status(400).json({ error: "傳票不存在" }); return; }
    journalId = journalId ?? voucher.journalEntryId ?? null;
  }
  if (journalId) {
    const [je] = await db.select({ id: journalEntriesTable.id }).from(journalEntriesTable).where(eq(journalEntriesTable.id, journalId));
    if (!je) { res.status(400).json({ error: "分錄不存在" }); return; }
    const [taken] = await db.select({ id: bankReconciliationEntriesTable.id }).from(bankReconciliationEntriesTable)
      .where(and(eq(bankReconciliationEntriesTable.matchedJournalEntryId, journalId), sql`${bankReconciliationEntriesTable.id} <> ${id}`)).limit(1);
    if (taken && !isBankFee(current.description)) { res.status(400).json({ error: "這張分錄已經配給另一筆銀行明細（手續費才可以和轉帳共用同一張分錄）" }); return; }
    if (!voucherId) {
      const [v] = await db.select({ id: vouchersTable.id }).from(vouchersTable).where(eq(vouchersTable.journalEntryId, journalId)).limit(1);
      voucherId = v?.id ?? null;
    }
  }
  const linked = !!(voucherId || journalId);

  const [row] = await db.update(bankReconciliationEntriesTable)
    .set({
      matchedVoucherId: voucherId,
      matchedJournalEntryId: journalId,
      matchStatus: linked ? "Matched" : "Unmatched",
    })
    .where(eq(bankReconciliationEntriesTable.id, id))
    .returning();

  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  res.json(row);
});

/** 把一筆沒有傳票的銀行明細直接入帳（在交易內呼叫） */
async function postEntryJournal(tx: any, id: number, opts: { accountId: number; bankAccountId: number | null; projectId: number | null; departmentId: number | null; description?: string | null; teacherId?: number | null; autoTeacher?: boolean }, matchTeacher?: ReturnType<typeof buildTeacherMatcher>) {
  const [entry] = await tx.select().from(bankReconciliationEntriesTable).where(eq(bankReconciliationEntriesTable.id, id)).for("update");
  if (!entry) throw new Error("找不到這筆銀行明細");
  if (entry.matchStatus !== "Unmatched") throw new Error(entry.matchStatus === "Posted" ? "這筆明細已經入帳" : "這筆明細已配對傳票，請先取消配對");

  const counter = await loadLeafAccount(tx, opts.accountId, "對方科目");
  // 手續費、利息這類收入或費用要歸到專案（或至少部門），專案損益才看得到；純資產負債之間的轉帳不用
  if ((counter.accountType === "Income" || counter.accountType === "Expense") && !opts.projectId && !opts.departmentId) {
    throw new Error("請選擇專案：收入與費用都要歸屬到專案");
  }
  const [stmt] = await tx.select({ bankName: bankStatementsTable.bankName, accountId: bankStatementsTable.accountId }).from(bankStatementsTable).where(eq(bankStatementsTable.id, entry.statementId));
  // 沒指定銀行科目時，用對帳單綁定的銀行科目
  const bankId = opts.bankAccountId ?? stmt?.accountId ?? null;
  const bank = bankId ? await loadLeafAccount(tx, bankId, "銀行科目") : null;
  if (bank && bank.id === counter.id) throw new Error("對方科目不能和銀行科目相同");

  const memo = opts.description || [entry.description, entry.counterparty].filter(Boolean).join(" ") || "";
  // 掛在哪位老師名下：指定的優先；批次「照認出來的老師」時每筆各自認，認不出來就擋下
  let teacher: { id: number; name: string } | null = null;
  if (opts.teacherId) {
    const [row] = await tx.select({ id: teachersTable.id, name: teachersTable.name }).from(teachersTable).where(eq(teachersTable.id, opts.teacherId));
    if (!row) throw new Error("找不到這位老師");
    teacher = row;
  } else if (opts.autoTeacher) {
    teacher = (matchTeacher ?? await loadTeacherMatcher(tx))(entry.counterparty)?.teacher ?? null;
    if (!teacher) throw new Error("認不出是哪位老師，請單筆入帳並自己選老師");
  }
  const je = await postAutoJournal(tx, {
    key: journalKey(id),
    entryDate: entry.transactionDate,
    description: `自動分錄 - 銀行對帳 ${stmt?.bankName || ""} ${memo}`.trim(),
    action: "銀行明細入帳",
    projectId: opts.projectId, departmentId: opts.departmentId,
    lines: bankEntryJournalLines({ ...entry, description: memo || entry.description }, counter, bank, teacher),
  });
  if (!je) throw new Error("金額為 0，無法入帳");
  const [row] = await tx.update(bankReconciliationEntriesTable).set({ matchStatus: "Posted", matchedVoucherId: null, matchedJournalEntryId: je.id })
    .where(eq(bankReconciliationEntriesTable.id, id)).returning();
  return { ...row, journalEntryNumber: je.entryNumber };
}

const postOpts = (body: any) => ({
  accountId: Number(body?.accountId),
  bankAccountId: Number(body?.bankAccountId) > 0 ? Number(body.bankAccountId) : null,
  projectId: Number(body?.projectId) > 0 ? Number(body.projectId) : null,
  departmentId: Number(body?.departmentId) > 0 ? Number(body.departmentId) : null,
  description: body?.description ? String(body.description) : null,
  teacherId: Number(body?.teacherId) > 0 ? Number(body.teacherId) : null,
  autoTeacher: body?.autoTeacher === true,
});

/**
 * 沒有對應傳票的銀行明細（手續費、利息、零星收支）直接入帳：
 * 選一個對方科目就產生已過帳分錄，明細狀態改為 Posted。
 */
router.post("/bank-reconciliation/entries/:id/journal", financeOnly, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const opts = postOpts(req.body);
  if (!Number.isInteger(id) || !Number.isInteger(opts.accountId) || opts.accountId <= 0) { res.status(400).json({ error: "請選擇對方科目" }); return; }
  try {
    const result = await db.transaction(tx => postEntryJournal(tx, id, opts));
    res.status(201).json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "入帳失敗" });
  }
});

/** 批次入帳：勾選多筆（例如所有跨行費用）一次記到同一個對方科目，每筆各自一張分錄，可以個別取消 */
router.post("/bank-reconciliation/post-batch", financeOnly, async (req, res): Promise<void> => {
  const ids: number[] = Array.isArray(req.body?.entryIds) ? req.body.entryIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
  const opts = postOpts(req.body);
  if (ids.length === 0) { res.status(400).json({ error: "請勾選要入帳的明細" }); return; }
  if (ids.length > 500) { res.status(400).json({ error: "一次最多 500 筆" }); return; }
  if (!Number.isInteger(opts.accountId) || opts.accountId <= 0) { res.status(400).json({ error: "請選擇對方科目" }); return; }
  try {
    const rows = await db.transaction(async tx => {
      const out = [];
      const matchTeacher = opts.autoTeacher ? await loadTeacherMatcher(tx) : undefined;
      for (const id of ids) {
        try { out.push(await postEntryJournal(tx, id, opts, matchTeacher)); }
        catch (err: any) { throw new Error(`明細 #${id}：${err.message}`); }
      }
      return out;
    });
    res.status(201).json({ posted: rows.length, journalEntryNumbers: rows.map(r => r.journalEntryNumber) });
  } catch (err: any) {
    res.status(400).json({ error: err.message || "批次入帳失敗" });
  }
});

/** 取消直接入帳：刪除該明細的分錄，狀態回到未配對 */
router.delete("/bank-reconciliation/entries/:id/journal", financeOnly, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const row = await db.transaction(async (tx) => {
      const [entry] = await tx.select().from(bankReconciliationEntriesTable).where(eq(bankReconciliationEntriesTable.id, id)).for("update");
      if (!entry) throw new Error("找不到這筆銀行明細");
      if (entry.matchStatus !== "Posted") throw new Error("這筆明細沒有直接入帳");
      await assertPeriodOpen(tx, entry.transactionDate, "取消銀行明細入帳");
      await tx.delete(journalEntriesTable).where(sql`${journalEntriesTable.entryNumber} LIKE ${"%-" + journalKey(id)}`);
      const [updated] = await tx.update(bankReconciliationEntriesTable).set({ matchStatus: "Unmatched", matchedJournalEntryId: null })
        .where(eq(bankReconciliationEntriesTable.id, id)).returning();
      return updated;
    });
    res.json(row);
  } catch (err: any) {
    res.status(400).json({ error: err.message || "取消入帳失敗" });
  }
});

/**
 * 老師暫收餘額：入帳時掛了老師的分錄，照老師、科目加總（貸 − 借 = 公司還替這位老師收著、沒轉出去的錢）。
 * 附最近的明細，方便看每一筆是哪一天進出的。
 */
async function teacherLedger(exec: any) {
  const rows: any = await exec.execute(sql`
    SELECT je.id, je.entry_number, left(je.entry_date, 10) AS entry_date, l->>'description' AS description,
      (l->>'teacherId')::int AS teacher_id, l->>'teacherName' AS teacher_name,
      l->>'accountNumber' AS account_number, l->>'accountName' AS account_name,
      CASE WHEN l->>'debit' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l->>'debit')::numeric ELSE 0 END AS debit,
      CASE WHEN l->>'credit' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l->>'credit')::numeric ELSE 0 END AS credit
    FROM journal_entries je
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(je.lines) = 'array' THEN je.lines ELSE '[]'::jsonb END) l
    WHERE je.status <> 'Draft' AND l->>'teacherId' ~ '^[0-9]+$'
    ORDER BY je.entry_date DESC, je.id DESC
    LIMIT 5000`);
  const lines = (rows.rows ?? rows).map((r: any) => ({
    journalEntryId: Number(r.id), entryNumber: String(r.entry_number), date: String(r.entry_date), description: r.description as string | null,
    teacherId: Number(r.teacher_id), teacherName: String(r.teacher_name || ""), accountNumber: String(r.account_number || ""), accountName: String(r.account_name || ""),
    received: round2(Number(r.credit)), paidOut: round2(Number(r.debit)),
  }));
  // 收付款單：對象是老師、那一行記在暫收款的（收款單 = 替老師收進來，付款單 = 轉出去）。
  // 付給老師的鐘點費等其他科目不算，那不是暫收的錢。
  const suspense = await suspenseAccount(exec);
  if (suspense) {
    const slips: any = await exec.execute(sql`
      SELECT v.journal_entry_id, v.voucher_number, left(v.voucher_date, 10) AS voucher_date, v.voucher_type, v.teacher_id,
        it->>'description' AS description, (it->>'amount')::numeric AS amount
      FROM vouchers v
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.items) = 'array' THEN v.items ELSE '[]'::jsonb END) it
      WHERE v.status = '已過帳' AND v.teacher_id IS NOT NULL AND v.journal_entry_id IS NOT NULL
        AND v.voucher_type IN ('Receipt', 'Payment')
        AND it->>'accountId' = ${String(suspense.id)} AND it->>'amount' ~ '^[0-9]+(\.[0-9]+)?$'
      ORDER BY v.voucher_date DESC, v.id DESC
      LIMIT 5000`);
    for (const r of (slips.rows ?? slips)) {
      const amount = round2(Number(r.amount));
      lines.push({
        journalEntryId: Number(r.journal_entry_id), entryNumber: String(r.voucher_number), date: String(r.voucher_date), description: r.description as string | null,
        teacherId: Number(r.teacher_id), teacherName: "", accountNumber: suspense.accountNumber, accountName: suspense.accountName,
        received: r.voucher_type === "Receipt" ? amount : 0, paidOut: r.voucher_type === "Payment" ? amount : 0,
      });
    }
    lines.sort((a: any, b: any) => b.date.localeCompare(a.date) || b.journalEntryId - a.journalEntryId);
  }
  const names = new Map((await exec.select({ id: teachersTable.id, name: teachersTable.name }).from(teachersTable)).map((t: any) => [t.id, t.name] as [number, string]));
  const byTeacher = new Map<number, { teacherId: number; teacherName: string; received: number; paidOut: number; balance: number; lastDate: string }>();
  for (const l of lines) {
    const row = byTeacher.get(l.teacherId) ?? { teacherId: l.teacherId, teacherName: names.get(l.teacherId) || l.teacherName, received: 0, paidOut: 0, balance: 0, lastDate: l.date };
    row.received = round2(row.received + l.received);
    row.paidOut = round2(row.paidOut + l.paidOut);
    row.balance = round2(row.received - row.paidOut);
    byTeacher.set(l.teacherId, row);
  }
  const balances = [...byTeacher.values()].sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.teacherName.localeCompare(b.teacherName, "zh-Hant"));
  return { balances, lines: lines.slice(0, 1000) };
}

router.get("/bank-reconciliation/teacher-balances", async (_req, res): Promise<void> => {
  res.json(await teacherLedger(db));
});

/** 一筆銀行明細的對象是誰：先認老師（帳號、戶名），認不到再用名稱認客戶（存入）或廠商（轉出） */
type Payee = { kind: "teacher" | "customer" | "supplier"; id: number; name: string };
async function loadPayeeGuesser(exec: any): Promise<(entry: any) => Payee | null> {
  const matchTeacher = await loadTeacherMatcher(exec);
  const matchCustomer = buildPartyMatcher(await exec.select({ id: customersTable.id, name: customersTable.name, shortName: customersTable.shortName }).from(customersTable));
  const matchSupplier = buildPartyMatcher(await exec.select({ id: suppliersTable.id, name: suppliersTable.name, shortName: suppliersTable.shortName }).from(suppliersTable));
  return (entry) => {
    const teacher = matchTeacher(entry.counterparty)?.teacher;
    if (teacher) return { kind: "teacher", ...teacher };
    const party = Number(entry.credit) > 0 ? matchCustomer(entry.counterparty, entry.description) : matchSupplier(entry.counterparty, entry.description);
    return party ? { kind: Number(entry.credit) > 0 ? "customer" : "supplier", ...party } : null;
  };
}

/** 讀要開單的銀行明細並檢查：都還沒對帳、同一張對帳單、同方向、有金額 */
async function loadEntriesForVoucher(exec: any, rawIds: unknown[]) {
  const ids = [...new Set(rawIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0 || ids.length !== rawIds.length) throw new Error("請先勾選要開單的銀行明細");
  if (ids.length > 200) throw new Error("一次最多勾 200 筆");
  const entries = await exec.select().from(bankReconciliationEntriesTable).where(inArray(bankReconciliationEntriesTable.id, ids))
    .orderBy(bankReconciliationEntriesTable.transactionDate, bankReconciliationEntriesTable.id);
  if (entries.length !== ids.length) throw new Error("找不到銀行明細，請重新整理後再試");
  if (entries.some((e: any) => e.matchStatus !== "Unmatched")) throw new Error("勾選的明細裡有已經對過帳的，請重新整理後再勾");
  if (new Set(entries.map((e: any) => e.statementId)).size > 1) throw new Error("不同對帳單的明細不能一起開單");
  const deposit = Number(entries[0].credit) > 0;
  if (entries.some((e: any) => (Number(e.credit) > 0) !== deposit)) throw new Error("存入和轉出不能一起開單，請分開勾選");
  if (entries.some((e: any) => !(round2(deposit ? Number(e.credit) : Number(e.debit)) > 0))) throw new Error("有明細沒有金額，無法開單");
  const [statement] = await exec.select().from(bankStatementsTable).where(eq(bankStatementsTable.id, entries[0].statementId));
  if (!statement?.accountId) throw new Error("這張對帳單還沒設定是哪一個銀行科目，請先設定再開單");
  return { entries, deposit, statement: statement as { id: number; accountId: number } };
}
const entryAmount = (e: any) => round2(Number(e.credit) > 0 ? Number(e.credit) : Number(e.debit));
const counterpartyName = (e: any) => String(e.counterparty ?? "").replace(/\d{6,}/g, "").replace(/\s+/g, " ").trim();

/**
 * 從銀行明細開收付款單時，先幫忙帶好的內容（老闆 2026-12-07）：
 * 存入 → 收款單、轉出 → 付款單；日期、金額、銀行帳戶照明細；一筆明細一行。
 * 對象先猜老師（帳號、戶名），再猜客戶或廠商（名稱）；勾多筆時每一筆都猜到同一位才帶。
 */
async function voucherPrefill(rawIds: unknown[]) {
  const { entries, deposit, statement } = await loadEntriesForVoucher(db, rawIds);
  const guess = await loadPayeeGuesser(db);
  const guesses: Array<Payee | null> = entries.map(guess);
  const first = guesses[0];
  const payee = first && guesses.every((g) => g && g.kind === first.kind && g.id === first.id) ? first : null;
  const teacher = payee?.kind === "teacher" ? { id: payee.id, name: payee.name } : null;
  const suspense = await suspenseAccount(db);
  const amount = round2(entries.reduce((sum: number, e: any) => sum + entryAmount(e), 0));
  // 轉給老師：公司還替這位老師收著錢，才預設記在暫收款（把代收的錢轉出去）；沒有的話科目留給人選（例如鐘點費）
  const teacherHeld = teacher && !deposit ? (await teacherLedger(db)).balances.find((b) => b.teacherId === teacher.id)?.balance ?? 0 : 0;
  const useSuspense = !!(teacher && suspense && (deposit || teacherHeld > 0));
  const last = entries[entries.length - 1];
  return {
    entryId: entries[0].id, entryIds: entries.map((e: any) => e.id), statementId: statement.id, voucherType: deposit ? "收款單" : "付款單",
    date: String(last.transactionDate).slice(0, 10), amount,
    description: entries.length === 1 ? entries[0].description ?? "" : `銀行明細 ${entries.length} 筆`,
    counterparty: entries.length === 1 ? entries[0].counterparty ?? "" : [...new Set(entries.map(counterpartyName).filter(Boolean))].slice(0, 5).join("、"),
    lines: entries.map((e: any) => ({ entryId: e.id, date: String(e.transactionDate).slice(0, 10), amount: entryAmount(e), description: [e.description, counterpartyName(e)].filter(Boolean).join(" ").slice(0, 200) })),
    cashAccountId: statement.accountId,
    teacher, customer: payee?.kind === "customer" ? { id: payee.id, name: payee.name } : null, supplier: payee?.kind === "supplier" ? { id: payee.id, name: payee.name } : null,
    teacherHeld,
    lineAccountId: useSuspense ? suspense!.id : null,
    lineAccountLabel: useSuspense ? `${suspense!.accountNumber} ${suspense!.accountName}` : null,
  };
}

router.get("/bank-reconciliation/voucher-prefill", async (req, res): Promise<void> => {
  try { res.json(await voucherPrefill(String(req.query.ids ?? "").split(",").filter(Boolean))); }
  catch (err: any) { res.status(400).json({ error: err?.message || "無法開單" }); }
});
router.get("/bank-reconciliation/entries/:id/voucher-prefill", async (req, res): Promise<void> => {
  try { res.json(await voucherPrefill([req.params.id])); }
  catch (err: any) { res.status(400).json({ error: err?.message || "無法開單" }); }
});

/**
 * 勾選的銀行明細「每筆各開一張」收付款單（老闆 2026-12-07）：整批都是老師的錢、或整批付給不同對象時，
 * 不用一筆一筆輸入。科目、專案、部門填一次，每一筆的對象由系統認（也可以從畫面指定）；認不出對象的略過。
 */
router.post("/bank-reconciliation/vouchers-each", financeOnly, async (req, res): Promise<void> => {
  try {
    const lineAccountId = Number(req.body?.lineAccountId);
    const projectId = Number(req.body?.projectId);
    if (!(lineAccountId > 0)) throw new Error("請選這批錢要記到哪個科目");
    if (!(projectId > 0)) throw new Error("請選專案");
    const departmentId = Number(req.body?.departmentId) > 0 ? Number(req.body.departmentId) : undefined;
    const chosen: Record<string, any> = req.body?.payees && typeof req.body.payees === "object" ? req.body.payees : {};
    const result = await db.transaction(async (tx) => {
      const { entries, deposit, statement } = await loadEntriesForVoucher(tx, Array.isArray(req.body?.ids) ? req.body.ids : []);
      const guess = await loadPayeeGuesser(tx);
      const created: Array<{ entryId: number; voucherId: number; voucherNumber: string; payee: string }> = [], skipped: Array<{ entryId: number; reason: string }> = [];
      for (const entry of entries) {
        const picked = chosen[String(entry.id)];
        const payee: Payee | null = picked && ["teacher", "customer", "supplier"].includes(picked.kind) && Number(picked.id) > 0
          ? { kind: picked.kind, id: Number(picked.id), name: String(picked.name ?? "") } : guess(entry);
        if (!payee) { skipped.push({ entryId: entry.id, reason: "認不出對方是誰" }); continue; }
        const text = [entry.description, counterpartyName(entry)].filter(Boolean).join(" ").slice(0, 200);
        const body = {
          voucherType: deposit ? "收款單" : "付款單", voucherDate: String(entry.transactionDate).slice(0, 10), description: text || undefined,
          projectId, departmentId, cashAccountId: statement.accountId,
          ...(payee.kind === "teacher" ? { teacherId: payee.id } : payee.kind === "customer" ? { customerId: payee.id } : { supplierId: payee.id }),
          items: [{ description: text, amount: entryAmount(entry), accountId: lineAccountId }],
        };
        const voucher = await postVoucher(tx, body, undefined, prepareVoucher(body));
        await linkVoucherToBankEntries(tx, [entry.id], voucher);
        if (payee.kind === "teacher") await autoLinkSubstituteRecord(tx, voucher, entryAmount(entry));
        created.push({ entryId: entry.id, voucherId: voucher.id, voucherNumber: voucher.voucherNumber, payee: payee.name });
      }
      return { created, skipped };
    });
    res.json(result);
  } catch (err: any) {
    console.error("Bank batch vouchers failed:", err);
    res.status(400).json({ error: friendlyCaughtError(err, "開單失敗，請確認資料後再試") });
  }
});

router.patch("/bank-statements/:id/status", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const { status } = req.body;
  const [row] = await db.update(bankStatementsTable).set({ status }).where(eq(bankStatementsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  res.json(row);
});

export default router;
