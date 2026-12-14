import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/call";

export interface CostOrder { id: number; orderNumber: string; customerName?: string | null; label?: string | null; projectId?: number | null }

const orderText = (o: CostOrder) => [o.orderNumber, o.customerName, o.label].filter(Boolean).join("・");

/**
 * 付款單「成本算到哪張銷貨單」（老闆 2026-12-02：付款單綁回銷貨單，服務成本不走進貨流程）。
 * 打單號、客戶或標題找銷貨單；選了之後，這張付款單沒有沖發票、沒有核對採購單的行，金額都算進那張銷貨單的成本。
 */
export function CostOrderPicker({ value, onChange, id }: { value: CostOrder | null; onChange: (order: CostOrder | null) => void; id?: string }) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<CostOrder[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) { setResults([]); return; }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      call<CostOrder[]>(`sales-orders?search=${encodeURIComponent(q)}`)
        .then(rows => { if (!cancelled) setResults((Array.isArray(rows) ? rows : []).slice(0, 20)); })
        .catch(() => { if (!cancelled) setResults([]); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [text]);

  if (value) {
    return (
      <div className="flex min-h-10 items-center gap-2 rounded-md border bg-muted/40 px-3 py-1 text-sm" data-testid="cost-order-chosen">
        <a className="min-w-0 flex-1 truncate text-primary underline" href={`/sales/orders/${value.id}`} target="_blank" rel="noreferrer">{orderText(value)}</a>
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="不綁銷貨單" onClick={() => onChange(null)}><X size={14} /></Button>
      </div>
    );
  }
  return (
    <div className="relative">
      <Input id={id} value={text} onChange={e => setText(e.target.value)} placeholder="不綁就留空；要綁請打銷貨單號、客戶或標題" autoComplete="off" data-testid="input-cost-order" />
      {text.trim().length >= 2 && (
        <ul className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-md border bg-popover text-sm shadow-md" role="listbox" aria-label="找到的銷貨單">
          {loading && <li className="px-3 py-2 text-muted-foreground">搜尋中…</li>}
          {!loading && results.length === 0 && <li className="px-3 py-2 text-muted-foreground">找不到銷貨單</li>}
          {!loading && results.map(o => (
            <li key={o.id}>
              <button type="button" role="option" aria-selected={false} className="block w-full px-3 py-2 text-left hover:bg-accent" onClick={() => { onChange(o); setText(""); setResults([]); }}>
                {orderText(o)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
