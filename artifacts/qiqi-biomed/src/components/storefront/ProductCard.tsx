import { Link, useLocation } from "wouter";
import { Minus, Plus, ShoppingBag, ShoppingCart } from "lucide-react";
import type { Product, Member } from "@workspace/api-client-react";
import { useAddCartItem, useGetCart, useRemoveCartItem, useUpdateCartItem, getGetCartQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { formatPrice } from "@/lib/utils";

export function tierPrice(p: Product, me?: Member | null) {
  if (me?.tier === "hospital") return p.priceHospital;
  if (me?.tier === "clinic") return p.priceClinic;
  return p.priceConsumer;
}
export function tierLabel(me?: Member | null) {
  if (me?.tier === "hospital") return "醫院專屬價";
  if (me?.tier === "clinic") return "合作價";
  return "售價";
}

/** Shared add-to-cart: variant products (detected from detail payload or backend rejection) route to detail. */
export function useStoreAddToCart(isSignedIn: boolean) {
  const { mutate, isPending } = useAddCartItem();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const add = (p: Product) => {
    if (!isSignedIn) {
      toast({ title: "請先登入會員", description: "登入後即可加入購物車", duration: 2500 });
      setLocation("/sign-in");
      return;
    }
    if (p.variants && p.variants.length > 0) {
      setLocation(`/product/${p.id}`);
      return;
    }
    mutate({ data: { productId: p.id, quantity: 1 } }, {
      onSuccess: () => {
        toast({ title: "已加入購物車", description: p.name, duration: 2000 });
        qc.invalidateQueries({ queryKey: getGetCartQueryKey() });
      },
      onError: () => {
        toast({ title: "無法加入購物車", description: "請前往商品頁確認規格、購買資格及庫存，或稍後再試。", variant: "destructive", duration: 4000 });
      },
    });
  };
  return { add, isPending };
}

export function ProductCard({ product, me, onAdd }: { product: Product; me?: Member | null; onAdd: (p: Product) => void }) {
  const soldOut = product.stock <= 0;
  const hasVariants = !!product.variants && product.variants.length > 0;
  // 一鍵加入（長輩好操作）：點一下就 +1，加入後原地變成加減數量，不用進商品頁
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: cart } = useGetCart({ query: { enabled: !!me, queryKey: getGetCartQueryKey() } });
  const line = hasVariants ? undefined : cart?.find((i) => i.product.id === product.id && !i.variant);
  const inCart = line?.quantity ?? 0;
  const { mutate: addItem, isPending: adding } = useAddCartItem();
  const { mutate: updateItem, isPending: updating } = useUpdateCartItem();
  const { mutate: removeItem, isPending: removing } = useRemoveCartItem();
  const busy = adding || updating || removing;
  const refresh = () => qc.invalidateQueries({ queryKey: getGetCartQueryKey() });
  const failed = () => toast({ title: "沒有改成功", description: "請再點一次，或稍後再試。", variant: "destructive", duration: 3000 });
  const plus = () => addItem({ data: { productId: product.id, quantity: 1 } }, { onSuccess: refresh, onError: failed });
  const minus = () => {
    if (!line) return;
    if (line.quantity <= 1) removeItem({ id: line.id }, { onSuccess: refresh, onError: failed });
    else updateItem({ id: line.id, data: { quantity: line.quantity - 1 } }, { onSuccess: refresh, onError: failed });
  };
  return (
    <article className="group flex flex-col" data-testid={`card-product-${product.id}`}>
      <Link
        href={`/product/${product.id}`}
        className="relative block overflow-hidden rounded-lg border-2 border-primary/80 bg-white focus-visible:outline-offset-4"
        data-testid={`link-product-${product.id}`}
      >
        <div className="flex items-center justify-between bg-primary px-2.5 py-1 text-sm font-medium tracking-wider text-white">
          <span>七期生醫</span>
          <span className="opacity-80">{product.code}</span>
        </div>
        <div className="aspect-square bg-white flex items-center justify-center overflow-hidden">
          {product.imageUrl ? (
            <img src={product.imageUrl} alt={product.name} loading="lazy" className="h-full w-full object-contain p-2 transition-transform duration-500 group-hover:scale-[1.04]" />
          ) : (
            <ShoppingBag className="text-primary/20" size={40} aria-hidden />
          )}
        </div>
        {(product.isHot || product.isNew) && (
          <div className={`py-1.5 text-center text-sm font-bold text-white ${product.isHot ? "bg-[hsl(352_72%_48%)]" : "bg-[hsl(196_82%_32%)]"}`}>
            {product.isHot ? "熱銷商品" : "新品上架"}
          </div>
        )}
        {soldOut && (
          <span className="absolute right-2 top-8 rounded bg-foreground/80 px-2 py-0.5 text-sm font-bold text-white">暫無庫存</span>
        )}
      </Link>
      <Link href={`/product/${product.id}`} className="mt-3 text-[15px] font-bold leading-snug text-foreground line-clamp-2 hover:text-primary">
        {product.name}
      </Link>
      {product.spec && <p className="mt-1 text-sm text-muted-foreground line-clamp-1">{product.spec}</p>}
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-sm text-muted-foreground">{tierLabel(me)}</span>
        <span className="text-base font-bold text-[hsl(196_82%_34%)]" data-testid={`text-price-${product.id}`}>
          {formatPrice(tierPrice(product, me))}
        </span>
      </div>
      {inCart > 0 ? (
        <div className="mt-3">
          <div className="flex h-12 items-stretch overflow-hidden rounded-lg border-2 border-primary bg-white" role="group" aria-label={`${product.name} 數量`}>
            <button type="button" onClick={minus} disabled={busy} aria-label="減少一件"
              className="flex w-12 shrink-0 items-center justify-center bg-primary/10 text-primary disabled:opacity-50" data-testid={`button-card-minus-${product.id}`}>
              <Minus size={22} strokeWidth={2.6} />
            </button>
            <span className="flex flex-1 items-center justify-center text-lg font-bold text-foreground" aria-live="polite" data-testid={`text-card-qty-${product.id}`}>{inCart}</span>
            <button type="button" onClick={plus} disabled={busy || inCart >= product.stock} aria-label="增加一件"
              className="flex w-12 shrink-0 items-center justify-center bg-primary text-white disabled:opacity-50" data-testid={`button-card-plus-${product.id}`}>
              <Plus size={22} strokeWidth={2.6} />
            </button>
          </div>
          <p className="mt-1 text-center text-sm font-bold text-primary">已放進購物車</p>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onAdd(product)}
          disabled={soldOut || busy}
          className="mt-3 flex h-12 w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-2 text-base font-bold text-white active:scale-[0.98] disabled:bg-muted disabled:text-muted-foreground"
          data-testid={`button-add-cart-${product.id}`}
        >
          {soldOut ? "暫無庫存" : hasVariants ? "選擇規格" : <><ShoppingCart size={20} aria-hidden />加入購物車</>}
        </button>
      )}
    </article>
  );
}

export function ProductCardSkeleton() {
  return (
    <div className="animate-pulse">
      <div className="aspect-[1/1.12] rounded-lg bg-primary/10" />
      <div className="mt-3 h-4 w-5/6 rounded bg-primary/10" />
      <div className="mt-2 h-4 w-1/3 rounded bg-primary/10" />
    </div>
  );
}
