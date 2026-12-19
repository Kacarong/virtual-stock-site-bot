"use client";

import { useState } from "react";
import useSWR from "swr";
import { api } from "@/lib/api";

const fetcher = (u: string) => api(u);

const TOSS_LOGO = (code: string) =>
  `https://static.toss.im/png-icons/securities/icn-sec-fill-${code}.png`;

// 고화질 로고 후보를 순서대로 시도하고, 전부 실패하면 첫 글자로 대체.
function logoCandidates(
  market: string,
  code: string,
  coinLogos?: Record<string, string>
): string[] {
  if (market === "UPBIT") {
    const coin = code.replace(/^KRW-/, "");
    const cg = coinLogos?.[code];
    return [...(cg ? [cg] : []), `https://static.upbit.com/logos/${coin}.png`];
  }
  if (market === "KRX") {
    // 우선주(005935 등)는 토스에 로고가 없어 보통주(005930) 로고를 쓴다.
    const common = code.slice(0, -1) + "0";
    return common !== code ? [TOSS_LOGO(code), TOSS_LOGO(common)] : [TOSS_LOGO(code)];
  }
  const t = encodeURIComponent(code);
  return [
    TOSS_LOGO(code),
    `https://assets.parqet.com/logos/symbol/${t}?format=png&size=256`,
    `https://financialmodelingprep.com/image-stock/${t}.png`,
  ];
}

/** 종목·코인 로고 (원형). size = px. */
export function StockLogo({
  market,
  code,
  name,
  size = 28,
}: {
  market: string;
  code: string;
  name: string;
  size?: number;
}) {
  const isCoin = market === "UPBIT";
  const { data: coinLogos, error } = useSWR<Record<string, string>>(
    isCoin ? "/market/coin-logos" : null,
    fetcher,
    { revalidateOnFocus: false, dedupingInterval: 600000 }
  );
  const [idx, setIdx] = useState(0);
  // 코인은 고화질 맵을 받은 뒤에 시도해야 저화질 업비트 로고가 먼저 뜨지 않는다.
  const waiting = isCoin && !coinLogos && !error;
  const urls = waiting ? [] : logoCandidates(market, code, coinLogos);
  const url = urls[idx];
  const box = { width: size, height: size };
  if (!url)
    return (
      <div
        style={{ ...box, fontSize: Math.max(10, Math.round(size * 0.4)) }}
        className="flex shrink-0 items-center justify-center rounded-full bg-bg-3 font-semibold text-ink-2"
      >
        {name.slice(0, 1)}
      </div>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={url}
      src={url}
      alt=""
      width={size}
      height={size}
      style={box}
      className="shrink-0 rounded-full bg-white object-contain"
      onError={() => setIdx((i) => i + 1)}
    />
  );
}
