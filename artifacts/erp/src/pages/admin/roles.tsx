import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, RotateCcw, Shield, ShieldCheck, Trash2, Users } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { navGroups, topLevelNavs, type NavGroup } from "@/components/layout/sidebar";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/lib/roles";

type Action = "view" | "create" | "edit" | "delete";
const ACTIONS: { key: Action; label: string }[] = [
  { key: "view", label: "檢視" },
  { key: "create", label: "新增" },
  { key: "edit", label: "修改" },
  { key: "delete", label: "刪除" },
];

interface CustomRole {
  id: string;
  name: string;
  description: string;
  baseRole: string;
  permissions: Record<string, Action[]>;
  userIds: number[];
}
interface BuiltinRole { role: string; name: string; description: string; customized: boolean; userCount: number; permissions: Record<string, Action[]> }
interface AccountRow { id: number; username: string; displayName: string; role: string; customRoleId: string | null; customRoleName: string | null }
interface PageRow { group: string; folder: string; label: string; path: string; roles: readonly string[] | null }

const BASE_ROLE_HINT: Record<string, string> = Object.fromEntries(
  ["viewer", "sales", "warehouse", "manager", "hr_admin", "accountant", "finance_admin"].map((r) => [r, `${ROLE_LABELS[r]}：${ROLE_DESCRIPTIONS[r]}`]),
);
/** 全部權限或另有規則、不能改的角色 */
const FIXED_ROLES = ["owner", "admin", "employee"];
const UNASSIGNABLE = ["owner", "admin", "super_admin", "employee"];

const api = async (path: string, init?: RequestInit) => {
  const response = await fetch(`/erp-api${path}`, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "操作失敗");
  return data;
};

/** 把選單攤平成一頁一列，權限表就照選單的分類排 */
function flattenPages(): PageRow[] {
  const rows: PageRow[] = [];
  const groups = [{ groupLabel: "AI", items: topLevelNavs } as NavGroup, ...navGroups.filter((g) => g.groupLabel !== "員工自助")];
  for (const group of groups) {
    for (const item of group.items) {
      if (item.children?.length) {
        for (const child of item.children) {
          if (child.path) rows.push({ group: group.groupLabel, folder: item.label, label: child.label, path: child.path, roles: child.roles ?? item.roles ?? null });
        }
      } else if (item.path) {
        rows.push({ group: group.groupLabel, folder: "", label: item.label, path: item.path, roles: item.roles ?? null });
      }
    }
  }
  // 同一頁可能出現在兩個地方（例如打卡），只留一列
  return rows.filter((row, i) => rows.findIndex((r) => r.path === row.path) === i);
}

/**
 * 簡單模式：一個模組（選單上的一個資料夾）一個開關，打開＝裡面的功能全部能用，關掉＝看不到。
 * 老闆 2026-11-19：權限勾選表太細搞不清楚，新增角色時只要決定每個模組能不能用。
 */
interface ModuleRow { key: string; group: string; label: string; pages: PageRow[] }
const ALL_ACTIONS: Action[] = ["view", "create", "edit", "delete"];

function groupModules(pages: PageRow[]): ModuleRow[] {
  const map = new Map<string, ModuleRow>();
  for (const page of pages) {
    const label = page.folder || page.label;
    const key = `${page.group}／${label}`;
    if (!map.has(key)) map.set(key, { key, group: page.group, label, pages: [] });
    map.get(key)!.pages.push(page);
  }
  return [...map.values()];
}

/** 伺服器端有角色限制的模組：要用這些，基礎角色得是對應的角色 */
const FINANCE_MODULES = ["會計作業", "收付款", "報表中心", "BI 決策中心"];
const HR_MODULES = ["組織與員工", "出勤與打卡"];
const PAYROLL_MODULES = ["薪資與保險"];
const MANAGER_MODULES = ["AI 助理", "模板設定", "審批與通知"];

/** 依打開的模組自動挑基礎角色：挑能讓這些模組都用得了、其餘權限最少的那一個 */
function pickBaseRole(onLabels: string[]): { role: string; conflict: string | null } {
  const any = (list: string[]) => onLabels.some((label) => list.includes(label));
  const finance = any(FINANCE_MODULES);
  if (any(HR_MODULES)) {
    return {
      role: "hr_admin",
      conflict: finance ? "人事（組織與員工、出勤與打卡）和財務（會計、收付款、報表）不能放在同一個自訂角色：系統先用「人資」當基礎，財務模組會打不開。請關掉其中一邊；兩邊都要管的人，帳號要設成「系統管理員」。" : null,
    };
  }
  if (any(PAYROLL_MODULES)) return { role: "finance_admin", conflict: null };
  if (finance) return { role: "accountant", conflict: null };
  if (any(MANAGER_MODULES)) return { role: "manager", conflict: null };
  return { role: "viewer", conflict: null };
}

