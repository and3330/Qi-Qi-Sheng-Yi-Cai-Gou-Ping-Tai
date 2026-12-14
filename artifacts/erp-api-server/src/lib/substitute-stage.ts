/**
 * 代課代收代付走到哪一步（不碰資料庫，方便測試）。
 * waiting：等原老師把錢轉進公司；received：錢已入公司、還沒轉給代課老師；
 * done：已轉給代課老師；paid_first：公司已先轉給代課老師，原老師的錢還沒進來（要追）。
 */
export type SubstituteStage = "waiting" | "received" | "done" | "paid_first";
export const SUBSTITUTE_STAGE_LABEL: Record<SubstituteStage, string> = {
  waiting: "等原老師轉入", received: "已入公司，待轉給代課老師", done: "已轉給代課老師", paid_first: "已先轉給代課老師，原老師還沒轉入",
};
export function substituteStage(record: { receiptVoucherId?: number | null; paymentVoucherId?: number | null }): SubstituteStage {
  if (record.receiptVoucherId && record.paymentVoucherId) return "done";
  if (record.receiptVoucherId) return "received";
  if (record.paymentVoucherId) return "paid_first";
  return "waiting";
}

/** 整理登記的內容；有問題回錯誤訊息 */
export function parseSubstituteInput(raw: any): { error: string } | { value: { salesOrderId: number; originalTeacherId: number; substituteTeacherId: number; classDate: string; amount: number; companyFee: number; note: string | null } } {
  const id = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const salesOrderId = id(raw?.salesOrderId), originalTeacherId = id(raw?.originalTeacherId), substituteTeacherId = id(raw?.substituteTeacherId);
  const classDate = String(raw?.classDate ?? "").slice(0, 10);
  const amount = Math.round(Number(raw?.amount) * 100) / 100;
  if (!salesOrderId) return { error: "請指定是哪一張銷貨單" };
  if (!originalTeacherId) return { error: "請選原本的老師" };
  if (!substituteTeacherId) return { error: "請選代課的老師" };
  if (originalTeacherId === substituteTeacherId) return { error: "原本的老師和代課的老師不能是同一位" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(classDate) || Number.isNaN(Date.parse(classDate))) return { error: "請填代課日期" };
  if (!(amount > 0) || amount > 10_000_000) return { error: "請填代課費金額" };
  // 公司留存：沒填就是 0；要小於代課費（全部留下就沒有錢要轉給代課老師了）
  const feeText = String(raw?.companyFee ?? "").trim();
  const companyFee = feeText === "" ? 0 : Math.round(Number(feeText) * 100) / 100;
  if (!Number.isFinite(companyFee) || companyFee < 0) return { error: "公司留存金額不正確" };
  if (companyFee >= amount) return { error: "公司留存要小於代課費" };
  const note = String(raw?.note ?? "").trim().slice(0, 500) || null;
  return { value: { salesOrderId, originalTeacherId, substituteTeacherId, classDate, amount, companyFee, note } };
}
