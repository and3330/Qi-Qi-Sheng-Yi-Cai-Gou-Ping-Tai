import { useMemo } from "react";
import { Link, useLocation } from "wouter";
import { Trash2, Plus, Minus, ArrowRight, ShoppingBag, AlertTriangle } from "lucide-react";
import { formatPrice } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useGetCart, useUpdateCartItem, useRemoveCartItem, useClearCart, useGetMe, getGetCartQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";

export default function CartPage() {
  const [, setLocation] = useLocation();
  const { data: cart, isLoading } = useGetCart();
  const { data: me } = useGetMe();

  const { mutate: updateItem } = useUpdateCartItem();
  const { mutate: removeItem } = useRemoveCartItem();
  const { mutate: clearCartMutate } = useClearCart();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const handleClearCart = () => {
    clearCartMutate(undefined, {
      onSuccess: () => {
        toast({ title: "已清空購物車" });
        queryClient.invalidateQueries({ queryKey: getGetCartQueryKey() });
      }
    });
  };

  const getPrice = (item: any) => {
    const target = item.variant || item.product;
    if (me?.tier === "hospital") return target.priceHospital;
    if (me?.tier === "clinic") return target.priceClinic;
    return target.priceConsumer;
  };

  const getStock = (item: any): number => (item.variant ? item.variant.stock : item.product.stock) ?? 0;

  const total = useMemo(() => {
    return cart?.reduce((sum, item) => sum + (getPrice(item) * item.quantity), 0) || 0;
  }, [cart, me]);

  const totalQty = useMemo(() => cart?.reduce((sum, item) => sum + item.quantity, 0) || 0, [cart]);
  const hasShortage = useMemo(() => !!cart?.some((item) => item.quantity > getStock(item)), [cart]);

  const handleUpdateQuantity = (id: number, quantity: number) => {
    updateItem({ id, data: { quantity } }, {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: getGetCartQueryKey() })
    });
  };

  const handleRemove = (id: number) => {
    removeItem({ id }, {
      onSuccess: () => {
        toast({ title: "已移除商品" });
        queryClient.invalidateQueries({ queryKey: getGetCartQueryKey() });
      }
    });
  };

  if (isLoading) {
    return (
      <div className="flex flex-col min-h-screen bg-gray-50 pb-20 pt-4 px-4 space-y-4">
        <Skeleton className="h-8 w-1/3 mb-2" />
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-36 w-full rounded-xl" />
      </div>
    );
  }

  if (!cart || cart.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] px-4 animate-in fade-in">
        <div className="w-24 h-24 bg-[hsl(200_30%_95%)] rounded-full flex items-center justify-center mb-6">
          <ShoppingBag size={48} className="text-primary/40" />
        </div>
        <h1 className="text-2xl font-bold text-gray-900 mb-2">購物車是空的</h1>
        <p className="text-base text-gray-600 mb-8 text-center">到商城挑選商品，點一下「加入購物車」就會出現在這裡。</p>
        <Button asChild className="h-12 rounded-full px-10 text-base font-bold"><Link href="/shop">去商城逛逛</Link></Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 animate-in fade-in">
      <div className="bg-white px-4 pt-safe pb-3 shadow-sm sticky top-[var(--sf-header-h,0px)] z-30 flex justify-between items-center">
        <h1 className="font-bold text-xl text-gray-900 pt-2">
          購物車
          <span className="ml-2 text-base font-medium text-gray-600">{cart.length} 項、共 {totalQty} 件</span>
        </h1>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" className="mt-2 h-11 px-3 text-base text-gray-600 hover:text-destructive" data-testid="button-clear-cart">
              清空
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent className="w-[90vw] max-w-[400px] rounded-2xl">
            <AlertDialogHeader>
              <AlertDialogTitle>要清空購物車嗎？</AlertDialogTitle>
              <AlertDialogDescription className="text-base">
                購物車裡的 {cart.length} 項商品會全部移除。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="h-12 text-base">先不要</AlertDialogCancel>
              <AlertDialogAction className="h-12 bg-destructive text-base text-white hover:bg-destructive/90" onClick={handleClearCart} data-testid="button-confirm-clear-cart">
                清空
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      <ul className="p-4 space-y-3">
        {cart.map(item => {
          const stock = getStock(item);
          const short = item.quantity > stock;
          return (
            <li key={item.id} className="bg-white rounded-xl p-3 shadow-sm border border-gray-100" data-testid={`cart-item-${item.id}`}>
              <div className="flex gap-3">
                <Link href={`/product/${item.productId}`} className="w-24 h-24 bg-[hsl(200_30%_97%)] rounded-lg overflow-hidden flex-shrink-0 flex items-center justify-center" aria-label={`查看 ${item.product.name}`}>
                  {item.product.imageUrl ? (
                    <img loading="lazy" decoding="async" src={item.product.imageUrl} alt="" className="w-full h-full object-cover mix-blend-multiply" />
                  ) : (
                    <ShoppingBag className="text-gray-300" size={28} />
                  )}
                </Link>

                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-start gap-1">
                    <Link href={`/product/${item.productId}`} className="min-w-0">
                      <h2 className="font-bold text-base text-gray-900 line-clamp-2 leading-snug">{item.product.name}</h2>
                    </Link>
                    <button
                      type="button"
                      onClick={() => handleRemove(item.id)}
                      aria-label={`移除 ${item.product.name}`}
                      className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-gray-500 hover:bg-destructive/10 hover:text-destructive"
                      data-testid={`button-remove-${item.id}`}
                    >
                      <Trash2 size={20} />
                    </button>
                  </div>
                  {item.variant && (
                    <span className="inline-block bg-primary/10 text-primary text-sm px-2 py-0.5 rounded mt-0.5">
                      規格：{item.variant.name}
                    </span>
                  )}
                  <div className="text-sm text-gray-600 mt-1">{item.product.spec || `編號 ${item.product.code}`}</div>
                  <div className="text-sm text-gray-600 mt-1">單價 {formatPrice(getPrice(item))}</div>
                </div>
              </div>

              {short && (
                <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800" data-testid={`cart-item-short-${item.id}`}>
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                  {stock > 0 ? `庫存只剩 ${stock} 件，請減少數量。` : "這項商品目前沒有庫存，可能無法出貨。"}
                </p>
              )}

              <div className="mt-3 flex items-center justify-between border-t border-gray-100 pt-3">
                <div className="flex items-center overflow-hidden rounded-lg border border-gray-300 bg-white h-12">
                  <button
                    type="button"
                    aria-label="減少一件"
                    className="w-12 h-full flex items-center justify-center text-gray-800 disabled:opacity-40"
                    onClick={() => handleUpdateQuantity(item.id, item.quantity - 1)}
                    disabled={item.quantity <= 1}
                  >
                    <Minus size={20} />
                  </button>
                  <div className="min-w-12 h-full flex items-center justify-center px-2 font-bold text-lg border-x border-gray-300" aria-live="polite" aria-label={`數量 ${item.quantity}`}>
                    {item.quantity}
                  </div>
                  <button
                    type="button"
                    aria-label="增加一件"
                    className="w-12 h-full flex items-center justify-center text-gray-800 disabled:opacity-40"
                    onClick={() => handleUpdateQuantity(item.id, item.quantity + 1)}
                    disabled={item.quantity >= stock}
                  >
                    <Plus size={20} />
                  </button>
                </div>
                <div className="text-right">
                  <div className="text-sm text-gray-600">小計</div>
                  <div className="text-xl font-bold text-[hsl(var(--sf-deep))]">{formatPrice(getPrice(item) * item.quantity)}</div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="px-4 pb-6">
        <Link href="/shop" className="flex h-12 items-center justify-center rounded-xl border border-primary/40 bg-white text-base font-bold text-primary" data-testid="link-continue-shopping">
          繼續選購
        </Link>
      </div>

      <div className="mt-auto sticky bottom-nav-offset lg:bottom-0 z-30 w-full bg-white border-t shadow-[0_-8px_20px_rgba(0,0,0,0.08)]">
        <div className="px-4 py-3">
          {hasShortage && (
            <p className="mb-2 text-sm font-medium text-amber-800">有商品庫存不足，結帳時可能無法成立訂單。</p>
          )}
          <div className="flex justify-between items-baseline mb-3">
            <span className="text-base text-gray-700">共 {totalQty} 件，合計</span>
            <span className="text-2xl font-bold text-destructive" data-testid="text-cart-total">{formatPrice(total)}</span>
          </div>
          <Button
            className="w-full h-14 text-lg font-bold rounded-xl"
            onClick={() => setLocation("/checkout")}
            data-testid="button-go-checkout"
          >
            去結帳 <ArrowRight size={20} className="ml-2" />
          </Button>
        </div>
      </div>
    </div>
  );
}
