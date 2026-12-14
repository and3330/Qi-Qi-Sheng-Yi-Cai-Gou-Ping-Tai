/** 會用到客戶的單據（刪除客戶前要先檢查；資料表名稱是寫死的，不接受外部輸入） */
export const CUSTOMER_USAGE_TABLES = [
  { table: "quotations", label: "報價單" },
  { table: "sales_orders", label: "銷貨單" },
  { table: "delivery_notes", label: "出貨單" },
  { table: "sales_returns", label: "銷貨退回" },
  { table: "invoices", label: "發票" },
  { table: "vouchers", label: "收付款單" },
  { table: "payment_requests", label: "付款申請" },
  { table: "opportunities", label: "商機" },
  { table: "work_orders", label: "工單" },
] as const;

export interface CustomerUsage { label: string; count: number }

export function customerInUseMessage(used: CustomerUsage[]): string {
  const list = used.map(u => `${u.label} ${u.count} 張`).join("、");
  return `這個客戶已經有單據（${list}），不能刪除。不再往來的客戶請改用「停用」：資料和單據都會保留，只是開單時選不到。`;
}
