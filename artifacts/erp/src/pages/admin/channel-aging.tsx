import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { call, money } from "@/lib/call";

/** 帳齡：每個通路還沒撥款的錢掛了多久。超過兩週的要去通路後台查為什麼還沒撥 */
interface Bucket { key: string; label: string }
interface AgingRow { channelId: number; name: string; amount: number; count: number; oldestDays: number | null; buckets: Record<string, { amount: number; count: number }> }

const toneOf = (key: string, count: number) => (count === 0 ? "text-muted-foreground" : key === "d31plus" ? "text-red-600 dark:text-red-400" : key === "d15_30" ? "text-amber-700 dark:text-amber-400" : "");

export function ChannelAgingCard({ onOpen }: { onOpen: (channelId: number) => void }) {
  const { data, isLoading } = useQuery({ queryKey: ["/integrations/channels/aging"], queryFn: () => call<{ today: string; buckets: Bucket[]; channels: AgingRow[] }>("integrations/channels/aging") });
  const rows = data?.channels ?? [];
  const buckets = data?.buckets ?? [];
  return (
    <div data-testid="channel-aging">
      <h3 className="text-sm font-medium mb-2">還沒撥款的錢掛了多久</h3>
      <Card><CardContent className="p-0 divide-y">
        {isLoading ? <p className="p-4 text-sm text-muted-foreground">讀取中…</p> : rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">目前沒有還沒撥款的錢。</p> : rows.map(row => (
          <button key={row.channelId} type="button" className="block w-full text-left p-3 hover:bg-muted/50 focus-visible:outline-none focus-visible:bg-muted/50" onClick={() => onOpen(row.channelId)}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium min-w-0 truncate">{row.name}</span>
              <span className="shrink-0 text-sm tabular-nums">{row.count} 筆・<span className="font-semibold">{money(row.amount)}</span></span>
            </div>
            <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-2">
              {buckets.map(bucket => {
                const cell = row.buckets[bucket.key] ?? { amount: 0, count: 0 };
                return (
                  <div key={bucket.key} className="rounded-md border px-2.5 py-1.5">
                    <p className="text-xs text-muted-foreground">{bucket.label}</p>
                    <p className={`text-sm font-semibold tabular-nums ${toneOf(bucket.key, cell.count)}`}>{money(cell.amount)}</p>
                    <p className="text-xs text-muted-foreground">{cell.count} 筆</p>
                  </div>
                );
              })}
            </div>
            {row.oldestDays !== null && row.oldestDays > 14 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">最久的一筆已經掛了 {row.oldestDays} 天，建議到通路後台查這筆為什麼還沒撥。</p>}
          </button>
        ))}
      </CardContent></Card>
      <p className="mt-1.5 text-xs text-muted-foreground">天數從訂單入帳那天算到今天。點通路可以看每一筆。</p>
    </div>
  );
}
