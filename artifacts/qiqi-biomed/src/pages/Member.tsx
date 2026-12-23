import CompanyFooter from '@/components/CompanyFooter';
import { ChangePasswordDialog } from '@/components/ChangePasswordDialog';
import { useState } from "react";
import { setLargeText, useLargeText } from "@/lib/large-text";
import { Link, useLocation } from "wouter";
import { useGetMe, useUpdateMe, useListInstitutions, useLogout, getGetMeQueryKey, useGetWallet } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { getTierName } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { User, Package, Heart, CreditCard, HelpCircle, LogOut, Edit3, ShieldCheck, Building2, Link2, ChevronRight } from "lucide-react";

const TX_TYPE_LABEL: Record<string, string> = {
  deposit: "儲值",
  payment: "消費",
  refund: "退款",
  profit_share: "利潤分享",
  adjust: "調整",
};

function WalletCard() {
  const { data: wallet, isLoading } = useGetWallet();
  const [open, setOpen] = useState(false);

  if (isLoading || !wallet) {
    return <Skeleton className="h-20 w-full rounded-2xl" />;
  }

  return (
    <div className="bg-white rounded-xl p-4 shadow-sm border border-gray-100" data-testid="card-wallet">
      <div className="flex justify-between items-center">
        <div>
          <p className="text-sm text-gray-600 font-medium mb-1">錢包餘額</p>
          <p className="text-2xl font-bold text-gray-900" data-testid="text-wallet-balance">
            NT${wallet.balance.toLocaleString()}
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button variant="outline" className="h-11 rounded-full px-4 text-base" data-testid="button-wallet-transactions">
              交易明細
            </Button>
          </DialogTrigger>
          <DialogContent className="w-[90vw] max-w-[420px] rounded-2xl">
            <DialogHeader>
              <DialogTitle>錢包交易明細</DialogTitle>
            </DialogHeader>
            <div className="max-h-[60vh] overflow-y-auto divide-y divide-gray-100">
              {wallet.transactions.length === 0 ? (
                <p className="py-8 text-center text-base text-gray-600">尚無交易紀錄</p>
              ) : (
                wallet.transactions.map((t) => (
                  <div key={t.id} className="flex items-center justify-between py-3" data-testid={`row-wallet-tx-${t.id}`}>
                    <div className="min-w-0 mr-3">
                      <p className="text-base font-bold text-gray-800">
                        {TX_TYPE_LABEL[t.type] ?? t.type}
                        {t.refNo ? <span className="ml-1 text-sm font-normal text-gray-600">{t.refNo}</span> : null}
                      </p>
                      <p className="text-sm text-gray-600">
                        {new Date(t.createdAt).toLocaleString("zh-TW")}
                        {t.reason ? `｜${t.reason}` : ""}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className={`text-base font-bold ${t.amount >= 0 ? "text-green-700" : "text-red-600"}`}>
                        {t.amount >= 0 ? "+" : ""}
                        {t.amount.toLocaleString()}
                      </p>
                      <p className="text-sm text-gray-600">餘額 {t.balanceAfter.toLocaleString()}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

function EditProfileDialog({ me }: { me: any }) {
  const { mutateAsync: updateMe } = useUpdateMe();
  const { data: institutions } = useListInstitutions();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(me.name || "");
  const [phone, setPhone] = useState(me.phone || "");
  const [email, setEmail] = useState(me.email || "");
  const [address, setAddress] = useState(me.shippingAddress || "");
  const [instId, setInstId] = useState(me.boundInstitutionId ? String(me.boundInstitutionId) : "none");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    setIsSubmitting(true);
    try {
      await updateMe({
        data: {
          name,
          phone,
          email: email.trim() || null,
          shippingAddress: address,
          boundInstitutionId: instId !== "none" ? Number(instId) : null
        }
      });
      queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      toast({ title: "個人資料已更新" });
      setOpen(false);
    } catch (e: any) {
      toast({ title: e?.data?.error || "更新失敗", variant: "destructive" });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="h-11 gap-1.5 rounded-full border border-white/50 px-4 text-base text-white hover:bg-white/20 hover:text-white" data-testid="button-edit-profile">
          <Edit3 size={18} /> 修改資料
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] w-[90vw] max-w-[400px] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <DialogTitle>修改個人資料</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="profile-name" className="text-base">姓名</Label>
            <Input id="profile-name" autoComplete="name" className="h-12 text-base" value={name} onChange={e => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="profile-phone" className="text-base">聯絡電話</Label>
            <Input id="profile-phone" type="tel" inputMode="tel" autoComplete="tel" className="h-12 text-base" value={phone} onChange={e => setPhone(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="profile-email" className="text-base">Email</Label>
            <Input id="profile-email" autoComplete="email" className="h-12 text-base" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="忘記密碼時用來收重設信" data-testid="input-profile-email" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="profile-address" className="text-base">預設收件地址</Label>
            <Input id="profile-address" autoComplete="street-address" className="h-12 text-base" value={address} onChange={e => setAddress(e.target.value)} />
            <p className="text-sm text-gray-600">結帳時會自動帶入這個地址。</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="profile-inst" className="text-base">綁定醫療院所</Label>
            <Select value={instId} onValueChange={setInstId}>
              <SelectTrigger id="profile-inst" className="h-12 text-base">
                <SelectValue placeholder="選擇綁定院所" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">無 (一般會員)</SelectItem>
                {institutions?.map(inst => (
                  <SelectItem key={inst.id} value={String(inst.id)}>
                    {inst.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-sm text-gray-600">綁定院所後，經審核可享有醫療院所專屬價格。</p>
          </div>
          <Button className="w-full mt-4 h-12 text-base font-bold" onClick={handleSubmit} disabled={isSubmitting}>
            {isSubmitting ? "儲存中..." : "儲存修改"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function MemberPage() {
  const largeText = useLargeText();
  const { data: me, isLoading } = useGetMe();
  const { mutateAsync: logout } = useLogout();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();

  const handleLogout = async () => {
    try {
      await logout();
      queryClient.clear();
      setLocation("/");
    } catch (e) {
      console.error("Logout failed", e);
    }
  };

  if (isLoading) {
    return (
      <div className="flex flex-col min-h-screen bg-gray-50 pb-20 pt-4 px-4 space-y-4">
        <Skeleton className="h-48 w-full rounded-3xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  if (!me) return null;

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 pb-20 animate-in fade-in">
      {/* Header Card */}
      <div className="sf-band px-5 pt-safe pb-14 rounded-b-3xl text-white shadow-md relative overflow-hidden">
        <div className="absolute top-0 right-0 opacity-10 pointer-events-none transform translate-x-1/4 -translate-y-1/4">
          <ShieldCheck size={160} />
        </div>
        
        <div className="flex justify-between items-center mb-6 pt-4 relative z-10">
          <h1 className="font-bold text-xl">會員中心</h1>
          <EditProfileDialog me={me} />
        </div>

        <div className="flex items-center gap-4 relative z-10">
          <div className="w-16 h-16 bg-white/20 backdrop-blur-md rounded-full flex items-center justify-center border-2 border-white/30 shrink-0">
            <User size={32} className="text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-2xl font-bold line-clamp-1">{me.name}</h2>
            <p className="text-white/90 text-base mb-1">{me.phone || "尚未設定電話"}</p>
            <div>
              <div className="inline-flex items-center bg-[hsl(var(--sf-gold))] text-[hsl(205_60%_14%)] text-sm font-bold px-3 py-0.5 rounded-full shadow-sm mb-1">
                {getTierName(me.tier)}
              </div>
              {me.requestedTier ? (
                <p className="text-sm font-medium text-amber-200" data-testid="text-tier-pending">
                  已申請{getTierName(me.requestedTier)}身份，審核中（目前顯示一般價格）
                </p>
              ) : (
                <p className="text-sm text-white/80">會員身份由平台審核調整</p>
              )}
            </div>
          </div>
        </div>

        {me.boundInstitutionName && (
          <div className="mt-6 bg-white/10 backdrop-blur-sm rounded-xl p-3 border border-white/20 relative z-10 flex justify-between items-center">
            <div>
              <p className="text-sm text-white/80 font-medium mb-0.5">已綁定院所</p>
              <p className="text-base font-bold">{me.boundInstitutionName}</p>
            </div>
            {me.boundDepartment && (
              <div className="text-right">
                <p className="text-sm text-white/80 font-medium mb-0.5">科室</p>
                <p className="text-base font-bold">{me.boundDepartment}</p>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="px-4 -mt-6 relative z-20 space-y-4">
        {/* Points Card */}
        <div className="bg-white rounded-xl p-4 shadow-sm border border-gray-100 flex justify-between items-center">
          <div>
            <p className="text-sm text-gray-600 font-medium mb-1">可用點數</p>
            <p className="text-2xl font-bold text-gray-900">{me.points.toLocaleString()} <span className="text-sm text-gray-600 font-normal">點</span></p>
          </div>
          <Link href="/points" className="border border-input bg-background hover:bg-accent hover:text-accent-foreground inline-flex h-11 items-center justify-center whitespace-nowrap rounded-full px-4 text-base font-medium transition-colors">
            點數明細
          </Link>
        </div>

        {/* Wallet Card */}
        <WalletCard />

        {/* Links */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden divide-y divide-gray-100">
          {(me.tier === 'hospital' || me.tier === 'clinic') && (
            <Link href="/portal" className="flex min-h-[3.75rem] items-center p-4 hover:bg-slate-50 transition-colors bg-primary/5">
              <div className="w-10 h-10 shrink-0 rounded-full bg-primary/20 text-primary flex items-center justify-center mr-3">
                <Building2 size={20} />
              </div>
              <span className="font-bold text-base text-gray-800 flex-1">機構後台</span>
              <span className="text-sm text-primary bg-primary/10 px-2 py-0.5 rounded-full mr-2">專屬功能</span>
              <ChevronRight size={20} className="shrink-0 text-gray-400" aria-hidden />
            </Link>
          )}
          <Link href="/orders" className="flex min-h-[3.75rem] items-center p-4 hover:bg-slate-50 transition-colors">
            <div className="w-10 h-10 shrink-0 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mr-3">
              <Package size={20} />
            </div>
            <span className="font-bold text-base text-gray-800 flex-1">訂單查詢</span>
            <ChevronRight size={20} className="shrink-0 text-gray-400" aria-hidden />
          </Link>
          <Link href="/member/linktree" className="flex min-h-[3.75rem] items-center p-4 hover:bg-slate-50 transition-colors" data-testid="link-member-linktree">
            <div className="w-10 h-10 shrink-0 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mr-3">
              <Link2 size={20} />
            </div>
            <span className="font-bold text-base text-gray-800 flex-1">我的連結頁</span>
            <ChevronRight size={20} className="shrink-0 text-gray-400" aria-hidden />
          </Link>
          <Link href="/favorites" className="flex min-h-[3.75rem] items-center p-4 hover:bg-slate-50 transition-colors">
            <div className="w-10 h-10 shrink-0 rounded-full bg-red-50 text-red-500 flex items-center justify-center mr-3">
              <Heart size={20} />
            </div>
            <span className="font-bold text-base text-gray-800 flex-1">收藏清單</span>
            <ChevronRight size={20} className="shrink-0 text-gray-400" aria-hidden />
          </Link>
          <Link href="/support" className="flex min-h-[3.75rem] items-center p-4 hover:bg-amber-50 transition-colors">
            <div className="w-10 h-10 shrink-0 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center mr-3">
              <HelpCircle size={20} />
            </div>
            <span className="font-bold text-base text-gray-800 flex-1">線上客服</span>
            <ChevronRight size={20} className="shrink-0 text-gray-400" aria-hidden />
          </Link>
          <Link href="/knowledge" className="flex min-h-[3.75rem] items-center p-4 hover:bg-slate-50 transition-colors">
            <div className="w-10 h-10 shrink-0 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center mr-3">
              <HelpCircle size={20} />
            </div>
            <span className="font-bold text-base text-gray-800 flex-1">常見問題</span>
            <ChevronRight size={20} className="shrink-0 text-gray-400" aria-hidden />
          </Link>
          <button type="button" onClick={() => setLargeText(!largeText)} aria-pressed={largeText}
            className="flex w-full items-center p-4 text-left hover:bg-slate-50 transition-colors" data-testid="button-large-text">
            <div className="w-10 h-10 shrink-0 rounded-full bg-amber-50 text-amber-700 flex items-center justify-center mr-3 font-bold" aria-hidden>字</div>
            <span className="flex-1">
              <span className="block font-bold text-gray-800">大字模式</span>
              <span className="block text-sm text-gray-600">把商城的字和按鈕放大，適合長輩使用</span>
            </span>
            <span className={`rounded-full px-3 py-1 text-sm font-bold ${largeText ? "bg-primary text-white" : "bg-gray-100 text-gray-700"}`}>{largeText ? "已開啟" : "已關閉"}</span>
          </button>
          <ChangePasswordDialog />
        </div>

        <Button 
          variant="outline" 
          className="w-full rounded-xl h-12 text-base text-destructive border-destructive/20 bg-destructive/5 hover:bg-destructive/10 hover:text-destructive"
          onClick={handleLogout}
        >
          <LogOut size={18} className="mr-2" /> 登出帳號
        </Button>
      </div>

      <CompanyFooter />
    </div>
  );
}
