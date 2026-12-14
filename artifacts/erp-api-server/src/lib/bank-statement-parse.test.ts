import { describe, it, expect } from "vitest";
import { parseBankDate, parseBankAmount, parseBankCsv, parseCathayPdfText, decodeBankText, greedyMatch, matchTransferWithFee } from "./bank-statement-parse";

describe("parseBankDate", () => {
  it("民國年與西元", () => {
    expect(parseBankDate("1151102")).toBe("2026-11-02");
    expect(parseBankDate("115/11/2")).toBe("2026-11-02");
    expect(parseBankDate("115.11.02")).toBe("2026-11-02");
    expect(parseBankDate("2026/11/02")).toBe("2026-11-02");
    expect(parseBankDate("2026-11-02 13:05")).toBe("2026-11-02");
    expect(parseBankDate("20261102")).toBe("2026-11-02");
    expect(parseBankDate("1150231")).toBeNull();
    expect(parseBankDate("合計")).toBeNull();
  });
  it("金額", () => {
    expect(parseBankAmount("1,234.50")).toBe(1234.5);
    expect(parseBankAmount("")).toBe(0);
    expect(parseBankAmount("(15)")).toBe(-15);
    expect(parseBankAmount("abc")).toBeNull();
  });
});

describe("parseBankCsv", () => {
  it("國泰網銀格式：提出／存入、民國日期、前面有帳戶資訊列", () => {
    const csv = [
      "帳戶：,123456789012,自2026/11/01至2026/11/30",
      "序號,帳務日,提出金額,存入金額,餘額,存摺摘要,對方帳號,備註",
      '1,1151102,,"6,810.00","177,979.00",電子轉帳,0003199700000000,甲公司',
      '2,1151102,"10,000.00",,"167,979.00",電子轉出,0000300500000000,',
      "3,1151102,15.00,,167964.00,跨行費用,,",
      ",,,,,目前累計,,",
    ].join("\n");
    const r = parseBankCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.accountNumber).toBe("123456789012");
    expect(r.periodStart).toBe("2026-11-01");
    expect(r.rows).toHaveLength(3);
    expect(r.rows[0]).toMatchObject({ transactionDate: "2026-11-02", credit: 6810, debit: 0, balance: 177979, description: "電子轉帳", counterparty: "甲公司 0003199700000000" });
    expect(r.rows[2]).toMatchObject({ debit: 15, credit: 0 });
    expect(r.openingBalance).toBe(171169);
    expect(r.closingBalance).toBe(167964);
  });
  it("單一金額欄（負數為支出）", () => {
    const r = parseBankCsv("date,description,amount\n2026-11-03,fee,-15\n2026-11-04,in,100");
    expect(r.rows.map(x => [x.debit, x.credit])).toEqual([[15, 0], [0, 100]]);
  });
  it("Big5 編碼", () => {
    // 「日期」的 Big5 = A4E9 B4C1
    const buf = new Uint8Array([0xa4, 0xe9, 0xb4, 0xc1, 0x0a]);
    expect(decodeBankText(buf).startsWith("日期")).toBe(true);
  });
});

