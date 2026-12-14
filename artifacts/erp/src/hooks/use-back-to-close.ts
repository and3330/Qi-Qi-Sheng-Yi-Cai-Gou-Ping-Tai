import { useEffect, useRef } from "react";

/**
 * 手機按「返回」鍵（Android 的返回、iPhone 的滑動返回）時，先關掉打開的選單或視窗，而不是整頁跳走。
 * 做法：打開時在瀏覽紀錄多放一筆，按返回就會回到這一筆之前，藉此關閉。
 * 用畫面上的按鈕關閉時，把多放的那一筆收回來。
 *
 * 視窗可以疊著開（單據裡再點開另一張單），所以用一個堆疊：按一次返回只關最上面那一層；
 * 我們自己收回紀錄造成的那一次「返回」不算，否則會連下面那一層一起關掉。
 */
interface Layer { marker: string; close: () => void }
const layers: Layer[] = [];
let selfBacks = 0;
let listening = false;

function onPop(): void {
  if (selfBacks > 0) { selfBacks -= 1; return; }
  const top = layers[layers.length - 1];
  if (top) top.close();
}

export function useBackToClose(open: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const marker = `overlay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const layer: Layer = { marker, close: () => close.current() };
    window.history.pushState({ overlay: marker }, "");
    layers.push(layer);
    if (!listening) { window.addEventListener("popstate", onPop); listening = true; }
    return () => {
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
      // 還停在我們放的那一筆（表示是用按鈕關的）才收回；已經換頁或已經按過返回就不動
      if (window.history.state?.overlay === marker) { selfBacks += 1; window.history.back(); }
    };
  }, [open]);
}
