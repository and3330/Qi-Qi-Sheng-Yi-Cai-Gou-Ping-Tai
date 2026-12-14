import type { Request, Response, NextFunction } from "express";
import { loadTenant } from "../middleware/saas-guard";

/**
 * 育邦自己的客製串接（CM生活+ 電商、AI 大學）：只給公司編碼 83483621 使用（老闆 2026-12-06）。
 * 新註冊的公司不會有這些功能；其他公司要接自己的電商，等有需求再另外做接口。
 * 選單在前端同樣依公司編碼隱藏（hooks/use-menu-allowed.ts）。
 */
export const PRIVATE_INTEGRATION_COMPANY_CODE = "83483621";

export function isPrivateIntegrationCompany(companyCode: string | null | undefined): boolean {
  return companyCode === PRIVATE_INTEGRATION_COMPANY_CODE;
}

export async function privateIntegrationOnly(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenantId = (req as any).tenantId as number | undefined;
  const tenant = tenantId ? await loadTenant(tenantId) : null;
  if (!isPrivateIntegrationCompany(tenant?.companyCode)) {
    res.status(403).json({ error: "此功能未開放", code: "module_disabled", message: "這個串接是特定公司的客製功能。需要把自己的系統接進 ERP，請聯絡平台管理員。" });
    return;
  }
  next();
}
