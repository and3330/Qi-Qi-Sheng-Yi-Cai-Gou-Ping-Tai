import { useState, useMemo, useEffect, useRef } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeft, CheckCircle2, Building2, Truck, CreditCard, Wallet } from "lucide-react";
import { useGetCart, useCreateOrder, useGetMe, getGetCartQueryKey, getListOrdersQueryKey, useGetPortalWallet, getGetPortalWalletQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { formatPrice } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";

export default function CheckoutPage() {
  const [, setLocation] = useLocation();
  const { data: cart } = useGetCart();
  const { data: me } = useGetMe();
  const { mutateAsync: createOrder } = useCreateOrder();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: wallet } = useGetPortalWallet();
  const [paymentMethod, setPaymentMethod] = useState<"bank_transfer" | "cod" | "wallet">("bank_transfer");
  const [receiverName, setReceiverName] = useState(me?.name || "");
  const [receiverPhone, setReceiverPhone] = useState(me?.phone || "");
  const [shippingAddress, setShippingAddress] = useState(me?.shippingAddress || "");
  const [note, setNote] = useState("");
  const [agreed, setAgreed] = useState(false);

  // 會員資料比頁面晚載入時，補帶入預設的收件資料（只帶一次，不蓋掉使用者已經輸入的內容）
  const prefilled = useRef(false);
  useEffect(() => {
    if (!me || prefilled.current) return;
    prefilled.current = true;
    setReceiverName((v) => v || me.name || "");
    setReceiverPhone((v) => v || me.phone || "");
    setShippingAddress((v) => v || me.shippingAddress || "");
  }, [me]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successOrder, setSuccessOrder] = useState<{ id: number; orderNo: string; paymentMethod: string } | null>(null);

  // 下單成功後畫面捲回最上面，不然客人會停在頁尾、看不到成功訊息
  useEffect(() => {
    if (successOrder) window.scrollTo(0, 0);
  }, [successOrder]);

  const getPrice = (item: any) => {
    const target = item.variant || item.product;
    if (me?.tier === "hospital") return target.priceHospital;
    if (me?.tier === "clinic") return target.priceClinic;
    return target.priceConsumer;
  };

  const total = useMemo(() => {
    return cart?.reduce((sum, item) => sum + (getPrice(item) * item.quantity), 0) || 0;
  }, [cart, me]);

  const [pointsToUse, setPointsToUse] = useState<number>(0);

  const handlePointsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let val = parseInt(e.target.value) || 0;
    if (val < 0) val = 0;
    if (val > (me?.points || 0)) val = me?.points || 0;
    if (val > total) val = total;
    setPointsToUse(val);
  };

  const maxPoints = Math.max(0, Math.min(me?.points || 0, total));
  const finalTotal = total - pointsToUse;
  const totalQty = cart?.reduce((sum, item) => sum + item.quantity, 0) || 0;

  // 還沒填好的項目：直接列出來，不要只把按鈕變灰
  const missing: string[] = [];
  if (!receiverName.trim()) missing.push("收件人姓名");
  if (!receiverPhone.trim()) missing.push("聯絡電話");
  if (!shippingAddress.trim()) missing.push("收件地址");
  if (!agreed) missing.push("勾選同意條款");

  const handleSubmit = async () => {
    if (!receiverName || !receiverPhone || !shippingAddress) {
      toast({ title: "請填寫完整收件資訊", variant: "destructive" });
      return;
    }
    
    if (!agreed) {
      toast({ title: "請先勾選同意服務條款與退換貨政策", variant: "destructive" });
      return;
    }

    if (!cart || cart.length === 0) return;

    setIsSubmitting(true);
    try {
      const order = await createOrder({
        data: {
          paymentMethod,
          receiverName,
          receiverPhone,
          shippingAddress,
          note,
          agreedToTerms: true,
          clearCart: true,
          pointsToUse: pointsToUse > 0 ? pointsToUse : undefined,
          items: cart.map(item => ({
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity
          }))
        }
      });
      setSuccessOrder({ id: order.id, orderNo: order.orderNo, paymentMethod });
      queryClient.invalidateQueries({ queryKey: getGetCartQueryKey() });
      queryClient.invalidateQueries({ queryKey: getListOrdersQueryKey() });
      if (paymentMethod === "wallet") {
        queryClient.invalidateQueries({ queryKey: getGetPortalWalletQueryKey() });
      }
    } catch (e: any) {
      toast({ title: e?.data?.error || "結帳失敗，請重試", variant: "destructive" });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (successOrder) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] px-4 py-10 animate-in fade-in zoom-in duration-500">
        <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mb-6 text-green-600">
          <CheckCircle2 size={40} />
        </div>
        <h1 className="text-2xl font-bold text-gray-900 mb-2">訂單建立成功</h1>
        <p className="text-base text-gray-700 mb-4">訂單編號：<span className="font-mono text-gray-900 font-bold" data-testid="text-success-order-no">{successOrder.orderNo}</span></p>

        <div className="mb-6 w-full max-w-sm rounded-xl border border-[hsl(var(--sf-gold)/0.6)] bg-[hsl(43_70%_96%)] p-4 text-base leading-relaxed text-gray-800" data-testid="text-success-next-step">
          <p className="mb-1 font-bold">接下來</p>
          {successOrder.paymentMethod === "bank_transfer" && <p>請到訂單頁查看匯款帳號，匯款後回報帳號後五碼，我們確認後就會出貨。</p>}
          {successOrder.paymentMethod === "cod" && <p>我們會盡快安排出貨，收到商品時把款項交給物流人員即可。</p>}
          {successOrder.paymentMethod === "wallet" && <p>款項已從錢包扣除，我們會盡快安排出貨。</p>}
        </div>

        <div className="flex flex-col gap-3 w-full max-w-sm">
          <Button asChild className="w-full rounded-xl h-14 text-lg font-bold">
            <Link href={`/orders/${successOrder.id}`} data-testid="link-success-order">
              {successOrder.paymentMethod === "bank_transfer" ? "查看匯款帳號" : "查看這筆訂單"}
            </Link>
          </Button>
          <Button asChild variant="outline" className="w-full rounded-xl h-12 text-base"><Link href="/shop">繼續選購</Link></Button>
        </div>
      </div>
    );
  }

  if (!cart || cart.length === 0) {
    return <Redirect to="/cart" />;
  }

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 animate-in fade-in">
      <div className="bg-white px-4 pt-safe pb-3 shadow-sm sticky top-[var(--sf-header-h,0px)] z-30 flex items-center gap-3">
        <Button variant="ghost" size="icon" className="-ml-2 h-11 w-11" aria-label="回上一頁" onClick={() => window.history.back()}>
          <ArrowLeft size={22} />
        </Button>
        <h1 className="font-bold text-xl text-gray-900">結帳</h1>
      </div>

      <div className="p-4 space-y-4">
        {/* Receiver Info */}
        <section className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
          <h2 className="font-bold text-lg text-gray-900 mb-4 flex items-center"><Truck size={20} className="mr-2 text-primary" />收件資訊</h2>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name" className="text-base">收件人姓名</Label>
              <Input id="name" name="name" autoComplete="name" value={receiverName} onChange={e => setReceiverName(e.target.value)} placeholder="請輸入姓名" className="h-12 text-base" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="phone" className="text-base">聯絡電話</Label>
              <Input id="phone" name="tel" type="tel" inputMode="tel" autoComplete="tel" value={receiverPhone} onChange={e => setReceiverPhone(e.target.value)} placeholder="例如 0912345678" className="h-12 text-base" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="address" className="text-base">收件地址</Label>
              <Textarea id="address" name="address" autoComplete="street-address" rows={2} value={shippingAddress} onChange={e => setShippingAddress(e.target.value)} placeholder="縣市、區、路名、門牌號碼" className="min-h-[4.5rem] resize-none text-base" />
              <p className="text-sm text-gray-600">收件資料會帶入會員中心存的預設資料，這裡可以直接改。</p>
            </div>
          </div>
        </section>

        {/* Payment Method */}
        <section className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
          <h2 className="font-bold text-lg text-gray-900 mb-4 flex items-center"><CreditCard size={20} className="mr-2 text-primary" />付款方式</h2>
          <div className="space-y-3">
            <label className={`flex items-center min-h-[4.5rem] p-3 rounded-xl border-2 transition-colors cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/50 ${paymentMethod === 'bank_transfer' ? 'border-primary bg-primary/5' : 'border-gray-200'}`}>
              <div className="w-6 h-6 shrink-0 rounded-full border-2 border-gray-400 flex items-center justify-center mr-3">
                {paymentMethod === 'bank_transfer' && <div className="w-3 h-3 bg-primary rounded-full" />}
              </div>
              <Building2 size={20} className="text-gray-500 mr-3" />
              <div className="flex-1">
                <div className="font-bold text-base">銀行匯款</div>
                <div className="text-sm text-gray-700 mt-0.5">下單後在訂單頁顯示匯款帳號，匯款後回報後五碼</div>
              </div>
              <input type="radio" name="paymentMethod" className="sr-only" checked={paymentMethod === 'bank_transfer'} onChange={() => setPaymentMethod('bank_transfer')} />
            </label>
            
            <label className={`flex items-center min-h-[4.5rem] p-3 rounded-xl border-2 transition-colors cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/50 ${paymentMethod === 'cod' ? 'border-primary bg-primary/5' : 'border-gray-200'}`}>
              <div className="w-6 h-6 shrink-0 rounded-full border-2 border-gray-400 flex items-center justify-center mr-3">
                {paymentMethod === 'cod' && <div className="w-3 h-3 bg-primary rounded-full" />}
              </div>
              <Truck size={20} className="text-gray-500 mr-3" />
              <div className="flex-1">
                <div className="font-bold text-base">貨到付款</div>
                <div className="text-sm text-gray-700 mt-0.5">由物流人員代收現金</div>
              </div>
              <input type="radio" name="paymentMethod" className="sr-only" checked={paymentMethod === 'cod'} onChange={() => setPaymentMethod('cod')} />
            </label>

            {(() => {
              const balance = wallet?.balance ?? 0;
              const insufficient = balance < finalTotal;
              if (insufficient) {
                return (
                  <label className="flex items-center min-h-[4.5rem] p-3 rounded-xl border-2 border-gray-100 bg-gray-50 opacity-60 cursor-not-allowed" data-testid="option-payment-wallet">
                    <div className="w-6 h-6 shrink-0 rounded-full border-2 border-gray-400 mr-3" />
                    <Wallet size={20} className="text-gray-400 mr-3" />
                    <div className="flex-1">
                      <div className="font-bold text-base text-gray-600 flex items-center justify-between">
                        錢包扣款
                        <span className="bg-gray-200 text-gray-600 text-sm px-2 py-0.5 rounded">餘額不足</span>
                      </div>
                      <div className="text-sm text-gray-700 mt-0.5">目前餘額 NT${balance.toLocaleString()}</div>
                    </div>
                  </label>
                );
              }
              return (
                <label
                  className={`flex items-center min-h-[4.5rem] p-3 rounded-xl border-2 transition-colors cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/50 ${paymentMethod === 'wallet' ? 'border-primary bg-primary/5' : 'border-gray-200'}`}
                  data-testid="option-payment-wallet"
                >
                  <div className="w-6 h-6 shrink-0 rounded-full border-2 border-gray-400 flex items-center justify-center mr-3">
                    {paymentMethod === 'wallet' && <div className="w-3 h-3 bg-primary rounded-full" />}
                  </div>
                  <Wallet size={20} className="text-gray-500 mr-3" />
                  <div className="flex-1">
                    <div className="font-bold text-base">錢包扣款</div>
                    <div className="text-sm text-gray-700 mt-0.5">
                      目前餘額 NT${balance.toLocaleString()}，結帳時直接扣款
                    </div>
                    {wallet?.walletKind === "institution" && (
                      <div className="text-sm text-primary mt-1 font-medium bg-primary/10 px-2 py-0.5 rounded inline-block">
                        將自機構共用錢包扣款
                      </div>
                    )}
                  </div>
                  <input type="radio" name="paymentMethod" className="sr-only" checked={paymentMethod === 'wallet'} onChange={() => setPaymentMethod('wallet')} />
                </label>
              );
            })()}
          </div>
        </section>

        {/* Note */}
        <section className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
          <Label htmlFor="note" className="font-bold text-lg text-gray-900 mb-2 block">訂單備註<span className="ml-1 text-sm font-normal text-gray-600">可以不填</span></Label>
          <Textarea id="note" value={note} onChange={e => setNote(e.target.value)} placeholder="例如：請下午送、請先打電話" className="resize-none text-base" />
        </section>

        {/* Order Summary */}
        <section className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-bold text-lg text-gray-900">訂單內容<span className="ml-2 text-base font-medium text-gray-600">共 {totalQty} 件</span></h2>
            <Link href="/cart" className="flex h-11 items-center px-2 text-base font-medium text-primary underline underline-offset-2" data-testid="link-edit-cart">修改</Link>
          </div>
          <ul className="divide-y divide-gray-100">
            {cart.map(item => (
              <li key={item.id} className="flex items-start justify-between gap-3 py-2.5 text-base">
                <span className="min-w-0 text-gray-800">
                  {item.product.name}
                  {item.variant && <span className="ml-1 rounded bg-gray-100 px-1.5 py-0.5 text-sm">規格：{item.variant.name}</span>}
                  <span className="block text-sm text-gray-600">{formatPrice(getPrice(item))} × {item.quantity}</span>
                </span>
                <span className="shrink-0 font-bold text-gray-900">{formatPrice(getPrice(item) * item.quantity)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 border-t border-gray-200 pt-4">
            <div className="mb-3 flex items-center justify-between text-base">
              <span className="text-gray-700">商品合計</span>
              <span className="font-bold text-gray-900">{formatPrice(total)}</span>
            </div>
            {(me?.points || 0) > 0 ? (
              <div className="mb-3 rounded-lg bg-gray-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="points" className="text-base font-bold text-gray-900">點數折抵</Label>
                  <div className="flex items-center gap-2">
                    <span className="text-base">-NT$</span>
                    <Input
                      id="points"
                      type="number"
                      inputMode="numeric"
                      min="0"
                      max={maxPoints}
                      value={pointsToUse || ""}
                      onChange={handlePointsChange}
                      className="h-12 w-24 border-gray-300 bg-white px-2 text-right text-base"
                      placeholder="0"
                      data-testid="input-points"
                    />
                  </div>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-sm text-gray-600">可用 {(me?.points || 0).toLocaleString()} 點，1 點折 1 元</span>
                  <button
                    type="button"
                    className="h-11 shrink-0 rounded-lg border border-primary/40 bg-white px-3 text-sm font-bold text-primary"
                    onClick={() => setPointsToUse(pointsToUse === maxPoints ? 0 : maxPoints)}
                    data-testid="button-points-max"
                  >
                    {pointsToUse === maxPoints && maxPoints > 0 ? "不折抵" : `全部折抵 ${maxPoints.toLocaleString()} 點`}
                  </button>
                </div>
              </div>
            ) : (
              <p className="mb-3 text-sm text-gray-600">目前沒有可折抵的點數。</p>
            )}
            {pointsToUse > 0 && (
              <div className="mb-3 flex items-center justify-between text-base">
                <span className="text-gray-700">點數折抵</span>
                <span className="font-bold text-green-700">-{formatPrice(pointsToUse)}</span>
              </div>
            )}
            <div className="flex justify-between items-center pt-3 border-t border-gray-200">
              <span className="font-bold text-lg text-gray-900">應付總額</span>
              <span className="text-2xl font-bold text-destructive">{formatPrice(finalTotal)}</span>
            </div>
          </div>
        </section>

        {/* Agreement */}
        <section className="bg-white p-4 rounded-xl shadow-sm border border-gray-100">
          <div className="flex items-start gap-3">
            <Checkbox
              id="checkout-agree"
              checked={agreed}
              onCheckedChange={(v) => setAgreed(v === true)}
              className="mt-0.5 h-6 w-6"
              data-testid="checkbox-checkout-agree"
            />
            <label htmlFor="checkout-agree" className="text-base leading-relaxed text-gray-800">
              我已閱讀並同意
              <Link href="/terms" target="_blank" className="mx-0.5 font-medium text-primary underline underline-offset-2">服務條款</Link>
              、
              <Link href="/returns" target="_blank" className="mx-0.5 font-medium text-primary underline underline-offset-2">退換貨政策</Link>
              與
              <Link href="/privacy" target="_blank" className="mx-0.5 font-medium text-primary underline underline-offset-2">隱私權政策</Link>
              。
            </label>
          </div>
        </section>
      </div>

      <div className="mt-auto sticky bottom-nav-offset lg:bottom-0 z-30 w-full bg-white border-t shadow-[0_-8px_20px_rgba(0,0,0,0.08)]">
        <div className="px-4 py-3">
          {missing.length > 0 && (
            <p className="mb-2 text-sm font-medium text-amber-800" role="status" data-testid="text-checkout-missing">
              還差：{missing.join("、")}
            </p>
          )}
          <Button
            className="w-full h-14 text-lg font-bold rounded-xl"
            onClick={handleSubmit}
            disabled={isSubmitting || missing.length > 0}
            data-testid="button-submit-order"
          >
            {isSubmitting ? "處理中..." : `確認下單　${formatPrice(finalTotal)}`}
          </Button>
        </div>
      </div>
    </div>
  );
}

// 購物車是空的時候導回購物車頁（放在 effect 裡，避免在畫面繪製途中換頁）
function Redirect({ to }: { to: string }) {
  const [, setLocation] = useLocation();
  useEffect(() => { setLocation(to); }, [to, setLocation]);
  return null;
}
