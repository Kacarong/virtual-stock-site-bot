"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { FxModal } from "@/components/FxModal";
import { api, fmtKRW, fmtPrice, fmtUSD, isUnauthorized, pctClass } from "@/lib/api";
import { StockLogo } from "@/components/StockLogo";

type Holding = {
  symbol_id: number;
  code: string;
  name: string;
  market: string;
  currency: string;
  value: string;
  pnl_pct: string;
};

type Portfolio = {
  cash_krw: string;
  cash_usd: string;
  usdkrw: string;
  holdings: Holding[];
  summary: {
    total_assets_krw: string;
    total_pnl_krw: string;
    total_pnl_pct: string;
  };
};

const fetcher = (u: string) => api(u);

const HOLDING_GROUPS: { key: string; label: string; markets: string[] }[] = [
  { key: "KRX", label: "국내주식", markets: ["KRX"] },
  { key: "US", label: "해외주식", markets: ["NASDAQ", "NYSE", "AMEX"] },
  { key: "UPBIT", label: "코인", markets: ["UPBIT"] },
];

export function MyInvestmentPanel() {
  const { data, error, mutate } = useSWR<Portfolio>("/portfolio", fetcher, {
    refreshInterval: 5000,
    shouldRetryOnError: false,
  });
  const { data: pending } = useSWR<any[]>("/orders?status=PENDING", fetcher, {
    refreshInterval: 5000,
    shouldRetryOnError: false,
  });
  const [fxOpen, setFxOpen] = useState(false);

  if (isUnauthorized(error))
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
        <p className="text-[14px] text-ink-3">내 투자를 보려면 로그인이 필요해요</p>
        <Link
          href="/login"
          className="rounded-[8px] px-3 py-1.5 text-[13px] font-semibold text-ink-1"
          style={{ backgroundColor: "rgb(var(--chip) / 0.06)" }}
        >
          로그인하기
        </Link>
      </div>
    );
  if (error) return null;
  if (!data)
    return <p className="px-4 py-10 text-center text-[13px] text-ink-3">불러오는 중…</p>;

  const s = data.summary;
  const pnl = Number(s.total_pnl_krw);
  return (
    <div className="px-1">
      <div className="px-3 pb-4 pt-1">
        <p className="text-[13px] text-ink-3">총 자산</p>
        <p className="mt-0.5 text-[22px] font-bold text-ink-1">{fmtKRW(s.total_assets_krw)}</p>
        <p className={`text-[13px] font-medium ${pctClass(s.total_pnl_pct)}`}>
          {pnl > 0 ? "+" : ""}
          {fmtKRW(s.total_pnl_krw)} ({Number(s.total_pnl_pct).toFixed(2)}%)
        </p>
        <div className="mt-3 space-y-1.5 rounded-[12px] bg-bg-2 px-3 py-2.5 text-[13px]">
          <div className="flex justify-between">
            <span className="text-ink-3">원화</span>
            <span className="font-semibold text-ink-1">{fmtKRW(data.cash_krw)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-3">달러</span>
            <span className="font-semibold text-ink-1">{fmtUSD(data.cash_usd)}</span>
          </div>
        </div>
        <button
          onClick={() => setFxOpen(true)}
          className="mt-2 w-full rounded-[9px] py-2 text-[13px] font-semibold text-ink-2 transition hover:brightness-95"
          style={{ backgroundColor: "rgb(var(--chip) / 0.05)" }}
        >
          환전하기
        </button>
      </div>

      <div className="border-t border-bg-3 pt-3">
        <h4 className="px-3 pb-1 text-[13px] font-semibold text-ink-3">보유 종목</h4>
        {data.holdings.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-3">보유 종목이 없어요</p>
        ) : (
          HOLDING_GROUPS.map((g) => {
            const items = data.holdings.filter((h) => g.markets.includes(h.market));
            if (items.length === 0) return null;
            return (
              <div key={g.key} className="pb-1">
                <p className="px-3 pt-2 text-[11px] font-semibold text-ink-4">{g.label}</p>
                <ul>
                  {items.map((h) => (
                    <li key={h.symbol_id}>
                      <Link
                        href={`/symbols/${h.market}/${encodeURIComponent(h.code)}`}
                        className="flex items-center gap-3 rounded-[10px] px-3 py-2 transition hover:bg-bg-2"
                      >
                        <StockLogo market={h.market} code={h.code} name={h.name} size={32} />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink-1">
                          {h.name}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-[13px] font-semibold text-ink-1">
                            {fmtPrice(h.value, h.market, h.currency)}
                          </span>
                          <span className={`block text-[12px] font-medium ${pctClass(h.pnl_pct)}`}>
                            {Number(h.pnl_pct) > 0 ? "+" : ""}
                            {Number(h.pnl_pct).toFixed(2)}%
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </div>

      <div className="mt-2 border-t border-bg-3 pt-3">
        <div className="flex items-center justify-between px-3 pb-1">
          <h4 className="text-[13px] font-semibold text-ink-3">대기 중인 주문</h4>
          <Link href="/orders" className="text-[12px] text-ink-3 hover:text-ink-2">
            전체 보기
          </Link>
        </div>
        {!pending?.length ? (
          <p className="py-6 text-center text-[13px] text-ink-3">대기 중인 주문이 없어요</p>
        ) : (
          <ul>
            {pending.slice(0, 6).map((o) => (
              <li key={o.id} className="flex items-center justify-between px-3 py-2 text-[13px]">
                <span className="min-w-0 truncate font-medium text-ink-1">{o.name}</span>
                <span className={`shrink-0 font-semibold ${o.side === "BUY" ? "text-up" : "text-down"}`}>
                  {o.side === "BUY" ? "구매" : "판매"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {fxOpen && (
        <FxModal
          cashKrw={data.cash_krw}
          cashUsd={data.cash_usd}
          rate={Number(data.usdkrw) || 1}
          onClose={() => setFxOpen(false)}
          onDone={() => mutate()}
        />
      )}
    </div>
  );
}
