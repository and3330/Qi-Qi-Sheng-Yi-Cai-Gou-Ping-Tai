import { useSyncExternalStore } from "react";

/**
 * 全站「正在送出」追蹤（老闆 2026-12-06：有些按鈕點了資料庫還在跑，畫面沒反應，不知道有沒有點到）。
 *
 * auto-refresh 的 fetch 攔截器在每一個寫入 /api 的請求（POST/PATCH/PUT/DELETE）開始與結束時通知這裡：
 * - 頂端進度條與「處理中…」提示讀 useWritesInFlight()；
 * - Button 點下去後，看這次點擊有沒有送出寫入請求，有的話就鎖住按鈕、轉圈圈，直到那幾個請求都回來。
 */

// 背景自動發出、不是使用者按按鈕的寫入：不顯示處理中
const BACKGROUND_PATTERNS = [/\/erp-api\/ai\//, /\/erp-api\/anomaly-check/, /\/erp-api\/global-search/, /\/erp-api\/admin\/(login|logout)/, /\/erp-api\/auth\//, /\/preview(\?|$)/];

let nextId = 0;
const inFlight = new Map<number, Promise<unknown>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function isTrackedWrite(method: string, url: string): boolean {
  return ["POST", "PATCH", "PUT", "DELETE"].includes(method) && url.includes("/erp-api") && !BACKGROUND_PATTERNS.some((p) => p.test(url));
}

/** 攔截器用：登記一個寫入請求，請求結束（成功或失敗）自動移除 */
export function trackWrite<T>(request: Promise<T>): Promise<T> {
  const id = ++nextId;
  const settled = request.then(() => undefined, () => undefined);
  inFlight.set(id, settled);
  emit();
  settled.then(() => { inFlight.delete(id); emit(); });
  return request;
}

/** 目前已經登記過的最後一個請求編號；Button 點擊前記下來，之後比對這次點擊送出了哪些 */
export function lastWriteId(): number {
  return nextId;
}

/** 編號大於 since、而且還沒回來的請求；全部回來時 resolve。沒有就回 null */
export function writesSince(since: number): Promise<unknown> | null {
  const pending = [...inFlight.entries()].filter(([id]) => id > since).map(([, p]) => p);
  return pending.length ? Promise.all(pending) : null;
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function useWritesInFlight(): number {
  return useSyncExternalStore(subscribe, () => inFlight.size, () => 0);
}
