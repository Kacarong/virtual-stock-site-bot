"use client";

import useSWR from "swr";
import { api, fmtSmart } from "@/lib/api";

type Level = { price: number; volume: number };
type Book = { asks: Level[]; bids: Level[]; currency: string | null };

const fetcher = (u: string) => api(u);

function fmtP(v: number, market: string): string {
  if (!isFinite(v)) return "-";
  if (market === "UPBIT") return fmtSmart(v); // 코인은 가격대별 소수점 (1원 미만 코인이 0으로 보이던 문제)
  if (market === "KRX") return Math.round(v).toLocaleString();
  return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

// 코인 수량은 크기별 소수점 (기본 3자리면 0.0001 BTC가 0으로 보인다)
function fmtV(v: number, market: string): string {
  return market === "UPBIT" ? fmtSmart(v) : v.toLocaleString();
}

/**
 * 토스증권식 호가: 가운데 가격(+전일 대비 %), 왼쪽 판매 잔량(파랑), 오른쪽 구매 잔량(빨강).
 * 가격을 누르면 onPick으로 지정가 주문 가격을 채운다.
 */
export function OrderBook({
  market,
  code,
  price,
  prevClose,
  onPick,
}: {
  market: string;
  code: string;
  price?: number | null;
  prevClose?: number | null;
  onPick?: (price: number) => void;
}) {
  const { data, error } = useSWR<Book>(`/market/orderbook/${market}/${code}`, fetcher, {
    refreshInterval: 2000,
    keepPreviousData: true,
  });

  const asks = (data?.asks || []).slice(0, 10);
  const bids = (data?.bids || []).slice(0, 10);
  const maxVol = Math.max(1, ...asks.map((a) => a.volume), ...bids.map((b) => b.volume));

  const head = (
    <div className="flex h-11 items-center border-b border-bg-3 px-3">
      <span className="chip chip-on">호가</span>
    </div>
  );

  if (!data || (asks.length === 0 && bids.length === 0)) {
    return (
      <section className="panel min-w-0">
        {head}
        <p className="py-16 text-center text-[13px] text-ink-3">{data || error ? "호가 정보가 없어요" : "불러오는 중…"}</p>
      </section>
    );
  }

  const Row = ({ lv, side }: { lv: Level; side: "ask" | "bid" }) => {
    const pct = prevClose ? ((lv.price - prevClose) / prevClose) * 100 : null;
    const color = pct == null || pct === 0 ? "text-ink-1" : pct > 0 ? "text-up" : "text-down";
    const isCur = price != null && Math.abs(lv.price - price) < 1e-9;
    const bar = (
      <div
        className={`absolute inset-y-[3px] ${side === "ask" ? "right-0 bg-down/15" : "left-0 bg-up/15"}`}
        style={{ width: `${(lv.volume / maxVol) * 100}%` }}
      />
    );
    return (
      <div
        className={`grid grid-cols-[1fr_1.25fr_1fr] items-center text-[13px] ${
          side === "ask" ? "bg-down/[0.03]" : "bg-up/[0.03]"
        }`}
      >
        <div className="relative h-9 overflow-hidden">
          {side === "ask" && (
            <>
              {bar}
              <span className="relative flex h-full items-center justify-end pr-2 text-ink-2">
                {fmtV(lv.volume, market)}
              </span>
            </>
          )}
        </div>
        <button
          onClick={() => onPick?.(lv.price)}
          title="이 가격으로 지정가 주문"
          className={`flex h-9 flex-col items-center justify-center leading-tight transition hover:bg-bg-2 ${
            isCur ? "rounded-[4px] ring-1 ring-inset ring-ink-1" : ""
          }`}
        >
          <span className={`font-semibold ${color}`}>{fmtP(lv.price, market)}</span>
          {pct != null && <span className={`text-[11px] ${color}`}>{pct > 0 ? "+" : ""}{pct.toFixed(2)}%</span>}
        </button>
        <div className="relative h-9 overflow-hidden">
          {side === "bid" && (
            <>
              {bar}
              <span className="relative flex h-full items-center pl-2 text-ink-2">{fmtV(lv.volume, market)}</span>
            </>
          )}
        </div>
      </div>
    );
  };

  const askSum = asks.reduce((a, b) => a + b.volume, 0);
  const bidSum = bids.reduce((a, b) => a + b.volume, 0);

  return (
    <section className="panel flex min-w-0 flex-col">
      {head}
      <div className="thin-scroll max-h-[480px] flex-1 overflow-y-auto">
        {[...asks].reverse().map((a, i) => (
          <Row key={`a${i}`} lv={a} side="ask" />
        ))}
        {bids.map((b, i) => (
          <Row key={`b${i}`} lv={b} side="bid" />
        ))}
      </div>
      <div className="grid grid-cols-[1fr_1.25fr_1fr] border-t border-bg-3 py-2 text-[12px]">
        <span className="pr-2 text-right font-semibold text-down">{fmtV(askSum, market)}</span>
        <span className="text-center text-ink-3">잔량 합계</span>
        <span className="pl-2 font-semibold text-up">{fmtV(bidSum, market)}</span>
      </div>
    </section>
  );
}
