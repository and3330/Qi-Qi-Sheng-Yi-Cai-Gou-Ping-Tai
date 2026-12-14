import { describe, expect, it } from "vitest";
import { checkNfcPunch, distanceMeters, isNfcToken, newNfcToken } from "../nfc-clock-in";

const office = { name: "台北辦公室", latitude: 25.033964, longitude: 121.564468, radiusMeters: 100 };
const atOffice = { lat: 25.0340, lng: 121.5645 };
const farAway = { lat: 24.1477, lng: 120.6736 };

describe("NFC 貼紙代碼", () => {
  it("每次產生都不一樣，而且只有網址安全字元", () => {
    const a = newNfcToken();
    const b = newNfcToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(isNfcToken(a)).toBe(true);
  });

  it("太短、有怪字元或不是文字的不算代碼", () => {
    expect(isNfcToken("abc")).toBe(false);
    expect(isNfcToken("a".repeat(20) + "/../x")).toBe(false);
    expect(isNfcToken(undefined)).toBe(false);
    expect(isNfcToken(12345678901234567890)).toBe(false);
  });
});

describe("碰貼紙後能不能打卡", () => {
  it("人在辦公室範圍內：成功，記下地點名稱", () => {
    expect(checkNfcPunch(office, atOffice, false)).toEqual({ ok: true, locationName: "台北辦公室" });
  });

  it("代碼被抄走在別的地方用：擋下，並說距離", () => {
    const result = checkNfcPunch(office, farAway, false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.error).toContain("台北辦公室");
      expect(result.error).toContain("公里");
    }
  });

  it("手機沒開定位：擋下，請對方開定位", () => {
    const result = checkNfcPunch(office, null, false);
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it("貼紙代碼已作廢或地點停用：擋下", () => {
    const result = checkNfcPunch(null, atOffice, false);
    expect(result).toMatchObject({ ok: false, status: 403 });
    if (!result.ok) expect(result.error).toContain("失效");
  });

  it("外勤例外名單：不檢查定位，但貼紙仍要有效", () => {
    expect(checkNfcPunch(office, null, true)).toEqual({ ok: true, locationName: "台北辦公室" });
    expect(checkNfcPunch(null, null, true).ok).toBe(false);
  });

  it("距離計算：同一點是 0，台北到台中約 130 多公里", () => {
    expect(distanceMeters(atOffice, atOffice)).toBe(0);
    const km = distanceMeters(atOffice, farAway) / 1000;
    expect(km).toBeGreaterThan(120);
    expect(km).toBeLessThan(150);
  });
});
