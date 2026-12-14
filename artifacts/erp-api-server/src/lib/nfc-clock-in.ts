import { randomBytes } from "node:crypto";

/**
 * NFC 貼紙打卡。
 * 貼紙裡只是一個網址，網址帶一組代碼。代碼可以被抄走，所以光有代碼不算數：
 * 還要手機定位落在那個打卡地點的範圍內（外勤例外名單除外）。
 */
export const NFC_METHOD = "nfc";

/** 24 個網址安全字元，約 144 bits，猜不到 */
export function newNfcToken(): string {
  return randomBytes(18).toString("base64url");
}

export function isNfcToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value);
}

export type LatLng = { lat: number; lng: number };

export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function distanceText(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里` : `${Math.round(meters)} 公尺`;
}

export type NfcZone = { name: string; latitude: number; longitude: number; radiusMeters: number };

export type NfcCheck =
  | { ok: true; locationName: string }
  | { ok: false; status: number; error: string };

/** 碰了貼紙之後，這次打卡算不算數 */
export function checkNfcPunch(zone: NfcZone | null, coords: LatLng | null, exempt: boolean): NfcCheck {
  if (!zone) return { ok: false, status: 403, error: "這張 NFC 貼紙已經失效，請改用打卡頁，並通知管理員更換貼紙" };
  if (exempt) return { ok: true, locationName: zone.name };
  if (!coords) return { ok: false, status: 400, error: "無法取得您的 GPS 位置，請開啟定位權限後再碰一次貼紙" };
  const distance = distanceMeters(coords, { lat: zone.latitude, lng: zone.longitude });
  if (distance > zone.radiusMeters) {
    return {
      ok: false,
      status: 403,
      error: `您不在「${zone.name}」的打卡範圍內：距離約 ${distanceText(distance)}（允許範圍 ${zone.radiusMeters} 公尺）`,
    };
  }
  return { ok: true, locationName: zone.name };
}
