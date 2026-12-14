import { Router, type IRouter } from "express";
import { eq, or, ilike } from "drizzle-orm";
import { db, teachersTable, activitiesTable } from "@workspace/erp-db";
import { requireAuth, requireRole } from "../middleware/require-auth";
import { planTeacherRoster } from "../lib/teacher-roster-plan";

const router: IRouter = Router();
router.use("/teachers", requireAuth);

router.get("/teachers", async (req, res): Promise<void> => {
  const search = req.query.search as string | undefined;
  const status = req.query.status as string | undefined;

  let query = db.select().from(teachersTable);

  if (status) {
    query = query.where(eq(teachersTable.status, status)) as any;
  }

  if (search) {
    const term = `%${search}%`;
    query = query.where(
      or(
        ilike(teachersTable.name, term),
        ilike(teachersTable.teacherId, term),
        ilike(teachersTable.skills, term),
        ilike(teachersTable.position, term),
        ilike(teachersTable.phone, term),
        ilike(teachersTable.email, term),
      )
    ) as any;
  }

  const teachers = await query.orderBy(teachersTable.teacherId);
  res.json(teachers);
});

router.get("/teachers/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [teacher] = await db.select().from(teachersTable).where(eq(teachersTable.id, id));
  if (!teacher) { res.status(404).json({ error: "Teacher not found" }); return; }
  res.json(teacher);
});

router.post("/teachers", async (req, res): Promise<void> => {
  try {
    const [teacher] = await db.insert(teachersTable).values(req.body).returning();
    res.status(201).json(teacher);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/teachers/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const [teacher] = await db.update(teachersTable).set(req.body).where(eq(teachersTable.id, id)).returning();
    if (!teacher) { res.status(404).json({ error: "Teacher not found" }); return; }
    res.json(teacher);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/teachers/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [deleted] = await db.delete(teachersTable).where(eq(teachersTable.id, id)).returning();
  if (!deleted) { res.status(404).json({ error: "Teacher not found" }); return; }
  res.status(204).send();
});

router.post("/teachers/batch", async (req, res): Promise<void> => {
  const { teachers } = req.body;
  if (!Array.isArray(teachers) || teachers.length === 0) {
    res.status(400).json({ error: "teachers array is required" }); return;
  }
  try {
    const inserted = await db.insert(teachersTable).values(teachers).onConflictDoNothing({ target: [teachersTable.tenantId, teachersTable.teacherId] }).returning();
    res.status(201).json({ inserted: inserted.length, total: teachers.length });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * 匯入老師清冊（Excel 在瀏覽器讀好、整理成列送上來）。apply=false 只看會變什麼，apply=true 才寫入。
 * 規則在 lib/teacher-roster-plan.ts：對得上的只補空欄位，對不上的新增。回傳只有姓名與統計，不含銀行帳號。
 */
router.post("/teachers/import-roster", requireRole("owner", "admin", "hr_admin"), async (req, res): Promise<void> => {
  const rows = req.body?.rows;
  const apply = req.body?.apply === true;
  if (!Array.isArray(rows) || rows.length === 0) { res.status(400).json({ error: "清冊裡沒有資料" }); return; }
  if (rows.length > 5000) { res.status(400).json({ error: "一次最多 5000 列" }); return; }
  try {
    const plan = planTeacherRoster(rows, await db.select().from(teachersTable));
    const result = {
      applied: apply, total: rows.length - plan.skippedRows, created: plan.create.length, filled: plan.fill.length, matched: plan.matched,
      skippedRows: plan.skippedRows, bankDiffers: plan.bankDiffers.slice(0, 200), badAccount: plan.badAccount.slice(0, 200), ambiguous: plan.ambiguous.slice(0, 200),
      preview: { create: plan.create.slice(0, 1000).map((r) => r.name), fill: plan.fill.slice(0, 500).map((f) => ({ name: f.name, filled: f.filled })) },
    };
    if (!apply || (plan.create.length === 0 && plan.fill.length === 0)) { res.json(result); return; }
    let inserted = 0;
    await db.transaction(async (tx) => {
      for (let i = 0; i < plan.create.length; i += 200) {
        const done = await tx.insert(teachersTable).values(plan.create.slice(i, i + 200).map((r) => ({ ...r, status: "Active" })))
          .onConflictDoNothing({ target: [teachersTable.tenantId, teachersTable.teacherId] }).returning({ id: teachersTable.id });
        inserted += done.length;
      }
      for (const { id, set } of plan.fill) await tx.update(teachersTable).set(set).where(eq(teachersTable.id, id));
      await tx.insert(activitiesTable).values({
        type: "update", title: "匯入老師清冊", module: "HR",
        description: `${String(req.session?.user?.username || "API")} 匯入老師清冊：新增 ${inserted} 位、補資料 ${plan.fill.length} 位`,
      });
    });
    res.json({ ...result, created: inserted });
  } catch (err: any) {
    req.log?.error({ err: err?.message }, "teacher roster import failed");
    res.status(400).json({ error: "匯入失敗，資料沒有寫入，請稍後再試" });
  }
});

export default router;
