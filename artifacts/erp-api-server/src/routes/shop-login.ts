import { Router } from "express";
import crypto from "node:crypto";
import { pool } from "@workspace/erp-db";
import { hashPassword } from "../lib/auth";
import { shopIdentity } from "../lib/shop-identity";
import { loginRateLimit } from "../middleware/rate-limit";

const router = Router();

router.post("/public/shop-login", loginRateLimit, async (req, res) => {
  const member = await shopIdentity(req);
  if (!member) { res.status(401).json({ error: "請先使用商城管理者帳號登入" }); return; }
  const { rows: companies } = await pool.query("SELECT id, company_code FROM tenants ORDER BY id LIMIT 2");
  if (!companies.length) {
    res.json({ needsSetup: true, shopAdmin: { username: member.username, name: member.name, email: member.email } });
    return;
  }
  if (companies.length !== 1) {
    res.status(409).json({ error: "有多間公司，無法自動決定登入範圍，請使用 ERP 帳號登入" }); return;
  }
  const company = companies[0];
  // A dedicated linked identity avoids taking over an existing ERP user with the same username.
  const passwordHash = await hashPassword(crypto.randomBytes(48).toString("base64url"));
  const { rows } = await pool.query(
    `INSERT INTO admin_users (tenant_id, username, password_hash, display_name, role, shop_member_id)
     VALUES ($1, $2, $3, $4, 'owner', $5)
     ON CONFLICT (shop_member_id) DO UPDATE SET updated_at = now()
     RETURNING id, tenant_id, username, display_name, role, is_active`,
    [company.id, `shop_${member.id}_${crypto.randomBytes(8).toString("hex")}`, passwordHash, member.name || member.username, member.id],
  );
  const user = rows[0];
  if (!user.is_active || user.tenant_id !== company.id || user.role !== "owner") {
    res.status(403).json({ error: "此商城帳號的 ERP 公司管理權限已停用或變更，請聯絡公司管理者" }); return;
  }
  await new Promise<void>((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
  req.session.user = { id: user.id, username: user.username, displayName: user.display_name, role: "owner", tenantId: company.id, companyCode: company.company_code };
  req.session.shopMemberId = member.id;
  await new Promise<void>((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
  res.json({ needsSetup: false, user: req.session.user });
});

export default router;
