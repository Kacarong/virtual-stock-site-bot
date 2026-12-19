"use client";

import { useState } from "react";
import useSWR from "swr";
import { api } from "@/lib/api";

const fetcher = (u: string) => api(u);

const TOSS = "https://static.toss.im";
const TOSS_LOGO = (code: string) => `${TOSS}/png-icons/securities/icn-sec-fill-${code}.png`;
const WICS = (id: string) => `${TOSS}/assets/icon/securities/icn-wics-${id}.png`;

// 토스증권 종목 정보(logoImageUrl)가 규칙에서 벗어나는 종목.
// 로고가 없는 종목은 토스처럼 업종(WICS) 아이콘을 쓴다.
const TOSS_LOGO_OVERRIDES: Record<string, string> = {
  "199430": `${TOSS}/png-icons/timeline/icn-sec-fill-199430.png`,
  "338840": `${TOSS}/png-icons/securities/icn-sec-fil-338840.png`,
  "416180": `${TOSS}/png-icons/securities/icn-sec-fil-416180.png?20231019`,
  "446540": `${TOSS}/png-icons/securities/icon-sec-fill-446540.png`,
  "451760": `${TOSS}/png-icons/securities/icon-sec-fill-451760.png`,
  "340450": TOSS_LOGO("006280"),
  "064400": TOSS_LOGO("003550"),
  "271160": WICS("201010"),
  "471800": WICS("201060"),
  "498150": WICS("352030"),
  "0012G0": WICS("451030"),
};

// 고화질 로고 후보를 순서대로 시도하고, 전부 실패하면 첫 글자로 대체.
function logoCandidates(
  market: string,
  code: string,
  name: string,
  coinLogos?: Record<string, string>
): string[] {
  if (market === "UPBIT") {
    const coin = code.replace(/^KRW-/, "");
    const cg = coinLogos?.[code];
    return [...(cg ? [cg] : []), `https://static.upbit.com/logos/${coin}.png`];
  }
  if (market === "KRX") {
    const out: string[] = [];
    if (TOSS_LOGO_OVERRIDES[code]) out.push(TOSS_LOGO_OVERRIDES[code]);
    out.push(TOSS_LOGO(code));
    // 영문이 섞인 새 종목코드(0197X0 등)는 토스에서 A를 붙인 이름을 쓴다.
    if (/^\d{4}[A-Z]\d$/.test(code)) out.push(TOSS_LOGO("A" + code));
    // 우선주(005935, 45226K 등)는 토스에 로고가 없어 보통주(005930) 로고를 쓴다.
    // 이름으로 가려야 ETN(570127 등)이 다른 종목 로고를 받지 않는다.
    if (/우[BC]?(\(전환\))?$/.test(name)) out.push(TOSS_LOGO(code.slice(0, -1) + "0"));
    return out;
  }
  const t = encodeURIComponent(code);
  return [
    TOSS_LOGO(code),
    `https://assets.parqet.com/logos/symbol/${t}?format=png&size=256`,
    `https://financialmodelingprep.com/image-stock/${t}.png`,
  ];
}

// 토스증권 로고 모양 (24×24 기준 스쿼클).
const SQUIRCLE =
  "M0 11.57C0 2.38 2.38 0 11.57 0H12.43C21.62 0 24 2.38 24 11.57V12.43C24 21.62 21.62 24 12.43 24H11.57C2.38 24 0 21.62 0 12.43V11.57Z";
const squircleClip = (size: number) =>
  `path("${SQUIRCLE.replace(/\d+(\.\d+)?/g, (n) => String(Math.round(Number(n) * (size / 24) * 100) / 100))}")`;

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
  const urls = waiting ? [] : logoCandidates(market, code, name, coinLogos);
  const url = urls[idx];
  // 같은 주소로 실패가 두 번 들어와도 한 칸만 넘긴다.
  const fail = (u: string) => setIdx((i) => (urls[i] === u ? i + 1 : i));
  // 서버 렌더된 <img>가 하이드레이션 전에 실패하면 onError가 오지 않으므로 마운트 때 한 번 더 확인한다.
  const checkLoaded = (el: HTMLImageElement | null) => {
    if (el && url && el.complete && el.naturalWidth === 0) fail(url);
  };
  const box = { width: size, height: size };
  const letter = (
    <div
      style={{ ...box, fontSize: Math.max(10, Math.round(size * 0.4)) }}
      className={`flex shrink-0 items-center justify-center bg-bg-3 font-semibold text-ink-2 ${isCoin ? "rounded-full" : ""}`}
    >
      {name.slice(0, 1)}
    </div>
  );
  if (isCoin)
    return url ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        key={url}
        src={url}
        alt=""
        width={size}
        height={size}
        style={box}
        className="shrink-0 rounded-full bg-white object-contain"
        ref={checkLoaded}
        onError={() => fail(url)}
      />
    ) : (
      letter
    );
  // 주식: 토스증권처럼 스쿼클로 자르고 1px 옅은 테두리를 겹친다.
  return (
    <span className="relative block shrink-0" style={{ ...box, clipPath: squircleClip(size) }}>
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={url}
          src={url}
          alt=""
          width={size}
          height={size}
          style={box}
          className={`block object-contain ${url.startsWith(TOSS) ? "" : "bg-white"}`}
          ref={checkLoaded}
          onError={() => fail(url)}
        />
      ) : (
        letter
      )}
      <svg className="pointer-events-none absolute inset-0" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
        <path d={SQUIRCLE} fill="none" stroke="var(--logo-line)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}
