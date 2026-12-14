import { pool } from "@workspace/erp-db";
import { invalidateTenantCache } from "../middleware/saas-guard";
import { logger } from "./logger";
import { CREDITS_PER_PACK, CREDIT_PACK_TWD, PLANS, type PlanKey } from "./pricing";
import { newTradeNo, nextPaidUntil } from "./ecpay-pay";

export interface NewOrder {
  tenantId: number;
  kind: "subscription" | "credits";
  plan?: PlanKey;
  packs?: number;
}

export function orderAmount(order: NewOrder): number {
  return order.kind === "subscription" ? PLANS[order.plan ?? "monthly"].amountTwd : (order.packs ?? 1) * CREDIT_PACK_TWD;
}

export function orderItemName(order: NewOrder): string {
  return order.kind === "subscription"
    ? `神幫手 AI ERP ${PLANS[order.plan ?? "monthly"].label}方案`
    : `AI 點數 ${(order.packs ?? 1) * CREDITS_PER_PACK} 點`;
}

/** 建立待付款訂單（tenants、billing_orders 不在租戶隔離範圍，用擁有者連線） */
export async function createBillingOrder(order: NewOrder): Promise<{ tradeNo: string; amount: number; itemName: string }> {
  const tradeNo = newTradeNo();
  const amount = orderAmount(order);
  await pool.query(
    `INSERT INTO billing_orders (tenant_id, trade_no, kind, plan, packs, amount) VALUES ($1, $2, $3, $4, $5, $6)`,
    [order.tenantId, tradeNo, order.kind, order.kind === "subscription" ? (order.plan ?? "monthly") : null, order.kind === "credits" ? (order.packs ?? 1) : null, amount],
  );
  return { tradeNo, amount, itemName: orderItemName(order) };
}

export type SettleResult =
  | { ok: true; kind: string; alreadyPaid?: boolean }
  | { ok: false; reason: "not_found" | "amount_mismatch" };

/**
 * 綠界通知付款成功後入帳。整段在一個交易裡，訂單先鎖住：
 * 綠界會重送通知，同一張訂單只會入帳一次。
 */
export async function settleBillingOrder(input: { tradeNo: string; paidAmount: number; providerTradeNo: string; now?: Date }): Promise<SettleResult> {
  const now = input.now ?? new Date();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(`SELECT * FROM billing_orders WHERE trade_no = $1 FOR UPDATE`, [input.tradeNo]);
    const order = found.rows[0];
    if (!order) { await client.query("ROLLBACK"); return { ok: false, reason: "not_found" }; }
    if (order.status === "paid") { await client.query("ROLLBACK"); return { ok: true, kind: order.kind, alreadyPaid: true }; }
    if (Number(order.amount) !== input.paidAmount) {
      await client.query("ROLLBACK");
      logger.error({ tradeNo: input.tradeNo, expected: order.amount, paid: input.paidAmount }, "ecpay payment amount mismatch");
      return { ok: false, reason: "amount_mismatch" };
    }

    if (order.kind === "subscription") {
      const tenant = (await client.query(`SELECT paid_until, trial_ends_at FROM tenants WHERE id = $1 FOR UPDATE`, [order.tenant_id])).rows[0];
      const earlier = await client.query(
        `SELECT 1 FROM billing_orders WHERE tenant_id = $1 AND kind = 'subscription' AND status = 'paid' LIMIT 1`, [order.tenant_id]);
      const until = nextPaidUntil({
        now,
        paidUntil: tenant?.paid_until ? new Date(tenant.paid_until) : null,
        trialEndsAt: tenant?.trial_ends_at ? new Date(tenant.trial_ends_at) : null,
        plan: order.plan === "yearly" ? "yearly" : "monthly",
        firstPayment: earlier.rows.length === 0,
      });
      await client.query(`UPDATE tenants SET status = 'active', paid_until = $2 WHERE id = $1`, [order.tenant_id, until]);
    } else {
      const credits = Number(order.packs || 1) * CREDITS_PER_PACK;
      const updated = await client.query(`UPDATE tenants SET ai_credits = ai_credits + $2 WHERE id = $1 RETURNING ai_credits`, [order.tenant_id, credits]);
      await client.query(
        `INSERT INTO credit_transactions (tenant_id, delta, balance_after, reason, stripe_ref) VALUES ($1, $2, $3, $4, $5)`,
        [order.tenant_id, credits, updated.rows[0].ai_credits, `購買 AI 點數 ${order.packs || 1} 包（${credits} 點）`, `ecpay:${input.tradeNo}`],
      );
    }
    await client.query(`UPDATE billing_orders SET status = 'paid', paid_at = $2, provider_trade_no = $3 WHERE id = $1`, [order.id, now, input.providerTradeNo]);
    await client.query("COMMIT");
    invalidateTenantCache(Number(order.tenant_id));
    return { ok: true, kind: order.kind };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function markBillingOrderFailed(tradeNo: string): Promise<void> {
  await pool.query(`UPDATE billing_orders SET status = 'failed' WHERE trade_no = $1 AND status = 'pending'`, [tradeNo]);
}
