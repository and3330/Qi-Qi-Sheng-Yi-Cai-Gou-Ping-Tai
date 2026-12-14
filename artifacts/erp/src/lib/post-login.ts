/**
 * 登入後要回到哪一頁。目前只給 NFC 貼紙打卡用：
 * 員工碰了貼紙但手機還沒登入，登入完要直接回到打卡頁，不是首頁。
 * 只記站內、而且是允許清單裡的路徑，避免被拿來導去別的地方。
 */
const KEY = "erp.postLoginPath";
const ALLOWED = [/^\/nfc\/[A-Za-z0-9_-]{16,64}$/];

export function rememberPostLoginPath(path: string): void {
  if (!ALLOWED.some(re => re.test(path))) return;
  try { sessionStorage.setItem(KEY, path); } catch { /* 存不了就回首頁 */ }
}

/** 只讀不清：登入頁可能不只一處會導頁，清掉的動作交給目的頁自己做 */
export function postLoginPath(): string {
  try {
    const path = sessionStorage.getItem(KEY);
    if (path && ALLOWED.some(re => re.test(path))) return path;
  } catch { /* 讀不到就回首頁 */ }
  return "/";
}

export function clearPostLoginPath(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* 沒關係 */ }
}
