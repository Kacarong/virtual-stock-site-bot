"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { warmGet } from "@/lib/api";

/**
 * 종목 링크에 마우스를 잠깐(80ms) 올리거나 누르기 시작하면(마우스 버튼·손가락을 댄 순간)
 * 종목 화면과 그 화면이 처음 부르는 시세·일봉·호가·체결을 미리 받는다.
 * 클릭이 끝났을 때는 이미 받고 있거나 받아 둔 상태라 화면이 바로 채워진다.
 * 요청 키는 종목 화면(app/symbols/[market]/[code]/page.tsx, OrderBook, RecentTrades)과 같아야 한다.
 */
export function SymbolPrefetch() {
  const router = useRouter();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const linkOf = (t: EventTarget | null) =>
      t instanceof Element ? t.closest<HTMLAnchorElement>('a[href^="/symbols/"]') : null;

    const warmUp = (a: HTMLAnchorElement) => {
      const href = a.getAttribute("href") || "";
      const m = href.match(/^\/symbols\/([^/?#]+)\/([^/?#]+)/);
      if (!m) return;
      const market = m[1];
      const code = decodeURIComponent(m[2]);
      router.prefetch(href);
      warmGet(`/market/quote/${market}/${code}`);
      warmGet(`/market/history/${market}/${code}?interval=1d`);
      warmGet(`/market/orderbook/${market}/${code}`);
      warmGet(`/market/trades/${market}/${code}?count=30`);
      warmGet(`/market/search?q=${encodeURIComponent(code)}`);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(timer);
      const a = linkOf(e.target);
      if (a) timer = setTimeout(() => warmUp(a), 80);
    };
    const onDown = (e: PointerEvent) => {
      const a = linkOf(e.target);
      if (!a) return;
      clearTimeout(timer);
      warmUp(a);
    };

    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerdown", onDown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [router]);

  return null;
}
