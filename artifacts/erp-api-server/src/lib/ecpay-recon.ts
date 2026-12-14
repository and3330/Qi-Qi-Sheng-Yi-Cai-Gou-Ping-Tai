import { checkMacValue } from "./ecpay-pay";

/**
 * 綠界全方位金流「下載特店對帳媒體檔」（TradeNoAio）：依撥款日期把對帳檔抓回來。
 * 規格依官方文件 https://developers.ecpay.com.tw/?p=2896 。
 *
 * 這裡只負責「抓檔」：抓回來的 CSV 交給原本的撥款報表比對（payment-channel-report），
 * 入帳仍然要人看過、填存摺金額後才會做，這個檔案不碰資料庫也不入帳。
 *
 * 用舊版格式（MediaFormated=0）：三種格式裡只有它帶「撥款日期」這一欄。
 */
const PRODUCTION_URL = "https://vendor.ecpay.com.tw/PaymentMedia/TradeNoAio";
const STAGE_URL = "https://vendor-stage.ecpay.com.tw/PaymentMedia/TradeNoAio";

export interface EcpayReconConfig { merchantId: string; hashKey: string; hashIV: string; isStage: boolean }

/** 一次最多抓幾天（官方沒有寫上限，自己設一個保守的範圍，免得一次拉太大） */
export const RECON_MAX_DAYS = 31;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (date: string): number => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/** 日期範圍有問題就回要給人看的原因；沒問題回 null */
export function reconRangeProblem(from: string, to: string): string | null {
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || Number.isNaN(dayNumber(from)) || Number.isNaN(dayNumber(to))) return "請填撥款日期的起訖（例如 2026-12-01 到 2026-12-07）";
  if (from > to) return "起日不能晚於迄日";
  if (dayNumber(to) - dayNumber(from) + 1 > RECON_MAX_DAYS) return `一次最多抓 ${RECON_MAX_DAYS} 天，請縮小日期範圍`;
  return null;
}

/** 送給綠界的表單欄位（含檢查碼） */
export function buildReconRequest(config: EcpayReconConfig, from: string, to: string): { url: string; fields: Record<string, string> } {
  const fields: Record<string, string> = {
    MerchantID: config.merchantId,
    DateType: "4", // 依撥款日期
    BeginDate: from,
    EndDate: to,
    MediaFormated: "0",
    CharSet: "2", // UTF-8
  };
  fields.CheckMacValue = checkMacValue(fields, config.hashKey, config.hashIV);
  return { url: config.isStage ? STAGE_URL : PRODUCTION_URL, fields };
}

/** 回來的位元組轉成文字：先當 UTF-8，讀出亂碼就改用 Big5 */
export function decodeReconBody(bytes: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  if (!utf8.includes("�")) return utf8;
  try { return new TextDecoder("big5").decode(bytes); } catch { return utf8; }
}

export interface ReconFile { text: string; dataRows: number }

/**
 * 檢查綠界回的內容是不是對帳檔。
 * - 不是 CSV（例如被擋 IP 時回的網頁或錯誤字串）：丟出綠界回的前一小段文字
 * - 只有標題列加一列、而且那一列只有備註有字：那是綠界的錯誤訊息，原樣丟出
 * - 只有標題列：這段期間沒有撥款，dataRows = 0
 */
export function inspectReconText(text: string): ReconFile {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== "");
  const plain = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (lines.length === 0) throw new Error("綠界沒有回任何內容，請稍後再試");
  const header = lines[0];
  if (/<html|<!doctype/i.test(text) || !header.includes(",") || !/訂單編號/.test(header)) {
    throw new Error(`綠界沒有回對帳檔，回的是：「${plain || "（空白）"}」。常見原因：金鑰填錯、綠界後台還沒把本系統的 IP 加進允許清單，或一分鐘內抓了第二次`);
  }
  if (lines.length === 2) {
    const cells = lines[1].split(",").map(cell => cell.replace(/^"|"$/g, "").trim());
    const filled = cells.filter(cell => cell !== "");
    // 錯誤時綠界只在備註欄放一段訊息，其他欄都是空的
    if (filled.length === 1 && !/^\d/.test(filled[0])) throw new Error(`綠界回報：${filled[0].slice(0, 200)}`);
  }
  return { text, dataRows: lines.length - 1 };
}

/** 向綠界抓對帳檔。fetchImpl 可以換掉，方便測試 */
export async function fetchEcpayRecon(config: EcpayReconConfig, from: string, to: string, fetchImpl: typeof fetch = fetch): Promise<ReconFile> {
  const problem = reconRangeProblem(from, to);
  if (problem) throw new Error(problem);
  const { url, fields } = buildReconRequest(config, from, to);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("連不上綠界，請稍後再試");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 10 * 1024 * 1024) throw new Error("綠界回的對帳檔超過 10 MB，請縮小日期範圍");
  const text = decodeReconBody(bytes);
  if (!response.ok) {
    const plain = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    throw new Error(`綠界拒絕了這次請求（HTTP ${response.status}）${plain ? `：「${plain}」` : ""}`);
  }
  return inspectReconText(text);
}