describe("parseCathayPdfText", () => {
  // 模擬 unpdf 抽出的國泰企業網銀明細文字（含康熙部首字、欄位換行、跨頁頁首頁尾）
  const text = [
    "=== page 1 ===",
    "帳⼾： 123456789012 ⼾名： 測試公司 ⾃2026/11/01⾄2026/11/30 明細",
    "序號 帳務⽇ 提出⾦額 存入⾦額 餘額 存摺摘要 對⽅帳號 備註 虛擬帳號 ⽀票號碼 交易分⾏ 交易⽇ 時間",
    "1 1151102 6,810.00 177,979.00 電⼦轉帳 0003199700000000 甲媒體有限公司 館前分⾏ 1151102 133644",
    "2 1151102 2,400.00 175,579.00 網銀轉帳 0000699500000000 某社區發展協會 ⾃動化交",
    "易",
    "1151102 210157",
    "3 1151103 1,639.00 177,218.00 匯入匯款 綠界科技股份有限公司",
    "8071262匯款若有疑",
    "問，請洽信",
    "板橋分⾏ 1151103 110335",
    "2026/12/5 下午5:17 國泰世華 企業網路銀⾏",
    "https://example.invalid/Index.aspx 1/2",
    "=== page 2 ===",
    "序號 帳務⽇ 提出⾦額 存入⾦額 餘額 存摺摘要 對⽅帳號 備註 虛擬帳號 ⽀票號碼 交易分⾏ 交易⽇ 時間",
    "4 1151116 33,000.00 144,218.00 電⼦轉帳 0000000100000000 某某⼤飯店股份有",
    "限公司",
    "館前分⾏ 1151116 075004",
    "5 1151116 15.00 144,203.00 跨⾏費⽤ 館前分⾏ 1151116 075004",
    "帳⼾： 123456789012 ⼾名： 測試公司 ⾃2026/11/01⾄2026/11/30 明細",
    "⽬前累計【提出 3筆，總⾦額 : 35,415.00】 【存入 2筆，總⾦額 : 8,449.00】",
    "1.本表係由⽤⼾電腦⾃⾏列印",
  ].join("\n");

  it("解析明細、方向、期初期末", () => {
    const r = parseCathayPdfText(text);
    expect(r.errors).toEqual([]);
    expect(r.accountNumber).toBe("123456789012");
    expect(r.periodStart).toBe("2026-11-01");
    expect(r.periodEnd).toBe("2026-11-30");
    expect(r.rows).toHaveLength(5);
    expect(r.rows[0]).toMatchObject({ credit: 6810, debit: 0, description: "電子轉帳", counterparty: "甲媒體有限公司 0003199700000000" });
    expect(r.rows[1]).toMatchObject({ debit: 2400, counterparty: "某社區發展協會 0000699500000000" });
    expect(r.rows[2]).toMatchObject({ credit: 1639, description: "匯入匯款", counterparty: "綠界科技股份有限公司 8071262匯款若有疑問,請洽信" });
    expect(r.rows[3]).toMatchObject({ transactionDate: "2026-11-16", debit: 33000, counterparty: "某某大飯店股份有限公司 0000000100000000" });
    expect(r.rows[4]).toMatchObject({ debit: 15, description: "跨行費用", counterparty: null });
    expect(r.openingBalance).toBe(171169);
    expect(r.closingBalance).toBe(144203);
  });

  it("第一筆是提出時靠頁尾合計判斷", () => {
    const t = [
      "1 1151102 100.00 900.00 電⼦轉出 館前分⾏ 1151102 133644",
      "2 1151102 50.00 950.00 跨⾏轉入 館前分⾏ 1151102 133645",
      "⽬前累計【提出 1筆，總⾦額 : 100.00】 【存入 1筆，總⾦額 : 50.00】",
    ].join("\n");
    const r = parseCathayPdfText(t);
    expect(r.rows.map(x => [x.debit, x.credit])).toEqual([[100, 0], [0, 50]]);
    expect(r.openingBalance).toBe(1000);
  });
});

describe("greedyMatch", () => {
  it("同金額同方向、取日期最接近，一筆只配一次", () => {
    const entries = [
      { id: 1, date: "2026-11-10", signedAmount: -15 },
      { id: 2, date: "2026-11-18", signedAmount: -15 },
      { id: 3, date: "2026-11-02", signedAmount: 6810 },
      { id: 4, date: "2026-11-02", signedAmount: -6810 },
    ];
    const cands = [
      { key: 10, date: "2026-11-18", signedAmount: -15 },
      { key: 11, date: "2026-11-10", signedAmount: -15 },
      { key: 12, date: "2026-10-30", signedAmount: 6810 },
      { key: 13, date: "2026-12-30", signedAmount: -6810 },
    ];
    const m = greedyMatch(entries, cands);
    expect(m.get(1)?.key).toBe(11);
    expect(m.get(2)?.key).toBe(10);
    expect(m.get(3)?.key).toBe(12);
    expect(m.has(4)).toBe(false); // 超過 10 天
  });
});

describe("matchTransferWithFee", () => {
  it("轉出＋緊接的跨行費用 = 一張分錄", () => {
    const entries = [
      { id: 1, date: "2026-11-02", signedAmount: -10000, description: "電子轉出" },
      { id: 2, date: "2026-11-02", signedAmount: -15, description: "跨行費用" },
      { id: 3, date: "2026-11-10", signedAmount: -5000, description: "電子轉出" },
      { id: 4, date: "2026-11-10", signedAmount: -15, description: "跨行費用" },
    ];
    const cands = [{ key: 9, date: "2026-11-02", signedAmount: -10015 }, { key: 8, date: "2026-11-10", signedAmount: -5015 }];
    expect(matchTransferWithFee(entries, cands).map(([a, b, c]) => [a, b, c.key])).toEqual([[1, 2, 9], [3, 4, 8]]);
  });
});
