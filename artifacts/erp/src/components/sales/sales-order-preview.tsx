import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DocWindow } from "@/components/shared/doc-window";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";

/**
 * 銷貨單快速預覽（老闆 2026-12-09）：在清單按小眼睛就看到這張單的重點與品項，不用點進去。
 * 用的是清單已經載入的資料，所以一按就出來；可以用上一張、下一張連著看。
 */
const money = (value: unknown) => `$${(Number(value) || 0).toLocaleString()}`;

/** 品項一行要顯示的數字：小計沒存的用數量乘單價 */
export function previewLine(item: any): { name: string; code: string; quantity: number; unit: string; rate: number; amount: number; summary: string } {
  const quantity = Number(item?.quantity ?? item?.qty) || 0;
  const rate = Number(item?.rate) || 0;
  return {
    name: String(item?.itemName || item?.name || "").trim() || "（沒有品名）", code: String(item?.code || "").trim(),
    quantity, unit: String(item?.unit || "").trim(), rate,
    amount: Number(item?.amount) || Math.round(quantity * rate * 100) / 100, summary: String(item?.summary || "").trim(),
  };
}

export function SalesOrderPreview({ order, statusLabel, handlerName, onClose, onOpen, onPrev, onNext }: {
  order: any | null; statusLabel: (status: string) => string; handlerName?: string;
  onClose: () => void; onOpen: (order: any) => void; onPrev?: () => void; onNext?: () => void;
}) {
  const lines = Array.isArray(order?.items) ? order.items.map(previewLine) : [];
  const outstanding = Number(order?.outstandingAmount) || 0;
  const showOutstanding = order && order.status !== "Draft" && order.status !== "Cancelled";
  const facts: Array<[string, string]> = order ? [
    ["客戶", order.customerName || "-"], ["訂單日期", order.orderDate || "-"], ["交貨日期", order.deliveryDate || "-"],
    ["分類", order.templateName || "未分類"], ["承辦人", handlerName || "-"], ["發票號碼", (order.invoiceNumbers || []).join("、") || "-"],
  ] : [];

  return (
    <DocWindow
      open={!!order}
      onClose={onClose}
      name="銷貨單預覽"
      number={order?.orderNumber}
      status={order ? <Badge variant={order.status === "Completed" ? "default" : order.status === "Cancelled" ? "destructive" : "secondary"}>{statusLabel(order.status)}</Badge> : undefined}
      wide
      footer={<>
        <div className="mr-auto flex gap-1">
          <Button variant="outline" size="sm" className="min-h-11 md:min-h-9" disabled={!onPrev} onClick={onPrev}><ChevronLeft className="h-4 w-4 mr-1" />上一張</Button>
          <Button variant="outline" size="sm" className="min-h-11 md:min-h-9" disabled={!onNext} onClick={onNext}>下一張<ChevronRight className="h-4 w-4 ml-1" /></Button>
        </div>
        <Button variant="outline" onClick={onClose}>關閉</Button>
        <Button onClick={() => order && onOpen(order)}><ExternalLink className="h-4 w-4 mr-1.5" />開啟完整單據</Button>
      </>}
    >
      {order && (
        <div className="space-y-4">
          {order.label && <div className="text-sm text-blue-600 break-words">{order.label}</div>}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-3">
            {facts.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="truncate font-medium" title={value}>{value}</dd>
              </div>
            ))}
          </dl>

          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">品項</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">數量</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">單價</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">小計</th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">這張單沒有品項</td></tr>}
                {lines.map((line: ReturnType<typeof previewLine>, index: number) => (
                  <tr key={index} className="border-t align-top">
                    <td className="px-3 py-2">
                      <div className="break-words">{line.name}</div>
                      {(line.code || line.summary) && <div className="text-xs text-muted-foreground break-words">{[line.code, line.summary].filter(Boolean).join("　")}</div>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{line.quantity.toLocaleString()}{line.unit && ` ${line.unit}`}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{money(line.rate)}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{money(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-baseline justify-end gap-x-6 gap-y-1 text-sm">
            {showOutstanding && <span className={outstanding > 0 ? "text-amber-600" : "text-emerald-600"}>{outstanding > 0 ? `未收 ${money(outstanding)}` : "已收清"}</span>}
            <span>總額 <span className="text-lg font-bold tabular-nums">{money(order.totalAmount)}</span></span>
          </div>

          {order.remarks && (
            <div className="rounded-lg bg-muted/40 p-3 text-sm">
              <div className="mb-1 text-xs text-muted-foreground">備註</div>
              <div className="whitespace-pre-wrap break-words">{order.remarks}</div>
            </div>
          )}
        </div>
      )}
    </DocWindow>
  );
}
