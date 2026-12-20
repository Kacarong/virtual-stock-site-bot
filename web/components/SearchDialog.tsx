"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { getRecent, removeRecent, type RecentItem } from "@/lib/recent";
import { StockLogo } from "@/components/StockLogo";

type Hit = {
  id: number;
  code: string;
  name: string;
  market: string;
  asset_type: string;
};

const MARKET_KO: Record<string, string> = {
  KRX: "국내",
  NASDAQ: "나스닥",
  NYSE: "뉴욕",
  AMEX: "아멕스",
  UPBIT: "코인",
};

/** 토스증권식 검색 창 (헤더의 검색 버튼 또는 "/" 키로 연다). */
export function SearchDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  // hits가 어느 검색어의 결과인지 — 입력 직후(응답 전)엔 이전 검색어 결과로 이동하지 않도록
  const [hitsQ, setHitsQ] = useState("");
  const [sel, setSel] = useState(0);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    setRecent(getRecent());
  }, []);

  useEffect(() => {
    if (!q.trim()) {
      setHits([]);
      return;
    }
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const list = await api<Hit[]>(`/market/search?q=${encodeURIComponent(q)}`);
        if (alive) {
          setHits(list);
          setHitsQ(q);
          setSel(0);
        }
      } catch {
        if (alive) {
          setHits([]);
          setHitsQ(q);
        }
      }
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  const searching = !!q.trim() && hitsQ !== q;
  const items: { market: string; code: string; name: string; sub: string }[] = q.trim()
    ? (searching ? [] : hits).map((h) => ({
        market: h.market,
        code: h.code,
        name: h.name,
        sub: `${MARKET_KO[h.market] || h.market} · ${h.code}`,
      }))
    : recent.map((r) => ({
        market: r.market,
        code: r.code,
        name: r.name,
        sub: `${MARKET_KO[r.market] || r.market} · ${r.code}`,
      }));

  function go(it: { market: string; code: string }) {
    router.push(`/symbols/${it.market}/${encodeURIComponent(it.code)}`);
    onClose();
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((s) => Math.min(items.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter" && items[sel]) go(items[sel]);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center bg-black/20 px-4 pt-[10vh]"
      onMouseDown={onClose}
    >
      <div
        className="h-fit max-h-[70vh] w-full max-w-[560px] overflow-hidden rounded-2xl bg-bg-1 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-bg-3 px-4">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 text-ink-3">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="종목명이나 코드를 검색하세요 (삼성, 005930, AAPL, 비트코인)"
            className="h-14 w-full bg-transparent text-[15px] text-ink-1 outline-none placeholder:text-ink-4"
          />
          <button
            onClick={onClose}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-ink-3"
            style={{ backgroundColor: "rgb(var(--chip) / 0.06)" }}
          >
            ESC
          </button>
        </div>
        <div className="thin-scroll max-h-[calc(70vh-56px)] overflow-y-auto py-2">
          {!q.trim() && (
            <p className="px-4 pb-1 pt-2 text-[13px] font-semibold text-ink-3">
              {recent.length ? "최근 본 종목" : "검색어를 입력해 주세요"}
            </p>
          )}
          {q.trim() && items.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-ink-3">
              {searching ? "검색하는 중…" : "검색 결과가 없어요"}
            </p>
          )}
          {items.map((it, i) => (
            <div
              key={`${it.market}-${it.code}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => go(it)}
              className={`flex cursor-pointer items-center gap-3 px-4 py-2.5 ${
                i === sel ? "bg-bg-2" : ""
              }`}
            >
              <StockLogo market={it.market} code={it.code} name={it.name} size={32} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold text-ink-1">{it.name}</div>
                <div className="text-[12px] text-ink-3">{it.sub}</div>
              </div>
              {!q.trim() && (
                <button
                  aria-label="최근 본 종목에서 지우기"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeRecent(it.market, it.code);
                    setRecent(getRecent());
                  }}
                  className="rounded-md p-1 text-ink-4 hover:text-ink-2"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