const INVOICE_SWITCHES = [
  { path: "/actions/invoices/issue", label: "開立綠界電子發票" },
  { path: "/actions/invoices/print", label: "列印／下載發票 PDF" },
];
const emptyForm = { name: "", description: "", baseRole: "viewer", permissions: {} as Record<string, Action[]>, userIds: [] as number[] };

export default function RolesPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const pages = useMemo(flattenPages, []);
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [keyword, setKeyword] = useState("");
  /** 正在編輯的內建角色（null＝編輯自訂角色） */
  const [builtin, setBuiltin] = useState<BuiltinRole | null>(null);
  /** simple＝每個模組一個開關；advanced＝原本逐頁勾檢視／新增／修改／刪除 */
  const [mode, setMode] = useState<"simple" | "advanced">("simple");
  /** 基礎角色跟著打開的模組自動決定；在進階裡手動選過就不再自動改 */
  const [autoBase, setAutoBase] = useState(true);
  const modules = useMemo(() => groupModules(pages), [pages]);
  const onLabels = (permissions: Record<string, Action[]>) =>
    modules.filter((m) => m.pages.some((p) => permissions[p.path]?.length)).map((m) => m.label);

  const { data, isLoading } = useQuery<{ roles: CustomRole[]; baseRoles: string[] }>({ queryKey: ["/erp-api/roles"], queryFn: () => api("/roles") });
  const { data: accounts = [] } = useQuery<AccountRow[]>({ queryKey: ["/erp-api/admin/users"], queryFn: () => api("/admin/users") });
  const { data: builtinData } = useQuery<{ roles: BuiltinRole[] }>({ queryKey: ["/erp-api/roles/builtin"], queryFn: () => api("/roles/builtin") });
  const builtinRoles = builtinData?.roles || [];
  const roles = data?.roles || [];
  const baseRoles = data?.baseRoles || Object.keys(BASE_ROLE_HINT);

  /** 基礎角色本來就進不去的頁面，勾了也沒用，所以鎖起來 */
  const usable = (row: PageRow) => !row.roles || row.roles.includes(form.baseRole);
  const usablePages = pages.filter(usable);

  const openCreate = () => { setBuiltin(null); setEditingId(null); setForm(emptyForm); setKeyword(""); setMode("simple"); setAutoBase(true); setOpen(true); };
  const openBuiltin = (role: BuiltinRole) => {
    setMode("simple");
    setAutoBase(false);
    setBuiltin(role);
    setEditingId(null);
    setForm({ ...emptyForm, name: role.name, baseRole: role.role, permissions: { ...role.permissions } });
    setKeyword("");
    setOpen(true);
  };
  const openEdit = (role: CustomRole) => {
    setMode("simple");
    // 原本的基礎角色跟自動挑的一樣才繼續自動；之前手動選過的就保留
    setAutoBase(role.baseRole === pickBaseRole(onLabels(role.permissions)).role);
    setBuiltin(null);
    setEditingId(role.id);
    setForm({ name: role.name, description: role.description, baseRole: role.baseRole, permissions: { ...role.permissions }, userIds: [...role.userIds] });
    setKeyword("");
    setOpen(true);
  };

  const has = (path: string, action: Action) => (form.permissions[path] || []).includes(action);
  const setActions = (path: string, actions: Action[]) =>
    setForm((f) => {
      const permissions = { ...f.permissions };
      if (actions.length === 0) delete permissions[path]; else permissions[path] = actions;
      return { ...f, permissions };
    });
  const toggle = (path: string, action: Action) => {
    const current = form.permissions[path] || [];
    if (current.includes(action)) {
      // 拿掉「檢視」等於整頁都不能用
      setActions(path, action === "view" ? [] : current.filter((a) => a !== action));
    } else {
      // 要能新增、修改、刪除，一定要先看得到
      setActions(path, ACTIONS.map((a) => a.key).filter((a) => a === action || a === "view" || current.includes(a)));
    }
  };
  /** 打開或關掉整個模組；自訂角色的基礎角色跟著重新挑 */
  const setModule = (module: ModuleRow, on: boolean) =>
    setForm((f) => {
      const permissions = { ...f.permissions };
      for (const page of module.pages) { if (on) permissions[page.path] = [...ALL_ACTIONS]; else delete permissions[page.path]; }
      const baseRole = !builtin && autoBase ? pickBaseRole(onLabels(permissions)).role : f.baseRole;
      return { ...f, permissions, baseRole };
    });
  const fill = (rows: PageRow[], actions: Action[]) =>
    setForm((f) => {
      const permissions = { ...f.permissions };
      for (const row of rows) { if (actions.length === 0) delete permissions[row.path]; else permissions[row.path] = actions; }
      return { ...f, permissions };
    });

  const saveMutation = useMutation({
    mutationFn: () => {
      // 內建角色：整張表送出（包含選單上沒有列出的功能，原本的設定才不會被清掉）
      if (builtin) return api(`/roles/builtin/${builtin.role}`, { method: "PUT", body: JSON.stringify({ permissions: form.permissions }) });
      // 只送出基礎角色用得到的頁面
      const permissions: Record<string, Action[]> = {};
      for (const row of usablePages) if (form.permissions[row.path]?.length) permissions[row.path] = form.permissions[row.path];
      for (const { path } of INVOICE_SWITCHES) permissions[path] = form.permissions[path]?.includes("view") ? ["view"] : [];
      const body = JSON.stringify({ name: form.name, description: form.description, baseRole: form.baseRole, permissions, userIds: form.userIds });
      return editingId ? api(`/roles/${editingId}`, { method: "PATCH", body }) : api("/roles", { method: "POST", body });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/erp-api/roles"] });
      queryClient.invalidateQueries({ queryKey: ["/erp-api/roles/builtin"] });
      queryClient.invalidateQueries({ queryKey: ["/erp-api/admin/users"] });
      setOpen(false);
      toast({ title: builtin || editingId ? "角色已更新" : "角色已建立", description: "這個角色的人重新整理頁面後生效（最多 30 秒）" });
    },
    onError: (e: Error) => toast({ title: "儲存失敗", description: e.message, variant: "destructive" }),
  });
  const resetMutation = useMutation({
    mutationFn: (role: string) => api(`/roles/builtin/${role}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/erp-api/roles/builtin"] });
      setOpen(false);
      toast({ title: "已恢復預設" });
    },
    onError: (e: Error) => toast({ title: "恢復失敗", description: e.message, variant: "destructive" }),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => api(`/roles/${id}`, { method: "DELETE" }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/erp-api/roles"] }); toast({ title: "角色已刪除" }); },
    onError: (e: Error) => toast({ title: "刪除失敗", description: e.message, variant: "destructive" }),
  });

  const submit = () => {
    if (builtin) { saveMutation.mutate(); return; }
    if (!form.name.trim()) { toast({ title: "請填寫角色名稱", variant: "destructive" }); return; }
    if (!usablePages.some((row) => form.permissions[row.path]?.length)) {
      toast({ title: "請至少打開一個模組", description: "什麼都沒開的角色登入後什麼都不能做", variant: "destructive" });
      return;
    }
    saveMutation.mutate();
  };

  const words = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visiblePages = pages.filter((row) => words.every((w) => `${row.group} ${row.folder} ${row.label}`.toLowerCase().includes(w)));
  const grouped = visiblePages.reduce<Record<string, PageRow[]>>((acc, row) => { (acc[row.group] ||= []).push(row); return acc; }, {});
  const assignable = accounts.filter((a) => !UNASSIGNABLE.includes(a.role));
  const checkedCount = usablePages.filter((row) => form.permissions[row.path]?.length).length;
  /** 每個模組現在的狀態：全部可用／部分可用（進階裡調過）／不可使用；以及有幾項這個基礎角色本來就用不到 */
  const moduleState = (m: ModuleRow) => {
    const usableRows = m.pages.filter(usable);
    const anyOn = m.pages.some((p) => form.permissions[p.path]?.length);
    const full = usableRows.length > 0 && usableRows.every((p) => (form.permissions[p.path] || []).length === ALL_ACTIONS.length);
    return { state: !anyOn ? "off" : full ? "on" : "partial", blocked: m.pages.length - usableRows.length, noneUsable: usableRows.length === 0 };
  };
  const onModuleCount = modules.filter((m) => moduleState(m).state !== "off").length;
  const baseConflict = !builtin ? pickBaseRole(onLabels(form.permissions)).conflict : null;

  return (
    <div className="space-y-6">
      <PageHeader title="角色管理" description="新增角色時，每個模組選「可使用」或「不可使用」就好；要細到只能看不能改，再用進階設定" onAdd={openCreate} addLabel="新增角色" />

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><ShieldCheck size={18} className="text-primary" />自訂角色</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">載入中…</p>
          ) : roles.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-10 text-center">
              <p className="mb-3 text-sm text-muted-foreground">還沒有自訂角色。例如可以建立「倉管」：只能看庫存、新增進貨單，其他都看不到。</p>
              <Button onClick={openCreate}><Plus size={16} className="mr-1" />新增第一個角色</Button>
            </div>
          ) : (
            <ul className="space-y-2.5" data-testid="custom-role-list">
              {roles.map((role) => {
                const pageCount = Object.keys(role.permissions).length;
                const members = accounts.filter((a) => role.userIds.includes(a.id));
                return (
                  <li key={role.id} className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-semibold">{role.name}</span>
                        <Badge variant="outline">基礎：{ROLE_LABELS[role.baseRole] || role.baseRole}</Badge>
                      </div>
                      {role.description && <p className="mt-0.5 text-sm text-muted-foreground">{role.description}</p>}
                      <p className="mt-1 text-xs text-muted-foreground">
                        可用 {pageCount} 個功能　·　{members.length > 0 ? `套用：${members.map((m) => m.displayName).join("、")}` : "尚未套用到任何帳號"}
                      </p>
                    </div>
                    <div className="flex gap-1">
                      <Button variant="outline" size="sm" onClick={() => openEdit(role)}><Pencil size={14} className="mr-1" />編輯</Button>
                      <Button
                        variant="outline" size="sm" className="text-red-600" disabled={deleteMutation.isPending}
                        onClick={() => { if (confirm(`確定刪除角色「${role.name}」？`)) deleteMutation.mutate(role.id); }}
                      >
                        <Trash2 size={14} className="mr-1" />刪除
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><Shield size={18} className="text-primary" />預設角色</CardTitle>
          <p className="text-sm text-muted-foreground">帳號一般用這些角色。點「編輯」可以逐一調整每張表單能不能檢視、新增、修改、刪除。財務帳、薪資、人事、系統設定另有保護，勾了也不會開給原本沒權限的角色。</p>
        </CardHeader>
        <CardContent className="space-y-2.5">
          <ul className="space-y-2.5" data-testid="builtin-role-list">
            {builtinRoles.map((role) => (
              <li key={role.role} className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold">{ROLE_LABELS[role.role] || role.name}</span>
                    {role.customized ? <Badge variant="secondary">已調整</Badge> : <Badge variant="outline">預設</Badge>}
                  </div>
                  <p className="mt-0.5 text-sm text-muted-foreground">{ROLE_DESCRIPTIONS[role.role] || role.description}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{role.userCount > 0 ? `${role.userCount} 個帳號` : "目前沒有帳號"}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => openBuiltin(role)}><Pencil size={14} className="mr-1" />編輯</Button>
              </li>
            ))}
          </ul>
          <dl className="grid gap-x-6 gap-y-2 pt-2 text-sm sm:grid-cols-2">
            {FIXED_ROLES.map((key) => (
              <div key={key} className="flex gap-2">
                <dt className="w-24 shrink-0 font-medium">{ROLE_LABELS[key] || key}</dt>
                <dd className="text-muted-foreground">{ROLE_DESCRIPTIONS[key]}（不能修改）</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="md:max-w-4xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>{builtin ? `編輯預設角色「${ROLE_LABELS[builtin.role] || builtin.name}」` : editingId ? "編輯角色" : "新增角色"}</DialogTitle></DialogHeader>

          {/* min-w-0：視窗是 grid，模組說明那行很長時不能把整個視窗撐寬 */}
          <div className="min-w-0 space-y-5">
            {builtin &&<p className="text-sm text-muted-foreground">{ROLE_DESCRIPTIONS[builtin.role]}。改完按「儲存」；想回到系統原本的設定，按「恢復預設」。</p>}
            {!builtin && <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="role-name">角色名稱 <span className="text-red-500">*</span></Label>
                <Input id="role-name" value={form.name} maxLength={30} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：倉管、業務助理" />
              </div>
              <div>
                <Label htmlFor="role-desc">說明</Label>
                <Input id="role-desc" value={form.description} maxLength={200} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="這個角色負責什麼（選填）" />
              </div>
            </div>

            {mode === "advanced" && <div>
              <Label htmlFor="role-base">基礎角色</Label>
              <select
                id="role-base"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={form.baseRole}
                onChange={(e) => { setAutoBase(false); setForm((f) => ({ ...f, baseRole: e.target.value })); }}
              >
                {baseRoles.map((key) => <option key={key} value={key}>{BASE_ROLE_HINT[key] || ROLE_LABELS[key] || key}</option>)}
              </select>
              <p className="mt-1 text-xs text-muted-foreground">基礎角色決定「最多能用到哪些功能」，下面的勾選只會再縮小範圍。灰色的功能表示這個基礎角色本來就不能用。</p>
            </div>}
            </>}

            {mode === "simple" && <div>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <Label className="mr-auto">可以使用的模組 <span className="font-normal text-muted-foreground">（已開 {onModuleCount}／{modules.length} 個）</span></Label>
                <Button type="button" variant="outline" size="sm" onClick={() => setMode("advanced")}>進階：逐項設定</Button>
              </div>
              <p className="mb-2 text-xs text-muted-foreground">打開＝這個模組裡的功能都能檢視、新增、修改、刪除；關掉＝看不到。要細到「只能看、不能改」，按「進階：逐項設定」。</p>
              <div className="max-h-[50dvh] overflow-auto rounded-lg border" data-testid="role-module-list">
                {modules.map((m, i) => {
                  const { state, blocked, noneUsable } = moduleState(m);
                  const disabled = Boolean(builtin) && noneUsable;
                  const id = `role-module-${i}`;
                  return [
                    (i === 0 || modules[i - 1].group !== m.group) && (
                      <div key={`g-${m.group}`} className={`bg-muted/60 px-3 py-1.5 text-xs font-semibold text-muted-foreground ${i > 0 ? "border-t" : ""}`}>{m.group}</div>
                    ),
                    <div key={m.key} className={`flex min-h-14 items-center gap-3 border-t px-3 py-2 ${disabled ? "opacity-50" : ""}`}>
                      <label htmlFor={id} className={`min-w-0 flex-1 ${disabled ? "" : "cursor-pointer"}`}>
                        <span className="block text-sm font-medium">{m.label}</span>
                        <span className="block truncate text-xs text-muted-foreground">{m.pages.map((p) => p.label).join("、")}</span>
                        {disabled && <span className="block text-xs text-muted-foreground">這個角色不能用這個模組</span>}
                        {!disabled && state !== "off" && blocked > 0 && <span className="block text-xs text-muted-foreground">其中 {blocked} 項這個角色用不到</span>}
                      </label>
                      <span className={`w-16 shrink-0 text-right text-xs ${state === "on" ? "font-medium text-primary" : state === "partial" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                        {state === "on" ? "可使用" : state === "partial" ? "部分可用" : "不可使用"}
                      </span>
                      <Switch id={id} checked={state === "on"} disabled={disabled} onCheckedChange={(on) => setModule(m, on)} aria-label={`${m.label}：可使用`} />
                    </div>,
                  ];
                })}
              </div>
              {!builtin && (
                <p className="mt-2 text-xs text-muted-foreground">
                  基礎角色由系統依打開的模組自動決定，目前是「{ROLE_LABELS[form.baseRole] || form.baseRole}」{autoBase ? "" : "（你在進階裡手動選的）"}。
                </p>
              )}
              {baseConflict && autoBase && (
                <p className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">{baseConflict}</p>
              )}
            </div>}

            <fieldset className="space-y-3 rounded-lg border p-4">
              <legend className="px-1 text-sm font-semibold">電子發票操作權限</legend>
              <p className="text-xs text-muted-foreground">可獨立授權此角色開票或下載，不受原本主管／財會角色限制。仍須能進入相關功能頁；不包含作廢、退款或折讓。老闆與系統管理員保留全部權限。</p>
              {INVOICE_SWITCHES.map(({ path, label }) => (
                <label key={path} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-primary" checked={has(path, "view")}
                    onChange={event => {
                      const checked = event.target.checked;
                      setForm(current => ({ ...current, permissions: { ...current.permissions, [path]: checked ? ["view"] : [] } }));
                    }} />
                  {label}
                </label>
              ))}
            </fieldset>
            {mode === "advanced" && <div>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <Label className="mr-auto">功能權限 <span className="font-normal text-muted-foreground">（已勾 {checkedCount}／{usablePages.length} 個功能）</span></Label>
                <Button type="button" variant="outline" size="sm" onClick={() => setMode("simple")}>回到簡單模式</Button>
                <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="搜尋功能" className="h-9 w-36" aria-label="搜尋功能" />
                <Button type="button" variant="outline" size="sm" onClick={() => fill(usablePages, ["view"])}>全部只能檢視</Button>
                <Button type="button" variant="outline" size="sm" onClick={() => fill(usablePages, ["view", "create", "edit", "delete"])}>全部勾選</Button>
                <Button type="button" variant="outline" size="sm" onClick={() => fill(pages, [])}>全部清除</Button>
              </div>

              <div className="overflow-hidden rounded-lg border" data-no-cards>
                <div className="max-h-[45dvh] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 z-10 bg-muted">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">功能</th>
                        {ACTIONS.map((a) => <th key={a.key} className="w-14 px-1 py-2 text-center font-medium">{a.label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(grouped).map(([group, rows]) => {
                        const groupUsable = rows.filter(usable);
                        return [
                          <tr key={`g-${group}`} className="border-t bg-muted/40">
                            <td className="px-3 py-1.5 text-xs font-semibold text-muted-foreground">{group}</td>
                            <td colSpan={4} className="px-2 py-1 text-right">
                              <button type="button" className="mr-3 text-xs text-primary underline-offset-2 hover:underline" onClick={() => fill(groupUsable, ["view", "create", "edit", "delete"])}>整區勾選</button>
                              <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => fill(rows, [])}>整區清除</button>
                            </td>
                          </tr>,
                          ...rows.map((row) => {
                            const disabled = !usable(row);
                            return (
                              <tr key={row.path} className={`border-t ${disabled ? "opacity-45" : ""}`}>
                                <td className="px-3 py-1.5">
                                  {row.folder && <span className="text-muted-foreground">{row.folder}／</span>}
                                  {row.label}
                                  {disabled && <span className="ml-2 text-xs text-muted-foreground">基礎角色不能用</span>}
                                </td>
                                {ACTIONS.map((a) => (
                                  <td key={a.key} className="px-1 py-1 text-center">
                                    <label className="inline-flex h-9 w-9 cursor-pointer items-center justify-center">
                                      <Checkbox
                                        checked={!disabled && has(row.path, a.key)}
                                        disabled={disabled}
                                        onCheckedChange={() => toggle(row.path, a.key)}
                                        aria-label={`${row.label} ${a.label}`}
                                      />
                                    </label>
                                  </td>
                                ))}
                              </tr>
                            );
                          }),
                        ];
                      })}
                      {visiblePages.length === 0 && (
                        <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">找不到符合的功能</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>}

            {!builtin && <div>
              <Label className="flex items-center gap-1.5"><Users size={14} />套用到哪些帳號</Label>
              <p className="mb-2 mt-1 text-xs text-muted-foreground">老闆、系統管理員、員工自助帳號不能套用自訂角色，所以不會出現在這裡。一個帳號只能有一個自訂角色。</p>
              {assignable.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">目前沒有可套用的帳號，請先到「帳號管理」新增。</p>
              ) : (
                <div className="grid gap-1 sm:grid-cols-2">
                  {assignable.map((account) => {
                    const checked = form.userIds.includes(account.id);
                    const elsewhere = account.customRoleId && account.customRoleId !== editingId ? account.customRoleName : null;
                    return (
                      <label key={account.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => setForm((f) => ({ ...f, userIds: checked ? f.userIds.filter((id) => id !== account.id) : [...f.userIds, account.id] }))}
                        />
                        <span className="min-w-0 flex-1 truncate">{account.displayName}<span className="ml-1.5 text-xs text-muted-foreground">{account.username}</span></span>
                        {elsewhere && <span className="shrink-0 text-xs text-amber-600">目前是「{elsewhere}」</span>}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>}
          </div>

          <DialogFooter>
            {builtin?.customized && (
              <Button
                variant="outline" className="sm:mr-auto" disabled={resetMutation.isPending}
                onClick={() => { if (confirm(`把「${ROLE_LABELS[builtin.role]}」恢復成系統預設的權限？`)) resetMutation.mutate(builtin.role); }}
              >
                <RotateCcw size={14} className="mr-1" />恢復預設
              </Button>
            )}
            <Button variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button onClick={submit} disabled={saveMutation.isPending}>{saveMutation.isPending ? "儲存中…" : builtin || editingId ? "儲存" : "建立角色"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
