"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { api, pctClass } from "@/lib/api";
import { useFxRate } from "@/lib/useIndicators";
import { useUsdToKrw } from "@/lib/useUsdToKrw";
import { fmtSidePrice } from "@/components/SymbolRow";
import { StockLogo } from "@/components/StockLogo";

type Item = {
  symbol_id: number | null;
  market: string;
  code: string;
  name: string;
  currency: string;
  price: number | null;
  change_pct: number | null;
};

type Group = {
  key: string;
  label: string;
  items: Item[];
};

const fetcher = (u: string) => api(u);

type MarketKey = "ALL" | "KR" | "US" | "CRYPTO";

const MARKET_TABS: { key: MarketKey; label: string; match: (m: string) => boolean }[] = [
  { key: "ALL", label: "전체", match: () => true },
  { key: "KR", label: "국내", match: (m) => m === "KRX" },
  { key: "US", label: "미국", match: (m) => ["NASDAQ", "NYSE", "AMEX"].includes(m) },
  { key: "CRYPTO", label: "코인", match: (m) => m === "UPBIT" },
];

export function IndustryBoard() {
  const { data, isLoading } = useSWR<Group[]>("/market/industries", fetcher, {
    refreshInterval: (latest) => {
      // 가격이 절반 미만이면 빠른 재시도
      if (!latest) return 5000;
      const flat = latest.flatMap((g) => g.items);
      const priced = flat.filter((it) => it.price !== null).length;
      const ratio = flat.length ? priced / flat.length : 0;
      return ratio < 0.5 ? 5000 : 20000;
    },
    keepPreviousData: true,
  });
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // 해외 가격은 홈·사이드 패널과 같은 원화/달러 설정을 따른다
  const [showKrw] = useUsdToKrw();
  const rate = useFxRate();
  const [marketKey, setMarketKey] = useState<MarketKey>("ALL");

  const groups = data || [];
  const active =
    groups.find((g) => g.key === activeKey) || groups[0] || null;

  const filteredItems = useMemo(() => {
    if (!active) return [] as Item[];
    const mt = MARKET_TABS.find((t) => t.key === marketKey)!;
    return active.items.filter((it) => mt.match(it.market));
  }, [active, marketKey]);

  // 카테고리별 시장 보유 여부 (탭 disable 판단)
  const availableMarkets = useMemo(() => {
    if (!active) return new Set<MarketKey>();
    const s = new Set<MarketKey>(["ALL"]);
    for (const it of active.items) {
      if (it.market === "KRX") s.add("KR");
      else if (["NASDAQ", "NYSE", "AMEX"].includes(it.market)) s.add("US");
      else if (it.market === "UPBIT") s.add("CRYPTO");
    }
    return s;
  }, [active]);

  const activeKeyNow = active?.key || groups[0]?.key;

  return (
    <div className="panel flex min-h-[600px] flex-col lg:flex-row">
      {/* 왼쪽 목록 (토스증권 "주식 골라보기"식) — 좁은 화면에선 가로 칩 */}
      <aside className="shrink-0 border-b border-bg-3 lg:w-[200px] lg:border-b-0 lg:border-r">
        <p className="hidden px-4 pb-1 pt-5 text-[14px] font-bold text-ink-1 lg:block">종류별 종목</p>
        <p className="hidden px-4 pb-2 text-[12px] text-ink-3 lg:block">업종·테마별로 묶었어요</p>
        <ul className="no-scrollbar flex gap-1 overflow-x-auto p-2 lg:flex-col lg:gap-0.5 lg:overflow-visible">
          {groups.map((g) => (
            <li key={g.key} className="shrink-0">
              <button
                onClick={() => {
                  setActiveKey(g.key);
                  setMarketKey("ALL");
                }}
                className={`flex w-full items-center justify-between gap-2 whitespace-nowrap rounded-[9px] px-3 py-2 text-left text-[14px] font-medium transition ${
                  activeKeyNow === g.key ? "bg-bg-2 font-semibold text-ink-1" : "text-ink-2 hover:bg-bg-2"
                }`}
              >
                {g.label}
                <span className="text-[12px] text-ink-4">{g.items.length}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="min-w-0 flex-1 p-3 sm:p-4 lg:p-5">
        {isLoading && !data ? (
          <div className="p-8 text-center text-sm text-ink-3">불러오는 중…</div>
        ) : groups.length === 0 || !active ? (
          <div className="p-8 text-center text-sm text-ink-3">데이터 없음</div>
        ) : (
          <>
            <h2 className="text-[20px] font-bold text-ink-1">{active.label}</h2>
            <div className="mb-2 mt-3 flex items-center gap-2">
              <div className="seg">
                {MARKET_TABS.map((t) => {
                  const enabled = availableMarkets.has(t.key);
                  return (
                    <button
                      key={t.key}
                      data-on={marketKey === t.key} aria-pressed={marketKey === t.key}
                      onClick={() => enabled && setMarketKey(t.key)}
                      disabled={!enabled}
                      className="!flex-none disabled:opacity-40"
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
              <span className="ml-auto text-[13px] text-ink-3">검색된 종목 · {filteredItems.length}개</span>
            </div>

            <div className="grid grid-cols-[22px_minmax(0,1fr)_88px_56px] items-center gap-1.5 sm:grid-cols-[28px_minmax(0,1fr)_120px_84px] sm:gap-2 border-b border-bg-3 px-1 py-2.5 text-[13px] text-ink-3 sm:px-2">
              <span className="whitespace-nowrap text-center">순위</span>
              <span>종목</span>
              <span className="text-right">현재가</span>
              <span className="text-right">등락률</span>
            </div>
            {filteredItems.length > 0 ? (
              <ul>
                {filteredItems.map((it, i) => {
                  const ok = it.change_pct !== null && isFinite(it.change_pct);
                  return (
                    <li key={`${it.market}-${it.code}`}>
                      <Link
                        href={`/symbols/${it.market}/${encodeURIComponent(it.code)}`}
                        className="grid h-[52px] grid-cols-[22px_minmax(0,1fr)_88px_56px] items-center gap-1.5 sm:grid-cols-[28px_minmax(0,1fr)_120px_84px] sm:gap-2 rounded-[10px] px-1 text-[13px] font-semibold transition hover:bg-bg-2 sm:px-2"
                      >
                        <span className="text-center text-ink-2">{i + 1}</span>
                        <span className="flex min-w-0 items-center gap-2 sm:gap-3">
                          <StockLogo market={it.market} code={it.code} name={it.name} size={28} />
                          <span className="truncate text-ink-1">{it.name}</span>
                        </span>
                        <span className="text-right text-ink-1">
                          {it.price !== null && isFinite(it.price)
                            ? fmtSidePrice(it.price, it.market, showKrw, rate)
                            : "-"}
                        </span>
                        <span className={`text-right ${ok ? pctClass(it.change_pct as number) : "text-ink-3"}`}>
                          {ok ? `${(it.change_pct as number) > 0 ? "+" : ""}${(it.change_pct as number).toFixed(2)}%` : "-"}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="p-8 text-center text-sm text-ink-3">해당 시장에 종목이 없습니다</div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
