import type { Request, Response, NextFunction } from "express";
import { pool } from "@workspace/erp-db";
import { shopIdentity } from "../lib/shop-identity";

/** A shop-linked ERP session cannot outlive the shop login or retain revoked permissions. */
export async function validateShopSession(req: Request, res: Response, next: NextFunction) {
  if (!req.session?.shopMemberId) { next(); return; }
  try {
    const member = await shopIdentity(req);
    const { rows } = await pool.query(
      "SELECT 1 FROM admin_users WHERE id=$1 AND tenant_id=$2 AND shop_member_id=$3 AND is_active=true AND role='owner'",
      [req.session.user?.id, req.session.user?.tenantId, member?.id ?? null],
    );
    if (!member || member.id !== req.session.shopMemberId || !rows.length) {
      await new Promise<void>((resolve, reject) => req.session.destroy(err => err ? reject(err) : resolve()));
      res.clearCookie("erp.sid");
      res.status(401).json({ error: "商城登入已失效或 ERP 權限已變更，請重新登入" });
      return;
    }
    next();
  } catch (err) { next(err); }
}
