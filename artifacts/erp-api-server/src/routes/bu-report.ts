import { Router, type IRouter } from "express";
import { and, eq, gte, inArray, lte, ne, notInArray } from "drizzle-orm";
import { db, accountsTable, departmentsTable, journalEntriesTable, projectsTable, vouchersTable } from "@workspace/erp-db";
import { requireAuth, requireRole } from "../middleware/require-auth";

const router: IRouter = Router();
const FINANCE_ROLES = ["owner", "admin", "finance_admin", "accountant"] as const;

interface JournalLine {
  accountId: number;
  debit?: number | string;
  credit?: number | string;
}

interface Totals {
  revenue: number;
  expense: number;
}

interface BuReportRow extends Totals {
  departmentId: number | null;
  name: string;
  /** 實收業績：期間內已確認收款單收到的錢（老闆 2026-12-04：真的收到錢才算業績） */
  received: number;
  netProfit: number;
  internalTransferOut: number;
  internalTransferIn: number;
  adjustedNet: number;
  projects: Array<Totals & { projectId: number; name: string; net: number; received: number }>;
}

router.get(
  "/reports/bu",
  requireAuth,
  requireRole(...FINANCE_ROLES),
  async (req, res): Promise<void> => {
    const startDate = typeof req.query.startDate === "string" ? req.query.startDate : "";
    const endDate = typeof req.query.endDate === "string" ? req.query.endDate : "";
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (!datePattern.test(startDate) || !datePattern.test(endDate) || startDate > endDate) {
      res.status(400).json({ error: "請提供有效的起訖日期" });
      return;
    }

    const [departments, projects, accounts, entries, receipts] = await Promise.all([
      db.select({ id: departmentsTable.id, name: departmentsTable.name })
        .from(departmentsTable)
        .where(eq(departmentsTable.isActive, true))
        .orderBy(departmentsTable.name),
      db.select({ id: projectsTable.id, name: projectsTable.name, departmentId: projectsTable.departmentId })
        .from(projectsTable)
        .orderBy(projectsTable.name),
      db.select({ id: accountsTable.id, accountType: accountsTable.accountType })
        .from(accountsTable)
        .where(inArray(accountsTable.accountType, ["Income", "Expense"])),
      db.select({
        lines: journalEntriesTable.lines,
        projectId: journalEntriesTable.projectId,
        departmentId: journalEntriesTable.departmentId,
        totalDebit: journalEntriesTable.totalDebit,
        isInternalTransfer: journalEntriesTable.isInternalTransfer,
        transferFromDepartmentId: journalEntriesTable.transferFromDepartmentId,
        transferToDepartmentId: journalEntriesTable.transferToDepartmentId,
      })
        .from(journalEntriesTable)
        .where(and(
          ne(journalEntriesTable.status, "Draft"),
          gte(journalEntriesTable.entryDate, startDate),
          lte(journalEntriesTable.entryDate, endDate),
        )),
      // 業績看實收：已確認的收款單（草稿、作廢的不算），照收款日期
      db.select({ totalAmount: vouchersTable.totalAmount, projectId: vouchersTable.projectId, departmentId: vouchersTable.departmentId })
        .from(vouchersTable)
        .where(and(
          eq(vouchersTable.voucherType, "Receipt"),
          notInArray(vouchersTable.status, ["草稿", "已作廢"]),
          gte(vouchersTable.voucherDate, startDate),
          lte(vouchersTable.voucherDate, endDate),
        )),
    ]);

    const accountTypes = new Map(accounts.map(account => [account.id, account.accountType]));
    const projectMap = new Map(projects.map(project => [project.id, project]));
    const totals = new Map<number | null, Totals>();
    const projectTotals = new Map<number, Totals>();
    const transferOut = new Map<number, number>();
    const transferIn = new Map<number, number>();
    const getTotals = (map: Map<number | null, Totals> | Map<number, Totals>, key: number | null) => {
      let value = map.get(key as never);
      if (!value) {
        value = { revenue: 0, expense: 0 };
        map.set(key as never, value);
      }
      return value;
    };

    for (const entry of entries) {
      if (entry.isInternalTransfer) {
        const amount = Number(entry.totalDebit);
        if (entry.transferFromDepartmentId != null) {
          transferOut.set(entry.transferFromDepartmentId, (transferOut.get(entry.transferFromDepartmentId) || 0) + amount);
        }
        if (entry.transferToDepartmentId != null) {
          transferIn.set(entry.transferToDepartmentId, (transferIn.get(entry.transferToDepartmentId) || 0) + amount);
        }
        continue;
      }

      let revenue = 0;
      let expense = 0;
      for (const line of entry.lines as JournalLine[]) {
        const debit = Number(line.debit || 0);
        const credit = Number(line.credit || 0);
        const type = accountTypes.get(line.accountId);
        if (type === "Income") revenue += credit - debit;
        if (type === "Expense") expense += debit - credit;
      }

      const project = entry.projectId ? projectMap.get(entry.projectId) : undefined;

      const attributed = new Set<number>();
      const attributedDepartmentId = entry.departmentId ?? project?.departmentId ?? null;
      const value = getTotals(totals, attributedDepartmentId);
      value.revenue += revenue;
      value.expense += expense;

      if (project && project.departmentId === attributedDepartmentId) {
        const projectValue = getTotals(projectTotals, project.id);
        projectValue.revenue += revenue;
        projectValue.expense += expense;
      }
    }

    // 實收業績的歸屬跟損益同一套：收款單自己的部門優先，沒有就看專案所屬部門
    const received = new Map<number | null, number>();
    const projectReceived = new Map<number, number>();
    for (const receipt of receipts) {
      const amount = Number(receipt.totalAmount) || 0;
      const project = receipt.projectId ? projectMap.get(receipt.projectId) : undefined;
      const departmentId = receipt.departmentId ?? project?.departmentId ?? null;
      received.set(departmentId, (received.get(departmentId) || 0) + amount);
      if (project && project.departmentId === departmentId) projectReceived.set(project.id, (projectReceived.get(project.id) || 0) + amount);
    }

    const makeProjects = (departmentId: number | null) => projects
      .filter(project => project.departmentId === departmentId)
      .map(project => {
        const value = projectTotals.get(project.id) || { revenue: 0, expense: 0 };
        return { projectId: project.id, name: project.name, ...value, net: value.revenue - value.expense, received: projectReceived.get(project.id) || 0 };
      });

    const result: BuReportRow[] = departments.map(department => {
      const value = totals.get(department.id) || { revenue: 0, expense: 0 };
      const netProfit = value.revenue - value.expense;
      const internalTransferOut = transferOut.get(department.id) || 0;
      const internalTransferIn = transferIn.get(department.id) || 0;
      return {
        departmentId: department.id,
        name: department.name,
        received: received.get(department.id) || 0,
        ...value,
        netProfit,
        internalTransferOut,
        internalTransferIn,
        adjustedNet: netProfit + internalTransferIn - internalTransferOut,
        projects: makeProjects(department.id),
      };
    });

    const unallocated = totals.get(null) || { revenue: 0, expense: 0 };
    result.push({
      departmentId: null,
      name: "未分配",
      received: received.get(null) || 0,
      ...unallocated,
      netProfit: unallocated.revenue - unallocated.expense,
      internalTransferOut: 0,
      internalTransferIn: 0,
      adjustedNet: unallocated.revenue - unallocated.expense,
      projects: makeProjects(null),
    });
    res.json(result);
  },
);

export default router;
