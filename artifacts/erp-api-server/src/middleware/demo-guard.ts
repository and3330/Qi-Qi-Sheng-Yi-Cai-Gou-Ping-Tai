import type { Request, Response, NextFunction } from "express";
import { loadTenant } from "./saas-guard";
import { DEMO_COMPANY_CODE } from "../lib/pricing";
import { isBlockedForDemo } from "../lib/demo-rules";

export async function sharedDemoGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenantId = (req as any).tenantId as number | undefined;
  if (!tenantId || !isBlockedForDemo(req.method, req.path)) { next(); return; }
  const tenant = await loadTenant(tenantId);
  if (tenant?.companyCode !== DEMO_COMPANY_CODE) { next(); return; }
  res.status(403).json({
    error: "共用試用帳號不能使用這個功能",
    code: "demo_restricted",
    message: "這是大家共用的試用帳號，帳號、密碼、金鑰、寄信與串接設定不開放。註冊自己的公司後就能使用。",
  });
}
