import { useEffect, useSyncExternalStore } from "react";

/**
 * 大字模式：給長輩用。開了以後商城前台的字整體放大約兩成（後台不受影響）。
 * 設定存在這台裝置的瀏覽器裡，不用登入也能用。
 */
const KEY = "qiqi_large_text";
const CLASS = "sf-large-text";
const listeners = new Set<() => void>();

function read(): boolean {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
}

export function setLargeText(on: boolean): void {
  try { if (on) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY); } catch { /* 無痕模式存不了就只在這次生效 */ }
  listeners.forEach((fn) => fn());
}

export function useLargeText(): boolean {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); window.addEventListener("storage", fn); return () => { listeners.delete(fn); window.removeEventListener("storage", fn); }; },
    read,
    () => false,
  );
}

/** 前台版面掛上這個；離開前台（例如進後台）就還原 */
export function useApplyLargeText(): boolean {
  const on = useLargeText();
  useEffect(() => {
    document.documentElement.classList.toggle(CLASS, on);
    return () => document.documentElement.classList.remove(CLASS);
  }, [on]);
  return on;
}
