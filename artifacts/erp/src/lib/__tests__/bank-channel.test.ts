import { describe, expect, it } from "vitest";
import { channelForBankText, payoutLink, readPayoutLink } from "../bank-channel";

const channels = [
  { id: 1, name: "綠界科技", methods: ["ecpay", "綠界"], isActive: true },
  { id: 2, name: "藍新金流", methods: ["newebpay", "藍新", "spgateway"], isActive: true },
  { id: 3, name: "Stripe", methods: ["stripe"], isActive: false },
];

describe("channelForBankText", () => {
  it("認得出摘要或對方戶名裡的通路", () => {
    expect(channelForBankText(channels, "匯入匯款", "綠界科技股份有限公司")?.id).toBe(1);
    expect(channelForBankText(channels, "藍新撥款 1201", null)?.id).toBe(2);
    expect(channelForBankText(channels, "ECPAY payout")?.id).toBe(1);
  });
  it("一般匯款與停用的通路不會被認成通路撥款", () => {
    expect(channelForBankText(channels, "匯入匯款", "王小明")).toBeNull();
    expect(channelForBankText(channels, "STRIPE PAYMENTS")).toBeNull();
    expect(channelForBankText(channels, null, "")).toBeNull();
  });
});

describe("payoutLink / readPayoutLink", () => {
  it("帶過去的日期、金額、帳戶讀得回來", () => {
    const request = { channelId: 1, payoutDate: "2026-11-20", bankAmount: "12345", bankAccountId: "61727", statementId: 8 };
    const link = payoutLink(request);
    expect(link.startsWith("/admin/integrations?")).toBe(true);
    expect(readPayoutLink(link.split("?")[1])).toEqual(request);
  });
  it("網址內容不對就不開視窗", () => {
    expect(readPayoutLink("tab=channels")).toBeNull();
    expect(readPayoutLink("payoutChannel=1&payoutDate=20261120&bankAmount=100")).toBeNull();
    expect(readPayoutLink("payoutChannel=1&payoutDate=2026-11-20&bankAmount=-5")).toBeNull();
    expect(readPayoutLink("payoutChannel=abc&payoutDate=2026-11-20&bankAmount=5")).toBeNull();
  });
});
