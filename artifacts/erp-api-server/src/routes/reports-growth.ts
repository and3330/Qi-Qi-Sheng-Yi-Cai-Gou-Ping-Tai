import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/erp-db";
import { requireAuth, requireRole } from "../middleware/require-auth";
import { listCashAccounts } from "../lib/cash-accounts";
import { todayTaipei } from "../lib/inventory-journal";
import { computeGrowth, parseMonthsParam, sameDayLastYear, type CashMonthRow, type CustomerMonthRow } from "../lib/growth-metrics";

/**
 * 成長分析：營收成長、客戶回購、經常性收入估計、現金可撐幾個月、客戶集中度。
 * 只讀現有的表（銷貨單、客戶、分錄、科目），計算都在 lib/growth-metrics.ts。
 * 權限跟其他財務管理報表一樣（裡面有現金餘額）：老闆、系統管理員、財務長、會計。
 */
const router: IRouter = Router();

const financeReportAccess = [
  requireAuth,
  requireRole("owner", "admin", "finance_admin", "accountant"),
] as const;

const rowsOf = <T>(result: unknown): T[] => ((result as { rows?: T[] })?.rows ?? (result as T[]) ?? []);

router.get("/reports/growth", ...financeReportAccess, async (req, res): Promise<void> => {
  const parsed = parseMonthsParam(req.query.months);
  if (!parsed.ok) { res.status(400).json({ error: parsed.error }); return; }
  const today = todayTaipei();
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const lastYearToday = sameDayLastYear(today);
  const lastYearStart = `${lastYearToday.slice(0, 4)}-01-01`;

  try {
    // 草稿、已取消的訂單不是業績，不算進來（跟銷售分析同一個口徑）。
    // 要判斷「第一次下單」和「以前買過」，所以客戶的月份要看全部期間，不能只看最近幾個月。
    const customerMonths = rowsOf<CustomerMonthRow>(await db.execute(sql`
      SELECT so.customer_id AS "customerId", COALESCE(c.name, '(客戶已刪除)') AS name,
             substr(so.order_date, 1, 7) AS month, COUNT(*)::int AS orders, COALESCE(SUM(so.total_amount), 0)::float AS amount
      FROM sales_orders so LEFT JOIN customers c ON c.id = so.customer_id
      WHERE so.status NOT IN ('Draft', 'Cancelled')
        AND so.order_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
        AND so.order_date <= ${today}
      GROUP BY 1, 2, 3
    `));

    const [ytd] = rowsOf<{ thisYear: number; lastYear: number }>(await db.execute(sql`
      SELECT COALESCE(SUM(CASE WHEN order_date >= ${yearStart} AND order_date <= ${today} THEN total_amount END), 0)::float AS "thisYear",
             COALESCE(SUM(CASE WHEN order_date >= ${lastYearStart} AND order_date <= ${lastYearToday} THEN total_amount END), 0)::float AS "lastYear"
      FROM sales_orders
      WHERE status NOT IN ('Draft', 'Cancelled') AND order_date >= ${lastYearStart} AND order_date <= ${today}
    `));

    // 現金科目：跟現金流量表、收付款選帳戶用同一套判斷
    const cashAccounts = await listCashAccounts(db);
    const cashIds = cashAccounts.map(a => a.id);
    let openingBalance = 0;
    let monthlyNet: CashMonthRow[] = [];
    if (cashIds.length > 0) {
      const idList = sql.join(cashIds.map(id => sql`${id}`), sql`, `);
      const [opening] = rowsOf<{ balance: number }>(await db.execute(sql`
        SELECT COALESCE(SUM(balance), 0)::float AS balance FROM accounts WHERE id IN (${idList})
      `));
      openingBalance = Number(opening?.balance || 0);
      // 現金餘額 = 科目開帳餘額 + 非草稿分錄的借方 − 貸方（跟現金流量表的期末現金同一個算法）
      monthlyNet = rowsOf<CashMonthRow>(await db.execute(sql`
        SELECT substr(je.entry_date, 1, 7) AS month,
               COALESCE(SUM(COALESCE((line->>'debit')::numeric, 0) - COALESCE((line->>'credit')::numeric, 0)), 0)::float AS net
        FROM journal_entries je
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(je.lines) = 'array' THEN je.lines ELSE '[]'::jsonb END) line
        WHERE je.status <> 'Draft'
          AND je.entry_date <= ${today}
          AND (line->>'accountId') ~ '^[0-9]{1,9}$'
          AND (line->>'accountId')::int IN (${idList})
        GROUP BY 1
      `));
    }

    // 舊系統搬來的歷史單據放在另一張表，這裡只回報有幾張、涵蓋哪段期間，不併入計算
    let legacy: { count: number; firstDate: string | null; lastDate: string | null } = { count: 0, firstDate: null, lastDate: null };
    try {
      const [row] = rowsOf<{ count: number; firstDate: string | null; lastDate: string | null }>(await db.execute(sql`
        SELECT count(*)::int AS count, min(doc_date) AS "firstDate", max(doc_date) AS "lastDate" FROM legacy_documents
      `));
      if (row) legacy = { count: Number(row.count || 0), firstDate: row.firstDate ?? null, lastDate: row.lastDate ?? null };
    } catch (err) {
      (req as any).log?.warn({ err: (err as Error)?.message }, "growth report: legacy document count failed");
    }

    const result = computeGrowth({
      today,
      months: parsed.months,
      customerMonths,
      ytd: { thisYear: Number(ytd?.thisYear || 0), lastYear: Number(ytd?.lastYear || 0) },
      cash: { accountCount: cashIds.length, openingBalance, monthlyNet },
    });

    res.json({
      ...result,
      cashAccounts: cashAccounts.map(a => ({ accountNumber: a.accountNumber, accountName: a.accountName })),
      legacy,
      computedAt: new Date().toISOString(),
    });
  } catch (err) {
    (req as any).log?.error({ err: (err as Error)?.message }, "growth report failed");
    res.status(500).json({ error: "成長分析計算失敗，請稍後重試" });
  }
});

export default router;
