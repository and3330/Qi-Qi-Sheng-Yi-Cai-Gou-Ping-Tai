import { parseCaseTime } from "./icta-case";

/**
 * 代課登記 → ICTA PRO（講師平台）。老闆 2026-12-07：業務在 ERP 登記代課後，
 * ICTA PRO 直接通知代課老師、幫他排上那一天的課。只有設定了 ICTA PRO 連線的公司才會送（目前只有育邦）。
 * 這裡只做資料整理（不碰資料庫、不連線），方便測試。送出的格式對應 ICTA PRO 的 POST /api/partner/erp/substitutes。
 */
export interface SubstituteIctaPayload {
  externalRef: string; orderRef: string; originalTeacherId: number; substituteTeacherId: number;
  date: string; startTime?: string; endTime?: string; note?: string;
}
/** 存在代課紀錄 ictaSync 欄的送出結果 */
export interface SubstituteIctaSync {
  status: "sent" | "skipped" | "failed"; message: string; at: string;
  remoteId?: number; line?: boolean; inApp?: boolean;
}
export type SubstituteIctaBuild = { ok: true; payload: SubstituteIctaPayload } | { ok: false; reason: string };

/** ERP 老師編號「ICTA-12」→ ICTA PRO 的講師編號 12；不是從 ICTA PRO 同步來的老師回 null */
export const ictaTeacherNo = (teacherId: unknown): number | null => {
  const found = /^ICTA-(\d+)$/.exec(String(teacherId ?? "").trim());
  return found ? Number(found[1]) : null;
};

export function substituteToIcta(
  record: { id: number; classDate: string; note?: string | null },
  order: { orderNumber: string; caseTime?: string | null; extraFields?: unknown } | null,
  original: { name: string; teacherId: string } | null, substitute: { name: string; teacherId: string } | null,
): SubstituteIctaBuild {
  if (!order) return { ok: false, reason: "找不到銷貨單" };
  const sent = (order.extraFields as { ictaCase?: { id?: unknown } } | null)?.ictaCase;
  if (!sent || !(Number(sent.id) > 0)) return { ok: false, reason: "這張銷貨單還沒送件到 ICTA PRO，講師平台沒有這堂課。先在銷貨單按「送件到 ICTA PRO」，再回來按重送" };
  if (!original || !substitute) return { ok: false, reason: "找不到老師" };
  const a = ictaTeacherNo(original.teacherId), b = ictaTeacherNo(substitute.teacherId);
  if (!b) return { ok: false, reason: `代課的${substitute.name}不是 ICTA PRO 的講師（沒有平台帳號），沒辦法從平台通知，請另外聯絡` };
  if (!a) return { ok: false, reason: `原本的${original.name}不是 ICTA PRO 的講師，平台對不到是誰的課，請另外聯絡代課老師` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(record.classDate)) return { ok: false, reason: "代課日期格式不對" };
  return {
    ok: true,
    payload: {
      externalRef: String(record.id), orderRef: order.orderNumber, originalTeacherId: a, substituteTeacherId: b, date: record.classDate,
      ...parseCaseTime(order.caseTime), ...(record.note?.trim() ? { note: record.note.trim().slice(0, 500) } : {}),
    },
  };
}

/** ICTA PRO 的回覆 → 存在代課紀錄上的結果 */
export function substituteIctaResult(reply: any, now = new Date().toISOString()): SubstituteIctaSync {
  const remoteId = Number(reply?.substitute?.id);
  if (!Number.isInteger(remoteId) || remoteId <= 0) return { status: "failed", message: "講師平台沒有回傳代課編號，這次沒有送成功，請稍後按重送", at: now };
  if (reply?.created === false) return { status: "sent", message: "講師平台之前已經收過這筆代課，沒有重複通知", at: now, remoteId };
  const line = !!reply?.notified?.line, inApp = !!reply?.notified?.inApp;
  const how = line ? "已用 LINE 通知代課老師並排進行事曆" : inApp ? "已排進代課老師的行事曆並發站內通知（老師沒有綁 LINE，建議再電話確認）" : "已排進代課老師的行事曆，但通知沒有送到，請另外聯絡";
  return { status: "sent", message: how, at: now, remoteId, line, inApp };
}
