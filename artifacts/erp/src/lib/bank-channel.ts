/**
 * 銀行對帳 → 金流通路撥款沖銷的入口。
 * 銀行明細上看到「綠界」「藍新」這類通路的撥款時，帶著日期、金額、銀行帳戶直接打開撥款沖銷視窗。
 */

export interface ChannelHint { id: number; name: string; methods: string[]; isActive: boolean }

export interface BankPayoutRequest { channelId: number; payoutDate: string; bankAmount: string; bankAccountId: string; statementId: number | null }

/** 公司名稱常見的尾巴，比對時拿掉（銀行摘要常只寫「綠界」） */
const NAME_TAIL = /(股份有限公司|有限公司|科技|金流|無卡分期)/g;

function keywords(channel: ChannelHint): string[] {
  const words = [channel.name, channel.name.replace(NAME_TAIL, ""), ...(channel.methods ?? [])];
  return [...new Set(words.map(w => w.trim().toLowerCase()).filter(w => w.length >= 2))];
}

/** 這筆銀行明細的摘要／對方戶名像不像某個通路的撥款；認不出來回 null */
export function channelForBankText<T extends ChannelHint>(channels: T[], ...texts: Array<string | null | undefined>): T | null {
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  if (!text.trim()) return null;
  return channels.find(c => c.isActive && keywords(c).some(word => text.includes(word))) ?? null;
}

/** 打開撥款沖銷視窗的網址 */
export function payoutLink(request: BankPayoutRequest): string {
  const params = new URLSearchParams({ tab: "channels", payoutChannel: String(request.channelId), payoutDate: request.payoutDate, bankAmount: request.bankAmount });
  if (request.bankAccountId) params.set("bankAccountId", request.bankAccountId);
  if (request.statementId) params.set("statement", String(request.statementId));
  return `/admin/integrations?${params.toString()}`;
}

/** 從網址讀回來；內容不對就當作沒有 */
export function readPayoutLink(search: string): BankPayoutRequest | null {
  const params = new URLSearchParams(search);
  const channelId = Number(params.get("payoutChannel"));
  const payoutDate = params.get("payoutDate") ?? "";
  const amount = Number(params.get("bankAmount"));
  if (!Number.isInteger(channelId) || channelId <= 0) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payoutDate) || !Number.isFinite(amount) || amount <= 0) return null;
  const bankAccountId = Number(params.get("bankAccountId"));
  const statementId = Number(params.get("statement"));
  return {
    channelId, payoutDate, bankAmount: String(amount),
    bankAccountId: Number.isInteger(bankAccountId) && bankAccountId > 0 ? String(bankAccountId) : "",
    statementId: Number.isInteger(statementId) && statementId > 0 ? statementId : null,
  };
}
