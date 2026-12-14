import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/shared/page-header";
import { call, money } from "@/lib/call";
import { SubstituteMoneyTrail, SubstituteStageBadge, type SubstituteList, type SubstituteStage } from "@/components/sales/substitute-records";

/** 代課代收代付清單：業務主管和財務看同一份，查哪些代課費進公司了、哪些已經轉給代課老師 */
export default function SubstitutesPage() {
  const { data, isLoading } = useQuery<SubstituteList>({ queryKey: ["substitute-records", "all"], queryFn: () => call("substitute-records") });
  const [stage, setStage] = useState<SubstituteStage | "">("");
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.records ?? []).filter(r => (!stage || r.stage === stage)
      && (!term || [r.originalTeacherName, r.substituteTeacherName, r.orderNumber, r.orderLabel, r.customerName, r.note].some(v => String(v ?? "").toLowerCase().includes(term))));
  }, [data, stage, search]);

  return (
    <div className="space-y-4">
      <PageHeader title="代課代收代付" description="老師請別的老師代課，代課費先進公司、再由公司轉給代課老師。在銷貨單上登記，這裡追每一筆走到哪。" />
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {(data?.summary ?? []).map(s => (
          <button key={s.stage} type="button" onClick={() => setStage(stage === s.stage ? "" : s.stage)} aria-pressed={stage === s.stage}
            className={`rounded-lg border p-3 text-left transition-colors hover:border-primary/60 ${stage === s.stage ? "border-primary bg-primary/5" : ""}`} data-testid={`filter-substitute-${s.stage}`}>
            <div className="text-xs text-muted-foreground">{s.label}</div>
            <div className="text-lg font-semibold">{s.count} 筆</div>
            <div className="text-sm text-muted-foreground">{money(s.amount)}</div>
          </button>
        ))}
      </div>
      <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="找老師、銷貨單號、客戶、備註" className="max-w-sm" aria-label="搜尋代課紀錄" />
      <Card><CardContent className="p-0 overflow-x-auto">
        <Table>
          <TableHeader><TableRow>
            <TableHead>代課日期</TableHead><TableHead>原本的老師 → 代課老師</TableHead><TableHead className="text-right">代課費</TableHead><TableHead className="text-right">公司留存</TableHead><TableHead className="text-right">轉給代課老師</TableHead>
            <TableHead>銷貨單</TableHead><TableHead>錢走到哪</TableHead><TableHead>狀態</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map(r => (
              <TableRow key={r.id} data-testid={`row-substitute-${r.id}`}>
                <TableCell className="whitespace-nowrap">{r.classDate}</TableCell>
                <TableCell><div className="font-medium">{r.originalTeacherName} → {r.substituteTeacherName}</div>{r.note && <div className="text-xs text-muted-foreground">{r.note}</div>}</TableCell>
                <TableCell className="text-right whitespace-nowrap">{money(r.amount)}</TableCell>
                <TableCell className="text-right whitespace-nowrap">{r.companyFee > 0 ? money(r.companyFee) : "-"}</TableCell>
                <TableCell className="text-right whitespace-nowrap">{money(r.payoutAmount)}</TableCell>
                <TableCell><Link className="text-primary underline" href={`/sales/orders/${r.salesOrderId}`}>{r.orderNumber ?? `#${r.salesOrderId}`}</Link><div className="text-xs text-muted-foreground">{[r.customerName, r.orderLabel].filter(Boolean).join("・")}</div></TableCell>
                <TableCell><SubstituteMoneyTrail record={r} /></TableCell>
                <TableCell><SubstituteStageBadge record={r} /></TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && <TableRow><TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">{isLoading ? "載入中…" : stage || search ? "沒有符合的代課紀錄" : "還沒有代課登記。到銷貨單明細的「代課」區按「登記代課」。"}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
