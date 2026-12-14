import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useWritesInFlight } from "@/lib/write-activity";

/**
 * 只要還有資料在送出（存檔、送出、過帳…），畫面最上方就有一條跑動的進度條；
 * 超過 0.3 秒還沒回來，右下角再出現「處理中…」，讓人知道剛剛那一下有點到、系統還在跑。
 */
export function WriteProgress() {
  const writes = useWritesInFlight();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!writes) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, [writes > 0]);
  if (!writes) return null;
  return (
    <>
      <div className="fixed inset-x-0 top-0 z-[9999] h-1 overflow-hidden bg-primary/20 pointer-events-none" role="progressbar" aria-label="資料處理中">
        <div className="h-full w-1/3 bg-primary animate-[write-progress_1.1s_ease-in-out_infinite]" />
      </div>
      {slow && (
        <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 md:bottom-4 z-[9999] flex items-center gap-2 rounded-full border bg-background px-4 py-2 text-sm shadow-lg pointer-events-none" role="status" aria-live="polite">
          <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
          處理中，請稍候…
        </div>
      )}
      <style>{`@keyframes write-progress { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }`}</style>
    </>
  );
}
